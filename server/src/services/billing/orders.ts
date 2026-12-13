import { Prisma, type BillingOrder, type BillingSubscription } from "@prisma/client";
import type { BillingSettings, FeatureMap, Family } from "../../lib/billing/catalog";
import { extendEnd, graceEnd, purchasePeriod } from "../../lib/billing/dates";
import { methodOf, type GatewayPayment } from "../../lib/billing/gateway";
import { notify } from "../../lib/notify";
import { prisma } from "../../lib/prisma";
import { redeemReservation, releaseRedemption, reserveRedemption } from "./couponService";
import { billingGateway } from "./gateway";
import { refreshListingVisibility } from "./hooks";
import { issueInvoice, renderInvoicePdf } from "./invoices";
import { quoteFor, type Quote, type QuoteInput } from "./quote";
import { billingSettings } from "./settings";
import { num } from "./state";

/*
 * Orders: checkout (server priced, coupon reserved, gateway order) → payment → activation in one
 * transaction (idempotent: the same payment or webhook twice never activates twice).
 * Logs carry internal ids and outcomes only.
 */

export class CheckoutError extends Error {
  constructor(
    public readonly code: "GATEWAY_NOT_CONFIGURED" | "GATEWAY_ERROR" | "ORDER_NOT_FOUND" | "ORDER_EXPIRED" | "SIGNATURE_INVALID" | "PAYMENT_PENDING" | "PAYMENT_FAILED",
    message: string,
  ) {
    super(message);
  }
}

const big = (n: number) => BigInt(Math.round(n));

/** What we store on the order (prices are frozen here; activation reads them back). */
function orderItems(q: Quote) {
  return {
    planCode: q.plan?.code ?? null,
    planName: q.plan?.name ?? null,
    planVersionId: q.plan?.versionId ?? null,
    periodMonths: q.periodMonths,
    addonCode: q.addon?.code ?? null,
    addonName: q.addon?.name ?? null,
    quantity: q.addon?.quantity ?? null,
    targetIds: q.addon?.targetIds ?? [],
    startsAt: q.startsAt,
    endsAt: q.endsAt,
    extraDays: (q.coupon?.extraDays ?? 0) + (q.storeUpgrade?.creditDays ?? 0),
    channel: q.channel,
    /** Store upgrade: replaces the plan from now (no proration); see quote.storeUpgrade. */
    storeUpgrade: !!q.storeUpgrade,
    listPaise: q.breakup.listPaise,
    tax: { cgstPaise: q.breakup.cgstPaise, sgstPaise: q.breakup.sgstPaise, igstPaise: q.breakup.igstPaise },
  };
}
type Items = ReturnType<typeof orderItems>;

export function presentOrder(o: BillingOrder) {
  const items = o.items as unknown as Items;
  return { id: o.id, purpose: o.purpose, family: o.family, status: o.status, planCode: items.planCode, planName: items.planName, periodMonths: items.periodMonths, addonCode: items.addonCode, quantity: items.quantity, subtotalPaise: num(o.subtotalPaise), discountPaise: num(o.discountPaise), taxablePaise: num(o.taxablePaise), gstPaise: num(o.gstPaise), totalPaise: num(o.totalPaise), createdAt: o.createdAt, paidAt: o.paidAt, expiresAt: o.expiresAt };
}

/**
 * POST /billing/checkout. Same idempotency key → the same open order. Total 0 (coupon covers it, or the
 * free first ownership verification) → activated at once, no gateway.
 */
export async function createCheckout(userId: string, input: QuoteInput, idempotencyKey: string | null) {
  if (idempotencyKey) {
    const existing = await prisma.billingOrder.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
    if (existing && (existing.status === "CREATED" || existing.status === "PAID")) return checkoutView(existing, null);
  }
  const settings = await billingSettings();
  const q = await quoteFor(userId, input, { strictCoupon: true });
  const total = q.breakup.totalPaise;
  const gateway = total > 0 ? await billingGateway() : null;
  if (total > 0 && !gateway) throw new CheckoutError("GATEWAY_NOT_CONFIGURED", "Online payment isn't available right now. Please try again later.");

  const order = await prisma.$transaction(async (tx) => {
    const o = await tx.billingOrder.create({
      data: {
        userId,
        purpose: q.purpose,
        family: q.family,
        items: orderItems(q) as unknown as Prisma.InputJsonValue,
        subtotalPaise: big(q.breakup.subtotalPaise),
        discountPaise: big(q.breakup.discountPaise),
        taxablePaise: big(q.breakup.taxablePaise),
        gstPaise: big(q.breakup.gstPaise),
        totalPaise: big(total),
        couponId: q.coupon?.id ?? null,
        gateway: total > 0 ? "RAZORPAY" : "MANUAL",
        channel: q.channel,
        status: "CREATED",
        expiresAt: new Date(Date.now() + settings.order_expiry_minutes * 60_000),
        idempotencyKey,
      },
    });
    if (q.coupon) await reserveRedemption(tx, q.coupon.id, userId, o.id, q.breakup.discountPaise);
    return o;
  });

  if (total === 0) {
    await fulfillOrder(order.id, { gatewayPaymentId: null, method: null, amountPaise: 0, source: "MANUAL", capturedAt: new Date(), rawStatus: "free" });
    return checkoutView((await prisma.billingOrder.findUniqueOrThrow({ where: { id: order.id } })), null);
  }
  try {
    const g = await gateway!.createOrder({ amountPaise: total, receipt: order.id.slice(0, 40), notes: { billingOrderId: order.id } });
    const updated = await prisma.billingOrder.update({ where: { id: order.id }, data: { gatewayOrderId: g.id } });
    return checkoutView(updated, gateway!.publicKeyId);
  } catch (e) {
    await failOrder(order.id, "GATEWAY_ERROR");
    console.error("[billing] gateway order failed", { userId: order.userId });
    throw new CheckoutError("GATEWAY_ERROR", "We couldn't start the payment. Please try again.");
  }
}

async function checkoutView(o: BillingOrder, keyId: string | null) {
  const user = await prisma.user.findUnique({ where: { id: o.userId }, select: { fullName: true, email: true, phoneNumber: true } });
  return {
    orderId: o.id,
    status: o.status,
    gatewayOrderId: o.gatewayOrderId,
    keyId: keyId ?? (o.gatewayOrderId ? (await billingGateway())?.publicKeyId ?? null : null),
    amount: num(o.totalPaise),
    currency: "INR",
    expiresAt: o.expiresAt,
    prefill: { name: user?.fullName ?? "", email: user?.email ?? "", contact: user?.phoneNumber ?? "" },
    order: presentOrder(o),
  };
}

/** POST /billing/checkout/:id/verify — the app's success callback. The webhook stays the source of truth. */
export async function verifyCheckout(userId: string, orderId: string, p: { paymentId: string; gatewayOrderId: string; signature: string }) {
  const order = await prisma.billingOrder.findFirst({ where: { id: orderId, userId } });
  if (!order) throw new CheckoutError("ORDER_NOT_FOUND", "Order not found.");
  if (order.status === "PAID") return order;
  const gateway = await billingGateway();
  if (!gateway) throw new CheckoutError("GATEWAY_NOT_CONFIGURED", "Online payment isn't available right now.");
  if (!order.gatewayOrderId || order.gatewayOrderId !== p.gatewayOrderId || !gateway.verifyCheckout(order.gatewayOrderId, p.paymentId, p.signature)) throw new CheckoutError("SIGNATURE_INVALID", "We couldn't confirm this payment. If money was taken, it will be updated in a few minutes.");
  const payment = await gateway.fetchPayment(p.paymentId);
  return settleFromGateway(order, payment);
}

/** Applies a gateway payment to our order: captured → fulfil; failed → fail; authorized → wait. */
export async function settleFromGateway(order: BillingOrder, payment: GatewayPayment): Promise<BillingOrder> {
  if (payment.orderId !== order.gatewayOrderId || payment.amountPaise !== num(order.totalPaise) || payment.currency !== "INR") {
    console.error("[billing] payment does not match order", { userId: order.userId });
    throw new CheckoutError("PAYMENT_FAILED", "This payment doesn't match the order. Contact support.");
  }
  if (payment.status === "captured") {
    await fulfillOrder(order.id, { gatewayPaymentId: payment.id, method: methodOf(payment.method), amountPaise: payment.amountPaise, source: "RAZORPAY", capturedAt: new Date(), rawStatus: payment.status });
  } else if (payment.status === "failed") {
    await failOrder(order.id, "PAYMENT_FAILED", { gatewayPaymentId: payment.id, method: methodOf(payment.method), amountPaise: payment.amountPaise, rawStatus: payment.status, reason: payment.errorDescription ?? null });
    throw new CheckoutError("PAYMENT_FAILED", "The payment failed. No money was taken, or it will be returned by your bank.");
  } else throw new CheckoutError("PAYMENT_PENDING", "Your payment is being confirmed. This usually takes a minute.");
  return prisma.billingOrder.findUniqueOrThrow({ where: { id: order.id } });
}

export interface PaymentIn {
  gatewayPaymentId: string | null;
  method: string | null;
  amountPaise: number;
  source: "RAZORPAY" | "MANUAL" | "APPLE" | "GOOGLE_PLAY";
  capturedAt: Date;
  rawStatus: string;
  /** Store details (Apple): original transaction id, currency, environment, commission. */
  store?: { originalTransactionId?: string | null; currency?: string | null; environment?: string | null; feePaise?: number; purchaseToken?: string | null; purchaseTokenHash?: string | null };
}

/**
 * Activation, in one transaction with the order row locked: payment row, order PAID, plan / add-ons, coupon redeemed, invoice number, subscription event. A second call is a no-op.
 */
export async function fulfillOrder(orderId: string, p: PaymentIn): Promise<{ fulfilled: boolean }> {
  const settings = await billingSettings();
  const result = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM billing_orders WHERE id = ${orderId} FOR UPDATE`;
      const order = await tx.billingOrder.findUniqueOrThrow({ where: { id: orderId } });
      if (order.status === "PAID") return null;
      if (p.gatewayPaymentId && (await tx.billingPayment.findUnique({ where: { gatewayPaymentId: p.gatewayPaymentId } }))) return null;
      if (p.store?.purchaseTokenHash && (await tx.billingPayment.findUnique({ where: { purchaseTokenHash: p.store.purchaseTokenHash } }))) return null;
      // A late payment for an expired / failed order is still honoured: the money was taken.
      await tx.billingPayment.create({
        data: {
          orderId,
          gatewayPaymentId: p.gatewayPaymentId,
          method: p.method,
          amountPaise: big(p.amountPaise),
          status: "CAPTURED",
          source: p.source,
          capturedAt: p.capturedAt,
          rawStatus: p.rawStatus,
          originalTransactionId: p.store?.originalTransactionId ?? null,
          currency: p.store?.currency ?? "INR",
          environment: p.store?.environment ?? null,
          feePaise: big(p.store?.feePaise ?? 0),
          purchaseToken: p.store?.purchaseToken ?? null,
          purchaseTokenHash: p.store?.purchaseTokenHash ?? null,
        },
      });
      const paidAt = p.capturedAt;
      await tx.billingOrder.update({ where: { id: orderId }, data: { status: "PAID", paidAt } });
      if (order.couponId) {
        const r = await tx.billingCouponRedemption.findUnique({ where: { orderId } });
        if (r?.status === "RELEASED") {
          // The reservation had been released (order expired); count it again.
          await tx.billingCouponRedemption.update({ where: { id: r.id }, data: { status: "REDEEMED" } });
          await tx.billingCoupon.update({ where: { id: order.couponId }, data: { redemptionsCount: { increment: 1 } } });
        } else await redeemReservation(tx, orderId);
      }
      const sub = await applyOrder(tx, order, paidAt, settings);
      const invoice = num(order.totalPaise) > 0 ? await issueInvoice(tx, order, paidAt) : null;
      return { order, sub, invoice };
    },
    { timeout: 20_000 },
  );
  if (!result) return { fulfilled: false };
  console.info("[billing] order paid", { userId: result.order.userId, purpose: result.order.purpose, gateway: result.order.gateway });
  if (result.invoice) void renderInvoicePdf(result.invoice.id).catch(() => console.error("[billing] invoice pdf failed", { userId: result.order.userId }));
  // Activated inside the transaction above, so /billing/me shows it at once. Push data: type, family, planCode.
  const plan = result.sub ? await prisma.billingPlanVersion.findUnique({ where: { id: result.sub.planVersionId }, select: { plan: { select: { code: true, family: true } } } }) : null;
  await notify(result.order.userId, "Payment successful", result.order.purpose === "ADDON" ? "Your purchase is ready to use." : "Your SafeRent plan is active. Thank you!", "/billing", undefined, {
    type: "PAYMENT_SUCCESS",
    orderId,
    ...(plan ? { family: result.sub!.family, planCode: plan.plan.code } : {}),
  });
  await refreshListingVisibility(result.order.userId).catch(() => console.error("[billing] visibility refresh failed", { userId: result.order.userId }));
  await rewardReferral(result.order.userId, settings).catch(() => console.error("[billing] referral reward failed", { userId: result.order.userId }));
  return { fulfilled: true };
}

async function event(tx: Prisma.TransactionClient, subscriptionId: string, type: string, data: Record<string, unknown>, actor: { type: "USER" | "STAFF" | "SYSTEM"; id?: string | null }) {
  await tx.billingSubscriptionEvent.create({ data: { subscriptionId, type, data: data as Prisma.InputJsonValue, actorType: actor.type, actorId: actor.id ?? null } });
}

/** Included allowances for a new plan period (tenant reports for the plan year). */
async function grantAllowances(tx: Prisma.TransactionClient, userId: string, subId: string, features: FeatureMap, until: Date) {
  const reports = Number(features.tenant_reports_included ?? 0);
  if (reports > 0) await tx.billingAddonBalance.create({ data: { userId, addonCode: "TENANT_REPORT", quantity: reports, source: "PLAN", sourceRef: subId, expiresAt: until } });
}

async function applyOrder(tx: Prisma.TransactionClient, order: BillingOrder, now: Date, settings: BillingSettings): Promise<BillingSubscription | null> {
  const items = order.items as unknown as Items;
  const actor = { type: "USER" as const, id: order.userId };
  const taxable = num(order.taxablePaise);

  if (order.purpose === "ADDON") {
    await tx.billingAddonBalance.create({ data: { userId: order.userId, addonCode: items.addonCode!, quantity: items.quantity ?? 1, source: "PURCHASE", sourceRef: order.id } });
    return null;
  }
  const family = order.family as Family;
  await tx.$queryRaw`SELECT id FROM billing_subscriptions WHERE user_id = ${order.userId} AND family = ${family} FOR UPDATE`;
  const sub = await tx.billingSubscription.findUnique({ where: { userId_family: { userId: order.userId, family } } });
  const version = await tx.billingPlanVersion.findUniqueOrThrow({ where: { id: items.planVersionId! } });
  const extra = items.extraDays ?? 0;

  if (order.purpose === "UPGRADE" && sub && !items.storeUpgrade) {
    const s = await tx.billingSubscription.update({ where: { id: sub.id }, data: { planVersionId: version.id, periodPaidPaise: { increment: big(taxable) }, scheduledChange: Prisma.DbNull, ...(extra ? { endsAt: extendEnd(sub.endsAt, extra), graceEndsAt: graceEnd(extendEnd(sub.endsAt, extra), settings.grace_days) } : {}) } });
    await event(tx, s.id, "upgraded", { orderId: order.id, planVersionId: version.id }, actor);
    return s;
  }
  // NEW / RENEW. Early renewal (still ACTIVE, before the end) extends from the current end.
  const period = purchasePeriod(sub, order.purpose, items.periodMonths!, extra, now);
  const early = period.early;
  const startsAt = early ? sub!.startsAt : now;
  const endsAt = period.endsAt;
  const data = {
    planVersionId: version.id,
    status: "ACTIVE",
    seats: 0,
    periodMonths: early ? sub!.periodMonths + items.periodMonths! : items.periodMonths!,
    startsAt,
    endsAt,
    graceEndsAt: graceEnd(endsAt, settings.grace_days),
    periodPaidPaise: early ? { increment: big(taxable) } : big(taxable),
    cancelAtPeriodEnd: false,
    scheduledChange: Prisma.DbNull,
    source: "PAID",
    ...(early ? {} : { paidFeatureUsedAt: null }),
  } as const;
  const s = sub
    ? await tx.billingSubscription.update({ where: { id: sub.id }, data })
    : await tx.billingSubscription.create({ data: { ...data, periodPaidPaise: big(taxable), userId: order.userId, family } });
  await event(tx, s.id, sub ? "renewed" : "created", { orderId: order.id, planVersionId: version.id, periodMonths: items.periodMonths, endsAt: s.endsAt, ...(early ? { prevEndsAt: sub!.endsAt, prevPeriodMonths: sub!.periodMonths } : {}) }, actor);
  await grantAllowances(tx, order.userId, s.id, version.features as FeatureMap, s.endsAt);
  return s;
}

/** Payment failed / gateway error / expiry: the coupon reservation goes back. */
export async function failOrder(orderId: string, reason: "PAYMENT_FAILED" | "GATEWAY_ERROR" | "EXPIRED", payment?: { gatewayPaymentId: string; method: string; amountPaise: number; rawStatus: string; reason: string | null }): Promise<void> {
  const changed = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM billing_orders WHERE id = ${orderId} FOR UPDATE`;
    const o = await tx.billingOrder.findUniqueOrThrow({ where: { id: orderId } });
    if (payment && !(await tx.billingPayment.findUnique({ where: { gatewayPaymentId: payment.gatewayPaymentId } }))) {
      await tx.billingPayment.create({ data: { orderId, gatewayPaymentId: payment.gatewayPaymentId, method: payment.method, amountPaise: big(payment.amountPaise), status: "FAILED", source: "RAZORPAY", rawStatus: payment.rawStatus, failureReason: payment.reason?.slice(0, 200) ?? null } });
    }
    if (o.status !== "CREATED") return null;
    // A failed attempt keeps the order open (the user can retry in the same checkout) until it expires.
    if (reason === "PAYMENT_FAILED") return o;
    await tx.billingOrder.update({ where: { id: orderId }, data: { status: reason === "EXPIRED" ? "EXPIRED" : "FAILED" } });
    await releaseRedemption(tx, orderId);
    return o;
  });
  if (changed && reason === "PAYMENT_FAILED") await notify(changed.userId, "Payment failed", "Your payment didn't go through. You can try again.", "/billing", undefined, { type: "PAYMENT_FAILED", orderId });
}

/** Job: unpaid orders past their expiry → EXPIRED, coupon reservations released. */
export async function expireOrders(now = new Date()): Promise<number> {
  const due = await prisma.billingOrder.findMany({ where: { status: "CREATED", expiresAt: { lt: now } }, select: { id: true }, take: 500 });
  for (const o of due) await failOrder(o.id, "EXPIRED");
  return due.length;
}

/** First payment of a referred landlord: both get extra days (live plans extended; otherwise kept as a credit). */
async function rewardReferral(userId: string, settings: BillingSettings): Promise<void> {
  const ref = await prisma.billingReferral.findUnique({ where: { refereeId: userId } });
  if (!ref || ref.rewardedAt) return;
  const paid = await prisma.billingOrder.count({ where: { userId, status: "PAID", totalPaise: { gt: 0 } } });
  if (paid !== 1) return;
  const days = settings.referral_reward_days;
  const claimed = await prisma.billingReferral.updateMany({ where: { refereeId: userId, rewardedAt: null }, data: { rewardedAt: new Date(), rewardDays: days } });
  if (!claimed.count) return;
  for (const who of [userId, ref.referrerId]) {
    await prisma.$transaction(async (tx) => {
      const subs = await tx.billingSubscription.findMany({ where: { userId: who, status: { in: ["ACTIVE", "GRACE"] } } });
      if (!subs.length) {
        await tx.billingAddonBalance.create({ data: { userId: who, addonCode: "EXTRA_DAYS", quantity: days, source: "COUPON", sourceRef: ref.refereeId } });
        return;
      }
      for (const s of subs) {
        const endsAt = extendEnd(s.endsAt, days);
        await tx.billingSubscription.update({ where: { id: s.id }, data: { endsAt, graceEndsAt: graceEnd(endsAt, settings.grace_days), status: "ACTIVE" } });
        await event(tx, s.id, "extended", { days, reason: "REFERRAL" }, { type: "SYSTEM" });
      }
    });
    await notify(who, "Referral reward", `You got ${days} extra days on SafeRent.`, "/billing", undefined, { type: "OFFER_FOR_YOU" });
  }
}

export { checkoutView, orderItems };
