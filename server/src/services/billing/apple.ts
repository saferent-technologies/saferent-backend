import { Prisma } from "@prisma/client";
import { randomUUID, X509Certificate } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { appleAmount, appleFee, decideAppleVerify, splitInclusive, type AppleTransaction } from "../../lib/billing/apple";
import { AppleJwsError, checkAppleContext, pinnedRoots, verifyAppleJws } from "../../lib/billing/appleJws";
import { isIntraState } from "../../lib/billing/invoices";
import { prisma } from "../../lib/prisma";
import { billingMe } from "./account";
import { fulfillOrder, orderItems } from "./orders";
import { quoteFor } from "./quote";
import { onRefundUpdate } from "./refunds";
import { billingSettings } from "./settings";
import { num, planWithVersion } from "./state";
import { inAppSalesOn, offeredPeriods } from "./storeProducts";

/*
 * Apple In-App Purchase (iOS, StoreKit 2, non-renewing subscriptions). Same subscription rows as
 * Razorpay: intent → StoreKit purchase with our appAccountToken → verify (or a later delivery on app
 * launch) → the plan is activated / extended exactly like a Razorpay payment.
 * Logs carry internal ids and outcomes only (never transaction ids, tokens or amounts).
 */

export class AppleError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409 | 503,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Apple root certificates bundled with the server (server/assets/apple), kept only when pinned. */
let roots: X509Certificate[] | null = null;
export function appleRoots(): X509Certificate[] {
  if (roots) return roots;
  const dir = path.resolve(process.cwd(), "assets", "apple");
  let files: Buffer[] = [];
  try {
    files = readdirSync(dir)
      .filter((f) => /\.(cer|crt|pem|der)$/i.test(f))
      .map((f) => readFileSync(path.join(dir, f)));
  } catch {
    files = [];
  }
  roots = pinnedRoots(files);
  return roots;
}

async function verified<T extends Record<string, unknown>>(jws: string): Promise<T> {
  try {
    return verifyAppleJws<T>(jws, { roots: appleRoots() });
  } catch (e) {
    if (e instanceof AppleJwsError && e.code === "NO_ROOTS") throw new AppleError(503, "APPLE_NOT_CONFIGURED", "App Store purchases can't be checked right now. Please try again later.");
    if (e instanceof AppleJwsError) throw new AppleError(400, "APPLE_TRANSACTION_INVALID", e.message);
    throw e;
  }
}

async function appleTransaction(jws: string): Promise<AppleTransaction> {
  const s = await billingSettings();
  const tx = await verified<AppleTransaction & Record<string, unknown>>(jws);
  try {
    checkAppleContext(tx, { bundleId: s.apple_bundle_id, environments: s.apple_environments });
  } catch (e) {
    if (e instanceof AppleJwsError) throw new AppleError(400, "APPLE_TRANSACTION_INVALID", e.message);
    throw e;
  }
  if (typeof tx.transactionId !== "string" || typeof tx.productId !== "string") throw new AppleError(400, "APPLE_TRANSACTION_INVALID", "This isn't a signed App Store transaction.");
  return tx;
}

/**
 * POST /billing/apple/intent. Same rules as checkout (plan, period, upgrade / downgrade, limits); no
 * coupon (Apple runs its own offers). Returns the appAccountToken to pass to StoreKit.
 */
export async function createAppleIntent(userId: string, input: { planCode: string; periodMonths: number; productId: string }) {
  // Kill switch: App configuration > Payments > "Sell plans in the iPhone app".
  if (!(await inAppSalesOn("IOS"))) throw new AppleError(503, "IN_APP_OFF", "Plans can't be bought in the app right now.");
  const pv = await planWithVersion(input.planCode);
  const offered = pv ? (await offeredPeriods(pv.version, "IOS")).find((p) => p.months === input.periodMonths) : null;
  if (!offered?.store || offered.store.productId !== input.productId) throw new AppleError(409, "PRODUCT_MISMATCH", "This plan period isn't sold on the App Store.");
  const mapped = offered.store;
  // IOS price list (Apple's real price replaces it when the purchase is verified).
  const q = await quoteFor(userId, { kind: "PLAN", planCode: input.planCode, periodMonths: input.periodMonths, platform: "ios" });
  const s = await billingSettings();
  const token = randomUUID();
  const order = await prisma.billingOrder.create({
    data: {
      userId,
      purpose: q.purpose,
      family: q.family,
      items: { ...orderItems(q), store: "APPLE" } as unknown as Prisma.InputJsonValue,
      // Our price as the expected amount; replaced by what Apple reports when it's paid.
      subtotalPaise: BigInt(q.breakup.subtotalPaise),
      discountPaise: BigInt(0),
      taxablePaise: BigInt(q.breakup.taxablePaise),
      gstPaise: BigInt(q.breakup.gstPaise),
      totalPaise: BigInt(q.breakup.totalPaise),
      gateway: "APPLE",
      channel: "IOS",
      status: "CREATED",
      // Ask to Buy can take days; a late purchase is still honoured (see fulfillOrder).
      expiresAt: new Date(Date.now() + Math.max(s.order_expiry_minutes, 7 * 24 * 60) * 60_000),
      appAccountToken: token,
      storeProductId: mapped.productId,
    },
  });
  console.info("[billing] apple intent created", { userId });
  return { orderId: order.id, appAccountToken: token };
}

/** POST /billing/apple/verify. Idempotent on the transaction id; returns the same data as GET /billing/me. */
export async function verifyApplePurchase(userId: string, input: { signedTransaction: string; orderId?: string | null }) {
  const tx = await appleTransaction(input.signedTransaction);
  const [existing, order] = await Promise.all([
    prisma.billingPayment.findUnique({ where: { gatewayPaymentId: tx.transactionId }, include: { order: { select: { id: true, userId: true } } } }),
    tx.appAccountToken ? prisma.billingOrder.findUnique({ where: { appAccountToken: tx.appAccountToken.toLowerCase() } }) : Promise.resolve(null),
  ]);
  const decision = decideAppleVerify({ userId, orderIdFromApp: input.orderId ?? null, tx, order, existingPayment: existing ? { orderId: existing.order.id, orderUserId: existing.order.userId } : null });
  if (decision.action === "ERROR") throw new AppleError(decision.status, decision.code, decision.message);
  if (decision.action === "FULFIL") await fulfilApple(order!, tx);
  return billingMe(userId);
}

async function fulfilApple(order: { id: string; userId: string; items: Prisma.JsonValue }, tx: AppleTransaction) {
  const s = await billingSettings();
  const { amountMinor, currency } = appleAmount(tx);
  const inr = (currency ?? "INR") === "INR" && amountMinor != null;
  if (inr) {
    // What the customer paid (GST inclusive) drives the invoice and revenue.
    const [lp, user] = await Promise.all([prisma.landlordProfile.findUnique({ where: { userId: order.userId }, select: { state: true } }), prisma.user.findUnique({ where: { id: order.userId }, select: { state: true } })]);
    const split = splitInclusive(amountMinor!, s.gst_percent, isIntraState(lp?.state ?? user?.state ?? null, s.company_state));
    const items = (order.items ?? {}) as Record<string, unknown>;
    await prisma.billingOrder.updateMany({
      where: { id: order.id, status: { not: "PAID" } },
      data: {
        subtotalPaise: BigInt(split.taxablePaise),
        taxablePaise: BigInt(split.taxablePaise),
        gstPaise: BigInt(split.gstPaise),
        totalPaise: BigInt(amountMinor!),
        items: { ...items, listPaise: split.taxablePaise, tax: { cgstPaise: split.cgstPaise, sgstPaise: split.sgstPaise, igstPaise: split.igstPaise } } as Prisma.InputJsonValue,
      },
    });
  }
  const paid = inr ? amountMinor! : num((await prisma.billingOrder.findUniqueOrThrow({ where: { id: order.id }, select: { totalPaise: true } })).totalPaise);
  await fulfillOrder(order.id, {
    gatewayPaymentId: tx.transactionId,
    method: "APPLE",
    amountPaise: paid,
    source: "APPLE",
    capturedAt: tx.purchaseDate ? new Date(tx.purchaseDate) : new Date(),
    rawStatus: tx.type ? String(tx.type).slice(0, 30) : "purchased",
    store: { originalTransactionId: tx.originalTransactionId ?? null, currency: currency ?? null, environment: tx.environment, feePaise: amountMinor != null ? appleFee(amountMinor, s.apple_fee_percent) : 0 },
  });
}

interface AppleNotification extends Record<string, unknown> {
  notificationType?: string;
  subtype?: string;
  notificationUUID?: string;
  data?: { bundleId?: string; environment?: string; signedTransactionInfo?: string };
}

/**
 * POST /billing/apple/notifications (App Store Server Notifications V2). REFUND ends the plan period it
 * paid for (like a full refund); CONSUMPTION_REQUEST is only recorded; the rest are ignored. Idempotent
 * on notificationUUID. Returns the HTTP status for Apple (500 → Apple retries).
 */
export async function appleNotification(body: unknown): Promise<200 | 400 | 500> {
  const signedPayload = (body as { signedPayload?: unknown } | null)?.signedPayload;
  if (typeof signedPayload !== "string") return 400;
  let n: AppleNotification;
  try {
    n = await verified<AppleNotification>(signedPayload);
    const s = await billingSettings();
    checkAppleContext(n.data ?? {}, { bundleId: s.apple_bundle_id, environments: s.apple_environments });
  } catch {
    console.warn("[billing] apple notification rejected");
    return 400;
  }
  const eventId = String(n.notificationUUID ?? "").slice(0, 80);
  const type = `${n.notificationType ?? "UNKNOWN"}${n.subtype ? `.${n.subtype}` : ""}`.slice(0, 40);
  if (!eventId) return 400;
  const existing = await prisma.billingWebhookEvent.findUnique({ where: { gateway_eventId: { gateway: "APPLE", eventId } } });
  if (existing && (existing.status === "PROCESSED" || existing.status === "IGNORED")) return 200;
  const row = existing
    ? await prisma.billingWebhookEvent.update({ where: { id: existing.id }, data: { attempts: { increment: 1 }, status: "RECEIVED" } })
    : await prisma.billingWebhookEvent.create({ data: { gateway: "APPLE", eventId, type, signatureOk: true, status: "RECEIVED", payload: { notificationType: n.notificationType ?? null, subtype: n.subtype ?? null, environment: n.data?.environment ?? null } } });
  try {
    let outcome: "PROCESSED" | "IGNORED" = "IGNORED";
    if (n.notificationType === "REFUND" && n.data?.signedTransactionInfo) {
      const tx = await appleTransaction(n.data.signedTransactionInfo);
      outcome = (await appleRefund(tx, eventId)) ? "PROCESSED" : "IGNORED";
    } else if (n.notificationType === "CONSUMPTION_REQUEST") {
      outcome = "PROCESSED"; // recorded only (no consumption data is sent for subscriptions)
    }
    await prisma.billingWebhookEvent.update({ where: { id: row.id }, data: { status: outcome, processedAt: new Date(), error: null } });
    console.info("[billing] apple notification", { webhookEventId: row.id, type, outcome });
    return 200;
  } catch (e) {
    const name = e instanceof AppleError ? e.code : e instanceof Error ? e.name : "Error";
    await prisma.billingWebhookEvent.update({ where: { id: row.id }, data: { status: "FAILED", error: name.slice(0, 300) } });
    console.error("[billing] apple notification failed", { webhookEventId: row.id, type, error: name });
    return 500;
  }
}

/** Apple refunded a purchase: record a processed full refund (ends that plan period) and tell the landlord. */
async function appleRefund(tx: AppleTransaction, notificationId: string): Promise<boolean> {
  const pay = await prisma.billingPayment.findUnique({ where: { gatewayPaymentId: tx.transactionId }, include: { refunds: true } });
  if (!pay) return false;
  const left = num(pay.amountPaise) - num(pay.refundedPaise) - pay.refunds.filter((r) => r.status === "PENDING").reduce((a, r) => a + num(r.amountPaise), 0);
  if (left <= 0) return false;
  const refund = await prisma.billingRefund.create({ data: { paymentId: pay.id, amountPaise: BigInt(left), reason: "Refunded by Apple", gatewayRefundId: `apple:${notificationId}`.slice(0, 64), status: "PENDING" } });
  await onRefundUpdate(refund.id, "PROCESSED", true, { notifyType: "REFUND_DONE", body: "Apple refunded your purchase. The plan period it paid for has ended." });
  return true;
}
