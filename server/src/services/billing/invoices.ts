import { paidThroughLabel } from "../../lib/billing/channels";
import type { BillingInvoice, Prisma } from "@prisma/client";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { financialYear, invoiceNumber } from "../../lib/billing/invoices";
import { rupees } from "../../lib/billing/pricing";
import { prisma } from "../../lib/prisma";
import { buildPdf, type PdfLine } from "../../lib/simplePdf";
import { relativePath, UPLOAD_ROOT } from "../../lib/uploads";
import { billingSettings } from "./settings";
import { num } from "./state";

/** Next invoice number for the financial year (row lock on the counter → strictly sequential, no gaps on rollback). */
export async function issueInvoice(tx: Prisma.TransactionClient, order: { id: string; userId: string; taxablePaise: bigint; totalPaise: bigint; items: Prisma.JsonValue }, at: Date): Promise<BillingInvoice> {
  const s = await billingSettings();
  const fy = financialYear(at);
  await tx.$executeRaw`INSERT IGNORE INTO billing_invoice_counters (financial_year, last_sequence) VALUES (${fy}, 0)`;
  await tx.$queryRaw`SELECT financial_year FROM billing_invoice_counters WHERE financial_year = ${fy} FOR UPDATE`;
  const counter = await tx.billingInvoiceCounter.update({ where: { financialYear: fy }, data: { lastSequence: { increment: 1 } } });
  const [user, lp] = await Promise.all([
    tx.user.findUnique({ where: { id: order.userId }, select: { fullName: true, state: true } }),
    tx.landlordProfile.findUnique({ where: { userId: order.userId }, select: { state: true, billingGstin: true } }),
  ]);
  const tax = ((order.items as { tax?: { cgstPaise: number; sgstPaise: number; igstPaise: number } } | null)?.tax) ?? { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
  return tx.billingInvoice.create({
    data: {
      orderId: order.id,
      userId: order.userId,
      number: invoiceNumber(s.invoice_prefix, fy, counter.lastSequence),
      financialYear: fy,
      sequence: counter.lastSequence,
      billedName: user?.fullName ?? "SafeRent customer",
      billedGstin: lp?.billingGstin ?? null,
      placeOfSupply: lp?.state ?? user?.state ?? s.company_state,
      sacCode: s.sac_code,
      taxablePaise: order.taxablePaise,
      cgstPaise: BigInt(tax.cgstPaise),
      sgstPaise: BigInt(tax.sgstPaise),
      igstPaise: BigInt(tax.igstPaise),
      totalPaise: order.totalPaise,
      issuedAt: at,
    },
  });
}

const DESCRIPTION: Record<string, string> = { NEW: "Plan", RENEW: "Plan renewal", UPGRADE: "Plan upgrade (prorated)", ADDON: "Add-on" };

/** Builds and stores the invoice PDF (after the payment transaction commits). Safe to repeat. */
export async function renderInvoicePdf(invoiceId: string): Promise<string> {
  const inv = await prisma.billingInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
  const order = await prisma.billingOrder.findUniqueOrThrow({ where: { id: inv.orderId } });
  const s = await billingSettings();
  const items = order.items as { planName?: string; addonName?: string; periodMonths?: number; quantity?: number; startsAt?: string; endsAt?: string; listPaise?: number };
  const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "");
  const what = items.planName
    ? `${DESCRIPTION[order.purpose] ?? "Plan"}: ${items.planName}${items.periodMonths ? `, ${items.periodMonths === 1 ? "1 month" : `${items.periodMonths} months`}` : ""}`
    : `${items.addonName ?? "Add-on"} x ${items.quantity ?? 1}`;
  const lines: PdfLine[] = [
    { kind: "text", text: "TAX INVOICE", size: 18, bold: true },
    { kind: "gap", height: 6 },
    { kind: "text", text: s.company_name, bold: true },
    ...(s.company_address ? [{ kind: "text" as const, text: s.company_address, size: 9 }] : []),
    ...(s.company_gstin ? [{ kind: "text" as const, text: `GSTIN: ${s.company_gstin}`, size: 9 }] : []),
    { kind: "rule" },
    { kind: "row", label: "Invoice number", value: inv.number },
    { kind: "row", label: "Invoice date", value: day(inv.issuedAt.toISOString()) },
    { kind: "row", label: "Billed to", value: inv.billedName },
    ...(inv.billedGstin ? [{ kind: "row" as const, label: "Customer GSTIN", value: inv.billedGstin }] : []),
    { kind: "row", label: "Place of supply", value: inv.placeOfSupply ?? "" },
    { kind: "row", label: "SAC", value: inv.sacCode },
    { kind: "rule" },
    { kind: "row", label: "Description", value: what },
    ...(items.startsAt && items.endsAt ? [{ kind: "row" as const, label: "Period", value: `${day(items.startsAt)} to ${day(items.endsAt)}` }] : []),
    ...(items.listPaise != null && num(order.discountPaise) ? [{ kind: "row" as const, label: "Price", value: rupees(items.listPaise) }] : []),
    ...(num(order.discountPaise) ? [{ kind: "row" as const, label: "Coupon discount", value: rupees(num(order.discountPaise)) }] : []),
    { kind: "row", label: "Taxable value", value: rupees(num(inv.taxablePaise)) },
    ...(num(inv.igstPaise) ? [{ kind: "row" as const, label: `IGST ${s.gst_percent}%`, value: rupees(num(inv.igstPaise)) }] : [{ kind: "row" as const, label: `CGST ${s.gst_percent / 2}%`, value: rupees(num(inv.cgstPaise)) }, { kind: "row" as const, label: `SGST ${s.gst_percent / 2}%`, value: rupees(num(inv.sgstPaise)) }]),
    { kind: "rule" },
    { kind: "row", label: "Total paid", value: rupees(num(inv.totalPaise)) },
    { kind: "row", label: "Paid through", value: paidThroughLabel(order.channel, order.gateway) },
    { kind: "gap", height: 16 },
    { kind: "text", text: "This is a computer generated invoice and needs no signature.", size: 8 },
  ];
  const dir = path.join(UPLOAD_ROOT, "billing-invoices");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${inv.id}.pdf`);
  await writeFile(file, buildPdf(lines, { title: inv.number }));
  const rel = relativePath(file);
  await prisma.billingInvoice.update({ where: { id: inv.id }, data: { pdfPath: rel } });
  return rel;
}
