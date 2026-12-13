import { seedStoreChannels } from "../services/billing/storeSeed";
import { googlePriceCheck } from "../services/billing/google";
import type { Request, Response } from "express";
import { z } from "zod";
import { REASONS } from "../config/constants";
import { fail } from "../lib/errors";
import { idParam, paged, pagination } from "../lib/http";
import { prisma } from "../lib/prisma";
import { sendStoredFile, storage } from "../lib/uploads";
import { parseInput } from "../lib/validation";
import { can, hasRole, me } from "../middleware/auth";
import * as admin from "../services/billing/admin";
import { renderInvoicePdf } from "../services/billing/invoices";
import { reconcile } from "../services/billing/jobs";
import { createRefund, RefundError, refundEligibility } from "../services/billing/refunds";
import { startOfIstDay, istDate } from "../lib/billing/dates";

/*
 * Portal: /api/v1/admin/billing/*. Permissions are checked in routes; limits and second-person rules
 * in the service. Every write is in billing_audit_log.
 */

async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof admin.AdminError) {
      const code = e.code === "NOT_FOUND" ? "not-found" : e.code === "CONFLICT" ? "already-exists" : e.code === "INVALID" ? "invalid-argument" : e.code === "STATE" ? "failed-precondition" : "permission-denied";
      fail(code, e.code === "NOT_FOUND" ? REASONS.NOT_FOUND : e.code === "CONFLICT" ? REASONS.CONFLICT : e.code === "INVALID" ? REASONS.INVALID_INPUT : e.code === "STATE" ? REASONS.INVALID_STATE : REASONS.PERMISSION_DENIED, e.message);
    }
    if (e instanceof RefundError) fail(e.code === "PAYMENT_NOT_FOUND" ? "not-found" : e.code.startsWith("GATEWAY") ? "unavailable" : "failed-precondition", e.code.startsWith("GATEWAY") ? REASONS.PAYMENTS_NOT_CONFIGURED : REASONS.REFUND_NOT_ALLOWED, e.message);
    throw e;
  }
}
const userParam = (req: Request) => idParam(req, "userId");
const str = (req: Request, k: string) => (typeof req.query[k] === "string" && (req.query[k] as string).trim() ? (req.query[k] as string).trim().slice(0, 80) : undefined);
const isSuper = (req: Request) => hasRole(req, "SUPER_ADMIN");
const reasonSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();

export async function dashboard(_req: Request, res: Response) {
  res.json(await admin.dashboard());
}

/* Plans */
export async function plans(_req: Request, res: Response) {
  res.json(await admin.listPlans());
}
export async function savePlan(req: Request, res: Response) {
  const code = String(req.params.code).toUpperCase().slice(0, 30);
  const out = await run(() => admin.savePlan(me(req).id, code, parseInput(admin.planEditSchema, req.body)));
  // New periods get their Android / iOS setup (store ids + prices) so the apps show them.
  await seedStoreChannels().catch(() => console.error("[billing] store channel setup failed"));
  res.locals.message = out.newVersion ? `Saved as version ${out.version}. Current subscribers keep their price until they renew.` : "Plan saved";
  res.json(out);
}
export async function createPlan(req: Request, res: Response) {
  const out = await run(() => admin.createPlan(me(req).id, parseInput(admin.planCreateSchema, req.body)));
  await seedStoreChannels().catch(() => console.error("[billing] store channel setup failed"));
  res.locals.message = "Plan created";
  res.status(201).json(out);
}
export async function saveChannels(req: Request, res: Response) {
  const code = String(req.params.code).toUpperCase().slice(0, 30);
  await run(() => admin.saveChannels(me(req).id, code, parseInput(admin.channelsSchema, req.body)));
  res.locals.message = "Prices and store ids saved";
  res.json({ ok: true });
}
/** GET /admin/billing/plans/google-prices: Play base plan prices (IN) for the mismatch badge. */
export async function googlePrices(_req: Request, res: Response) {
  res.json(await googlePriceCheck());
}
export async function googleReport(req: Request, res: Response) {
  const month = typeof req.query.month === "string" ? req.query.month : new Date().toISOString().slice(0, 7);
  res.json(await run(() => admin.googleReport(month)));
}
export async function saveGoogleKey(req: Request, res: Response) {
  const out = await run(() => admin.saveGoogleKey(me(req).id, parseInput(admin.googleKeySchema, req.body)));
  res.locals.message = "Google Play key saved";
  res.json(out);
}
export async function saveAppleKeys(req: Request, res: Response) {
  const out = await run(() => admin.saveAppleKeys(me(req).id, parseInput(admin.appleKeysSchema, req.body)));
  res.locals.message = "App Store Connect key saved";
  res.json(out);
}
export async function saveAddon(req: Request, res: Response) {
  const code = String(req.params.code).toUpperCase().slice(0, 40);
  await run(() => admin.saveAddon(me(req).id, code, parseInput(admin.addonEditSchema, req.body)));
  res.locals.message = "Add-on saved";
  res.json({ ok: true });
}

/* Coupons */
export async function coupons(req: Request, res: Response) {
  const p = pagination(req);
  const status = str(req, "status");
  const audience = str(req, "audience");
  const where = { AND: [status ? { status } : {}, audience ? { audience } : {}, p.q ? { OR: [{ code: { contains: p.q.toUpperCase() } }, { title: { contains: p.q } }] } : {}] };
  const [rows, total] = await Promise.all([prisma.billingCoupon.findMany({ where, orderBy: { createdAt: "desc" }, skip: p.skip, take: p.take }), prisma.billingCoupon.count({ where })]);
  res.json(paged(rows.map(admin.presentCoupon), total, p));
}
export async function coupon(req: Request, res: Response) {
  res.json(await run(() => admin.couponDetail(idParam(req))));
}
export async function createCoupon(req: Request, res: Response) {
  const c = await run(() => admin.createCoupon(me(req).id, parseInput(admin.couponSchema, req.body), isSuper(req)));
  res.locals.message = c.status === "PENDING_APPROVAL" ? "Coupon created. It needs approval from another person before it works." : "Coupon created";
  res.status(201).json(c);
}
export async function updateCoupon(req: Request, res: Response) {
  const c = await run(() => admin.updateCoupon(me(req).id, idParam(req), parseInput(admin.couponSchema, req.body), isSuper(req)));
  res.locals.message = c.status === "PENDING_APPROVAL" ? "Saved. It needs approval before it works." : "Coupon saved";
  res.json(c);
}
export async function approveCoupon(req: Request, res: Response) {
  const { reason } = parseInput(z.object({ reason: z.string().trim().max(500).optional() }).strict(), req.body ?? {});
  await run(() => admin.approveCoupon(me(req).id, idParam(req), reason ?? null, isSuper(req)));
  res.locals.message = "Coupon approved and active";
  res.json({ ok: true });
}
export async function rejectCoupon(req: Request, res: Response) {
  const { reason } = parseInput(reasonSchema, req.body);
  await run(() => admin.rejectCoupon(me(req).id, idParam(req), reason));
  res.locals.message = "Sent back as a draft";
  res.json({ ok: true });
}
export async function couponStatus(req: Request, res: Response) {
  const { status, reason } = parseInput(z.object({ status: z.enum(["ACTIVE", "PAUSED", "ARCHIVED"]), reason: z.string().trim().max(500).optional() }).strict(), req.body);
  const to = await run(() => admin.setCouponStatus(me(req).id, idParam(req), status, reason ?? null, isSuper(req)));
  res.locals.message = to === "PENDING_APPROVAL" ? "Sent for approval" : `Coupon ${to.toLowerCase()}`;
  res.json({ status: to });
}
export async function assignCoupon(req: Request, res: Response) {
  const out = await run(() => admin.assignCoupon(me(req).id, idParam(req), parseInput(admin.assignSchema, req.body)));
  const extra = [out.alreadyHad ? `${out.alreadyHad} already had it` : "", out.notFound ? `${out.notFound} number${out.notFound === 1 ? " isn't" : "s aren't"} SafeRent landlords` : "", out.invalid ? `${out.invalid} invalid number${out.invalid === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
  res.locals.message = `Given to ${out.added} landlord${out.added === 1 ? "" : "s"}${extra ? `. ${extra}` : ""}`;
  res.json(out);
}

/** POST /admin/billing/coupons/:id/image (multipart "image", JPG / PNG) — shown in the offer notification. */
export async function couponImage(req: Request, res: Response) {
  const id = idParam(req);
  if (!req.file) fail("invalid-argument", REASONS.INVALID_INPUT, "Choose a picture.");
  if (!["image/jpeg", "image/png"].includes(req.file.mimetype)) {
    await storage.remove(storage.keyFor(req.file));
    fail("invalid-argument", REASONS.INVALID_INPUT, "The picture must be a JPG or PNG.");
  }
  try {
    const old = await run(() => admin.setCouponImage(me(req).id, id, { key: storage.keyFor(req.file!), mime: req.file!.mimetype }));
    if (old) await storage.remove(old).catch(() => undefined);
  } catch (e) {
    await storage.remove(storage.keyFor(req.file)).catch(() => undefined);
    throw e;
  }
  res.locals.message = "Picture saved";
  res.json({ imageUrl: admin.couponImageUrl(id) });
}
export async function deleteCoupon(req: Request, res: Response) {
  const { reason } = parseInput(reasonSchema, req.body);
  const image = await run(() => admin.deleteCoupon(me(req).id, idParam(req), reason));
  if (image) await storage.remove(image).catch(() => undefined);
  res.locals.message = "Coupon deleted";
  res.json({ ok: true });
}
export async function removeCouponImage(req: Request, res: Response) {
  const old = await run(() => admin.setCouponImage(me(req).id, idParam(req), null));
  if (old) await storage.remove(old).catch(() => undefined);
  res.locals.message = "Picture removed";
  res.json({ imageUrl: null });
}
/** GET /api/v1/files/coupons/:id — the coupon picture (any signed-in user: landlords open it from the offer). */
export async function couponImageFile(req: Request, res: Response) {
  const c = await prisma.billingCoupon.findUnique({ where: { id: idParam(req) }, select: { imageKey: true, imageMime: true } });
  if (!c?.imageKey) fail("not-found", REASONS.NOT_FOUND, "No picture.");
  storage.send(res, c.imageKey, c.imageMime ?? "image/jpeg");
}

/* Landlords */
export async function subscriptions(req: Request, res: Response) {
  const p = pagination(req);
  const out = await admin.listSubscriptions({ q: p.q || undefined, status: str(req, "status"), family: str(req, "family"), skip: p.skip, take: p.take });
  res.json(paged(out.items, out.total, p));
}
export async function landlords(req: Request, res: Response) {
  res.json({ items: await admin.findLandlords(str(req, "q") ?? "", 50) });
}
export async function customer(req: Request, res: Response) {
  res.json(await run(() => admin.customerDetail(userParam(req))));
}
export async function extend(req: Request, res: Response) {
  const input = parseInput(admin.extendSchema, req.body);
  const out = await run(() => admin.extendPlan(me(req).id, userParam(req), input, can(req, "billing.subscriptions.manage")));
  res.locals.message = `Extended by ${input.days} days`;
  res.json(out);
}
export async function trial(req: Request, res: Response) {
  const input = parseInput(admin.trialSchema, req.body);
  const out = await run(() => admin.grantTrial(me(req).id, userParam(req), input, can(req, "billing.subscriptions.manage")));
  res.locals.message = input.complimentary ? "Complimentary plan added" : "Trial started";
  res.json(out);
}
export async function cancel(req: Request, res: Response) {
  const input = parseInput(admin.staffCancelSchema, req.body);
  await run(() => admin.staffCancel(me(req).id, userParam(req), input));
  res.locals.message = input.immediate ? "Plan cancelled now" : "Plan will end on its end date";
  res.json({ ok: true });
}
export async function resetFreeSlot(req: Request, res: Response) {
  const { reason } = parseInput(reasonSchema, req.body);
  await run(() => admin.resetFreeSlot(me(req).id, userParam(req), reason));
  res.locals.message = "Free property chance reset";
  res.json({ ok: true });
}

/* Payments, refunds, invoices */
export async function payments(req: Request, res: Response) {
  const p = pagination(req);
  const out = await admin.listPayments({ q: p.q || undefined, status: str(req, "status"), skip: p.skip, take: p.take });
  res.json(paged(out.items, out.total, p));
}
export async function refundInfo(req: Request, res: Response) {
  res.json(await run(() => refundEligibility(idParam(req))));
}
export async function refund(req: Request, res: Response) {
  const { amountPaise, reason } = parseInput(z.object({ amountPaise: z.number().int().min(100), reason: z.string().trim().min(5).max(300) }).strict(), req.body);
  const id = await run(() => createRefund(me(req).id, idParam(req), amountPaise, reason));
  res.locals.message = "Refund started. It shows as processed once Razorpay confirms.";
  res.status(201).json({ refundId: id });
}
const rangeQuery = (req: Request) => {
  const from = str(req, "from");
  const to = str(req, "to");
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if ((from && !day.test(from)) || (to && !day.test(to))) fail("invalid-argument", REASONS.INVALID_INPUT, "Dates must look like 2026-04-01.");
  return { from: from ? startOfIstDay(from) : undefined, to: to ? new Date(startOfIstDay(to).getTime() + 86_400_000) : undefined };
};
export async function invoices(req: Request, res: Response) {
  const p = pagination(req);
  const out = await admin.listInvoices({ ...rangeQuery(req), q: p.q || undefined, skip: p.skip, take: p.take });
  res.json(paged(out.items, out.total, p));
}
export async function invoicePdf(req: Request, res: Response) {
  const inv = await prisma.billingInvoice.findUnique({ where: { id: idParam(req) } });
  if (!inv) fail("not-found", REASONS.NOT_FOUND, "Invoice not found.");
  const rel = inv.pdfPath ?? (await renderInvoicePdf(inv.id));
  sendStoredFile(res, rel, "application/pdf", `${inv.number.replace(/\//g, "-")}.pdf`);
}
export async function gstCsv(req: Request, res: Response) {
  const r = rangeQuery(req);
  const now = new Date();
  const from = r.from ?? startOfIstDay(`${istDate(now).slice(0, 7)}-01`);
  const to = r.to ?? new Date(now.getTime() + 86_400_000);
  if (to.getTime() - from.getTime() > 400 * 86_400_000) fail("invalid-argument", REASONS.INVALID_INPUT, "Choose up to about one year.");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="saferent-gst-${istDate(from)}-to-${istDate(new Date(to.getTime() - 1))}.csv"`);
  res.send(await admin.gstCsv(from, to));
}

/* System */
export async function webhooks(req: Request, res: Response) {
  const p = pagination(req);
  const out = await admin.listWebhooks({ status: str(req, "status"), skip: p.skip, take: p.take });
  res.json(paged(out.items, out.total, p));
}
export async function runReconcile(req: Request, res: Response) {
  const out = await reconcile(new Date(), true);
  await admin.billingAudit(prisma, me(req).id, "reconcile.run", "settings", null, null, out);
  res.locals.message = `Checked with Razorpay: ${out.orders} payment${out.orders === 1 ? "" : "s"} and ${out.refunds} refund${out.refunds === 1 ? "" : "s"} updated`;
  res.json(out);
}
export async function settings(_req: Request, res: Response) {
  res.json(await admin.getSettings());
}
export async function saveSettings(req: Request, res: Response) {
  const out = await run(() => admin.updateSettings(me(req).id, parseInput(admin.settingsSchema, req.body)));
  res.locals.message = "Billing settings saved";
  res.json({ settings: out });
}
export async function saveRazorpay(req: Request, res: Response) {
  const out = await run(() => admin.saveRazorpayKeys(me(req).id, parseInput(admin.razorpaySchema, req.body)));
  res.locals.message = "Razorpay keys saved";
  res.json(out);
}
export async function clearRazorpay(req: Request, res: Response) {
  const { reason } = parseInput(reasonSchema, req.body);
  const out = await admin.clearRazorpayKeys(me(req).id, reason);
  res.locals.message = "Portal keys removed. The server .env keys are used now, if set.";
  res.json(out);
}
export async function audit(req: Request, res: Response) {
  const p = pagination(req);
  const out = await admin.listAudit({ entity: str(req, "entity"), entityId: str(req, "entityId"), skip: p.skip, take: p.take });
  res.json(paged(out.items, out.total, p));
}
