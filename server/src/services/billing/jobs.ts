import type { FeatureMap } from "../../lib/billing/catalog";
import { addDays, addMonths, daysBetween, endOfIstDay, istDate, startOfIstDay } from "../../lib/billing/dates";
import { dailyCheck } from "../../lib/billing/freeSlot";
import { notify } from "../../lib/notify";
import { prisma } from "../../lib/prisma";
import { billingGateway } from "./gateway";
import { refreshListingVisibility, syncListingVisibility } from "./hooks";
import { expireOrders, settleFromGateway } from "./orders";
import { onRefundUpdate } from "./refunds";
import { billingSettings } from "./settings";
import { slotState } from "./state";

/*
 * Billing timers (run from src/jobs.ts every 10 minutes; every step is idempotent):
 *  - unpaid orders expire, coupon reservations go back
 *  - plans: ACTIVE → GRACE at the end date, GRACE → EXPIRED after grace
 *  - renewal reminders at 10:00 IST (15, 7, 1, 0 days before), once each per period
 *  - coupons past valid_to → EXPIRED
 *  - free slot daily check (PG months over / free listing over)
 *  - free listing boosts each month for plans that include them
 *  - hourly reconciliation with Razorpay (missed webhooks, late payments, pending refunds)
 */

const istHour = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(d));

export async function transitionSubscriptions(now = new Date()): Promise<{ grace: number; expired: number }> {
  let grace = 0;
  let expired = 0;
  const ending = await prisma.billingSubscription.findMany({ where: { status: "ACTIVE", endsAt: { lt: now } }, take: 500 });
  for (const s of ending) {
    // Cancelled at period end, or no grace configured → straight to EXPIRED.
    const next = s.cancelAtPeriodEnd || s.graceEndsAt <= now ? "EXPIRED" : "GRACE";
    const r = await prisma.billingSubscription.updateMany({ where: { id: s.id, status: "ACTIVE", endsAt: { lt: now } }, data: { status: next } });
    if (!r.count) continue;
    await prisma.billingSubscriptionEvent.create({ data: { subscriptionId: s.id, type: next === "GRACE" ? "grace_started" : "expired", actorType: "SYSTEM" } });
    if (next === "GRACE") {
      grace++;
      await notify(s.userId, "Your plan has ended", "Renew now to keep your paid features. You have a few days of grace.", "/billing", undefined, { type: "PLAN_GRACE" });
    } else {
      expired++;
      await notify(s.userId, "Your plan has expired", "Paid features are off now. Renew any time to turn them back on.", "/billing", undefined, { type: "PLAN_EXPIRED" });
      await refreshListingVisibility(s.userId);
    }
  }
  const lapsed = await prisma.billingSubscription.findMany({ where: { status: "GRACE", graceEndsAt: { lt: now } }, take: 500 });
  for (const s of lapsed) {
    const r = await prisma.billingSubscription.updateMany({ where: { id: s.id, status: "GRACE", graceEndsAt: { lt: now } }, data: { status: "EXPIRED" } });
    if (!r.count) continue;
    expired++;
    await prisma.billingSubscriptionEvent.create({ data: { subscriptionId: s.id, type: "expired", actorType: "SYSTEM" } });
    await notify(s.userId, "Your plan has expired", "Paid features are off now. Renew any time to turn them back on.", "/billing", undefined, { type: "PLAN_EXPIRED" });
    await refreshListingVisibility(s.userId);
  }
  if (grace || expired) console.info("[billing] subscriptions moved", { grace, expired });
  return { grace, expired };
}

/** Renewal reminders, once per (period, day) and only from 10:00 IST. */
export async function renewalReminders(now = new Date()): Promise<number> {
  if (istHour(now) < 10) return 0;
  const s = await billingSettings();
  const maxDays = Math.max(0, ...s.reminder_days);
  const today = istDate(now);
  const subs = await prisma.billingSubscription.findMany({ where: { status: "ACTIVE", cancelAtPeriodEnd: false, endsAt: { gte: now, lte: endOfIstDay(addDays(today, maxDays)) } }, take: 2000 });
  let sent = 0;
  for (const sub of subs) {
    const left = daysBetween(today, istDate(sub.endsAt));
    if (!s.reminder_days.includes(left)) continue;
    const key = `${istDate(sub.endsAt)}:${left}`;
    const done = await prisma.billingSubscriptionEvent.findFirst({ where: { subscriptionId: sub.id, type: "reminder", data: { path: "$.key", equals: key } }, select: { id: true } });
    if (done) continue;
    await prisma.billingSubscriptionEvent.create({ data: { subscriptionId: sub.id, type: "reminder", data: { key, daysLeft: left }, actorType: "SYSTEM" } });
    const body = sub.autoRenew ? (left === 0 ? "Your plan renews today." : `Your plan renews in ${left} day${left === 1 ? "" : "s"}.`) : left === 0 ? "Your plan ends today. Renew to keep your paid features." : `Your plan ends in ${left} day${left === 1 ? "" : "s"}. Renew to keep your paid features.`;
    await notify(sub.userId, "Plan renewal", body, "/billing", undefined, { type: "PLAN_RENEWAL_REMINDER", daysLeft: String(left) });
    sent++;
  }
  return sent;
}

export async function expireCoupons(now = new Date()): Promise<number> {
  const r = await prisma.billingCoupon.updateMany({ where: { status: { in: ["ACTIVE", "PAUSED", "PENDING_APPROVAL", "DRAFT"] }, validTo: { lt: now } }, data: { status: "EXPIRED" } });
  return r.count;
}

export async function checkFreeSlots(now = new Date()): Promise<number> {
  const s = await billingSettings();
  const rows = await prisma.billingFreeSlot.findMany({ where: { status: "IN_USE" }, take: 2000 });
  let changed = 0;
  for (const row of rows) {
    const next = dailyCheck(slotState(row), now, s);
    if (next.status === row.status) continue;
    const r = await prisma.billingFreeSlot.updateMany({ where: { id: row.id, status: "IN_USE" }, data: { status: next.status, usedUpAt: next.usedUpAt, usedUpReason: next.usedUpReason } });
    if (!r.count) continue;
    changed++;
    await refreshListingVisibility(row.userId);
    await notify(row.userId, "Your free period has ended", next.usedUpReason === "PG_MONTHS_ENDED" ? "Your free PG months are over. Choose a plan to keep managing beds on SafeRent." : "Your free listing has ended. Choose a plan to list again.", "/billing", undefined, { type: "FREE_SLOT_USED_UP" });
  }
  return changed;
}

/** Monthly free boosts for plans that include them (credit valid until the end of the IST month). */
export async function grantMonthlyBoosts(now = new Date()): Promise<number> {
  const today = istDate(now);
  const monthStart = startOfIstDay(`${today.slice(0, 7)}-01`);
  const monthEnd = new Date(startOfIstDay(addMonths(`${today.slice(0, 7)}-01`, 1)).getTime() - 1);
  const subs = await prisma.billingSubscription.findMany({ where: { status: "ACTIVE", endsAt: { gt: now } }, select: { id: true, userId: true, planVersionId: true }, take: 5000 });
  const versions = await prisma.billingPlanVersion.findMany({ where: { id: { in: [...new Set(subs.map((x) => x.planVersionId))] } }, select: { id: true, features: true } });
  let granted = 0;
  for (const sub of subs) {
    const features = (versions.find((v) => v.id === sub.planVersionId)?.features ?? {}) as FeatureMap;
    const n = Number(features.free_boosts_per_month ?? 0);
    if (n <= 0) continue;
    const has = await prisma.billingAddonBalance.findFirst({ where: { userId: sub.userId, addonCode: "LISTING_BOOST_7", source: "PLAN", sourceRef: sub.id, createdAt: { gte: monthStart } }, select: { id: true } });
    if (has) continue;
    await prisma.billingAddonBalance.create({ data: { userId: sub.userId, addonCode: "LISTING_BOOST_7", quantity: n, source: "PLAN", sourceRef: sub.id, expiresAt: monthEnd } });
    granted++;
  }
  return granted;
}

/**
 * Reconciliation with Razorpay: open or recently expired orders get their payments fetched (a missed
 * webhook or a late payment is applied); pending refunds are re-read. Runs at most once an hour.
 */
let lastReconcile = 0;
export async function reconcile(now = new Date(), force = false): Promise<{ orders: number; refunds: number }> {
  if (!force && now.getTime() - lastReconcile < 55 * 60_000) return { orders: 0, refunds: 0 };
  lastReconcile = now.getTime();
  const gateway = await billingGateway();
  if (!gateway) return { orders: 0, refunds: 0 };
  const since = new Date(now.getTime() - 48 * 3_600_000);
  const quiet = new Date(now.getTime() - 5 * 60_000);
  const orders = await prisma.billingOrder.findMany({ where: { status: { in: ["CREATED", "EXPIRED", "FAILED"] }, gatewayOrderId: { not: null }, createdAt: { gte: since, lte: quiet } }, take: 200 });
  let fixed = 0;
  for (const o of orders) {
    try {
      const payments = await gateway.orderPayments(o.gatewayOrderId!);
      const captured = payments.find((p) => p.status === "captured");
      if (captured) {
        await settleFromGateway(o, captured);
        fixed++;
      }
    } catch {
      console.error("[billing] reconcile order failed", { orderId: o.id });
    }
  }
  const pending = await prisma.billingRefund.findMany({ where: { status: "PENDING", gatewayRefundId: { not: null }, createdAt: { lte: quiet } }, include: { payment: true }, take: 200 });
  let refunds = 0;
  for (const r of pending) {
    try {
      const g = await gateway.fetchRefund(r.payment.gatewayPaymentId!, r.gatewayRefundId!);
      if (g.status === "processed" || g.status === "failed") {
        await onRefundUpdate(r.gatewayRefundId!, g.status === "processed" ? "PROCESSED" : "FAILED");
        refunds++;
      }
    } catch {
      console.error("[billing] reconcile refund failed", { refundId: r.id });
    }
  }
  if (fixed || refunds) console.info("[billing] reconciled", { orders: fixed, refunds });
  return { orders: fixed, refunds };
}

/** One entry point for src/jobs.ts. Each step guarded so one failure doesn't stop the rest. */
export async function runBillingJobs(now = new Date()): Promise<void> {
  for (const [name, step] of [
    ["orders-expire", () => expireOrders(now)],
    ["subscriptions", () => transitionSubscriptions(now)],
    ["reminders", () => renewalReminders(now)],
    ["coupons", () => expireCoupons(now)],
    ["free-slots", () => checkFreeSlots(now)],
    ["boosts", () => grantMonthlyBoosts(now)],
    ["reconcile", () => reconcile(now)],
    ["listing-visibility", () => syncListingVisibility(now)],
  ] as const) {
    try {
      await step();
    } catch {
      console.error("[billing] job failed", { job: name });
    }
  }
}
