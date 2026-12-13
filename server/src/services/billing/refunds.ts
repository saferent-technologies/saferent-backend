import type { Prisma } from "@prisma/client";
import { graceEnd } from "../../lib/billing/dates";
import { notify } from "../../lib/notify";
import { prisma } from "../../lib/prisma";
import { billingGateway } from "./gateway";
import { billingSettings } from "./settings";
import { num } from "./state";

/*
 * Refunds (staff only, billing.refunds.manage). Rules:
 *  - Full refund inside the refund window (days after payment) when no paid feature was used.
 *  - Outside the window or after use: partial refunds only, up to what's left, with a reason.
 *  - A full refund of a plan purchase cancels that subscription period.
 * The gateway confirms with refund.processed / refund.failed (webhook) or reconciliation.
 */

export class RefundError extends Error {
  constructor(
    public readonly code: "PAYMENT_NOT_FOUND" | "NOT_REFUNDABLE" | "AMOUNT_TOO_HIGH" | "GATEWAY_NOT_CONFIGURED" | "GATEWAY_ERROR",
    message: string,
  ) {
    super(message);
  }
}

export interface RefundEligibility {
  refundablePaise: number;
  withinWindow: boolean;
  featureUsed: boolean;
  windowEndsAt: string | null;
  /** Full refund is the default suggestion only inside the window with no use. */
  suggestedPaise: number;
}

export async function refundEligibility(paymentId: string, now = new Date()): Promise<RefundEligibility> {
  const s = await billingSettings();
  const pay = await prisma.billingPayment.findUnique({ where: { id: paymentId }, include: { order: true, refunds: true } });
  if (!pay || pay.status === "FAILED") throw new RefundError("PAYMENT_NOT_FOUND", "Payment not found.");
  const pending = pay.refunds.filter((r) => r.status === "PENDING").reduce((a, r) => a + num(r.amountPaise), 0);
  const refundable = Math.max(0, num(pay.amountPaise) - num(pay.refundedPaise) - pending);
  const paidAt = pay.capturedAt ?? pay.order.paidAt ?? pay.createdAt;
  const windowEnds = new Date(paidAt.getTime() + s.refund_window_days * 86_400_000);
  let featureUsed = false;
  if (pay.order.family && pay.order.purpose !== "ADDON") {
    const sub = await prisma.billingSubscription.findUnique({ where: { userId_family: { userId: pay.order.userId, family: pay.order.family } } });
    featureUsed = !!sub?.paidFeatureUsedAt && sub.paidFeatureUsedAt >= paidAt;
  } else if (pay.order.purpose === "ADDON") {
    const bal = await prisma.billingAddonBalance.findFirst({ where: { sourceRef: pay.order.id, source: "PURCHASE" } });
    const bought = ((pay.order.items as { quantity?: number }).quantity ?? 1);
    featureUsed = !bal || bal.quantity < bought;
  }
  const withinWindow = now <= windowEnds;
  return { refundablePaise: refundable, withinWindow, featureUsed, windowEndsAt: windowEnds.toISOString(), suggestedPaise: withinWindow && !featureUsed ? refundable : 0 };
}

/** Starts a refund at the gateway (or completes at once for MANUAL payments). Returns the refund row id. */
export async function createRefund(staffId: string, paymentId: string, amountPaise: number, reason: string): Promise<string> {
  const e = await refundEligibility(paymentId);
  if (e.refundablePaise <= 0) throw new RefundError("NOT_REFUNDABLE", "Nothing left to refund on this payment.");
  if (amountPaise > e.refundablePaise) throw new RefundError("AMOUNT_TOO_HIGH", "The amount is more than what's left to refund.");
  const pay = await prisma.billingPayment.findUniqueOrThrow({ where: { id: paymentId } });
  if (pay.source === "APPLE") throw new RefundError("NOT_REFUNDABLE", "App Store purchases are refunded by Apple (reportaproblem.apple.com). The plan is updated when Apple tells us.");
  if (pay.source === "GOOGLE_PLAY") throw new RefundError("NOT_REFUNDABLE", "Google Play purchases are refunded in Play Console (Order management). The plan is updated when Google tells us.");
  const refund = await prisma.$transaction(async (tx) => {
    const r = await tx.billingRefund.create({ data: { paymentId, amountPaise: BigInt(amountPaise), reason: reason.slice(0, 300), status: "PENDING", requestedById: staffId } });
    await tx.billingAuditLog.create({ data: { staffUserId: staffId, action: "refund.create", entity: "payment", entityId: paymentId, after: { refundId: r.id, amountPaise, withinWindow: e.withinWindow, featureUsed: e.featureUsed }, reason: reason.slice(0, 500) } });
    return r;
  });
  if (pay.source !== "RAZORPAY" || !pay.gatewayPaymentId) {
    await onRefundUpdate(refund.id, "PROCESSED", true);
    return refund.id;
  }
  const gateway = await billingGateway();
  if (!gateway) {
    await prisma.billingRefund.update({ where: { id: refund.id }, data: { status: "FAILED" } });
    throw new RefundError("GATEWAY_NOT_CONFIGURED", "Razorpay keys aren't set up.");
  }
  try {
    const g = await gateway.refund(pay.gatewayPaymentId, amountPaise, { billingRefundId: refund.id });
    await prisma.billingRefund.update({ where: { id: refund.id }, data: { gatewayRefundId: g.id } });
    if (g.status === "processed") await onRefundUpdate(g.id, "PROCESSED");
  } catch {
    await prisma.billingRefund.update({ where: { id: refund.id }, data: { status: "FAILED" } });
    console.error("[billing] refund request failed");
    throw new RefundError("GATEWAY_ERROR", "Razorpay didn't accept the refund. Try again later.");
  }
  return refund.id;
}

/** refund.processed / refund.failed (by gateway refund id, or our id for manual refunds). Idempotent. */
export async function onRefundUpdate(refundRef: string, status: "PROCESSED" | "FAILED", byInternalId = false, opts: { notifyType?: string; body?: string } = {}): Promise<void> {
  const where: Prisma.BillingRefundWhereUniqueInput = byInternalId ? { id: refundRef } : { gatewayRefundId: refundRef };
  const done = await prisma.$transaction(async (tx) => {
    const r = await tx.billingRefund.findUnique({ where });
    if (!r || r.status !== "PENDING") return null;
    await tx.$queryRaw`SELECT id FROM billing_payments WHERE id = ${r.paymentId} FOR UPDATE`;
    await tx.billingRefund.update({ where: { id: r.id }, data: { status, processedAt: new Date() } });
    if (status === "FAILED") return { r, pay: null };
    const pay = await tx.billingPayment.findUniqueOrThrow({ where: { id: r.paymentId }, include: { order: true } });
    const refunded = num(pay.refundedPaise) + num(r.amountPaise);
    const full = refunded >= num(pay.amountPaise);
    await tx.billingPayment.update({ where: { id: pay.id }, data: { refundedPaise: BigInt(refunded), status: full ? "REFUNDED" : "PARTIALLY_REFUNDED" } });
    if (full) await undoOrder(tx, pay.order);
    return { r, pay };
  });
  if (!done) return;
  console.info("[billing] refund updated", { status });
  if (done.pay) await notify(done.pay.order.userId, "Refund processed", opts.body ?? "Your refund has been processed. It may take 5 to 7 working days to reach your account.", "/billing", undefined, { type: opts.notifyType ?? "REFUND_PROCESSED" });
}

/** Full refund: the plan period it bought ends now; add-on credits it gave are removed. */
async function undoOrder(tx: Prisma.TransactionClient, order: { id: string; userId: string; purpose: string; family: string | null }) {
  if (order.purpose === "ADDON") {
    await tx.billingAddonBalance.updateMany({ where: { sourceRef: order.id, source: "PURCHASE" }, data: { quantity: 0 } });
    return;
  }
  if (!order.family || !(order.purpose === "NEW" || order.purpose === "RENEW")) return;
  const sub = await tx.billingSubscription.findUnique({ where: { userId_family: { userId: order.userId, family: order.family } } });
  if (!sub) return;
  const last = await tx.billingSubscriptionEvent.findFirst({ where: { subscriptionId: sub.id, type: { in: ["created", "renewed"] } }, orderBy: { createdAt: "desc" } });
  if ((last?.data as { orderId?: string } | null)?.orderId !== order.id) return; // an older period: staff adjust by hand
  const now = new Date();
  const data = last!.data as { prevEndsAt?: string; prevPeriodMonths?: number };
  if (data.prevEndsAt && new Date(data.prevEndsAt) > now) {
    // Early renewal refunded: the period already paid before it stays.
    const s = await billingSettings();
    const prev = new Date(data.prevEndsAt);
    await tx.billingSubscription.update({ where: { id: sub.id }, data: { endsAt: prev, graceEndsAt: graceEnd(prev, s.grace_days), periodMonths: data.prevPeriodMonths ?? sub.periodMonths } });
    await tx.billingSubscriptionEvent.create({ data: { subscriptionId: sub.id, type: "refunded", data: { orderId: order.id, renewalOnly: true }, actorType: "SYSTEM" } });
    return;
  }
  await tx.billingSubscription.update({ where: { id: sub.id }, data: { status: "CANCELLED", endsAt: now, graceEndsAt: now, autoRenew: false } });
  await tx.billingAddonBalance.updateMany({ where: { sourceRef: sub.id, source: "PLAN" }, data: { quantity: 0 } });
  await tx.billingSubscriptionEvent.create({ data: { subscriptionId: sub.id, type: "refunded", data: { orderId: order.id }, actorType: "SYSTEM" } });
}
