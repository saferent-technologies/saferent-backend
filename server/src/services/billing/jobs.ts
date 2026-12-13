import type { FeatureMap } from "../../lib/billing/catalog";
import { groupLabelOf } from "../../lib/billing/texts";
import { addDays, addMonths, endOfIstDay, istDate, startOfIstDay } from "../../lib/billing/dates";
import { FREE_ENDING_DAYS, freeEndingDue, GRACE_LAST_DAYS, graceReminderDue, reminderData, reminderText, renewReminderDue, RENEW_DAYS, type ReminderType } from "../../lib/billing/reminders";
import { dailyCheck } from "../../lib/billing/freeSlot";
import { effectiveStatus, liveStatus } from "../../lib/billing/allowances";
import { inSendWindow } from "../../lib/messaging";
import { notify } from "../../lib/notify";
import { sendOutsideReminder } from "./outsideReminders";
import { prisma } from "../../lib/prisma";
import { billingGateway } from "./gateway";
import { refreshListingVisibility, syncListingVisibility } from "./hooks";
import { expireOrders, settleFromGateway } from "./orders";
import { acknowledgePending, reportExternalRefunds, reportExternalTransactions } from "./google";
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

/** Plan code and group label of each subscription (for reminder text and the FCM payload). */
async function planInfoOf(subs: Array<{ planVersionId: string; family: string }>) {
  const versions = await prisma.billingPlanVersion.findMany({ where: { id: { in: [...new Set(subs.map((x) => x.planVersionId))] } }, select: { id: true, plan: { select: { code: true } } } });
  return (s: { planVersionId: string; family: string }) => ({ planCode: versions.find((v) => v.id === s.planVersionId)?.plan.code ?? null, family: s.family, groupLabel: groupLabelOf(s.family) ?? null });
}

async function sendReminder(userId: string, type: ReminderType, info: { family: string; planCode: string | null; groupLabel: string | null }, extra: { daysLeft?: number; graceEndsAt?: Date | null; graceStart?: boolean } = {}) {
  const t = reminderText(type, { groupLabel: info.groupLabel ?? undefined, ...extra });
  // Push + in-app notification (link /billing). Data: type, family, planCode, daysLeft; never amounts.
  await notify(userId, t.title, t.body, "/billing", undefined, reminderData(type, { family: info.family, planCode: info.planCode, daysLeft: extra.daysLeft ?? null }));
}

export async function transitionSubscriptions(now = new Date()): Promise<{ grace: number; expired: number }> {
  let grace = 0;
  let expired = 0;
  const ending = await prisma.billingSubscription.findMany({ where: { status: "ACTIVE", endsAt: { lt: now } }, take: 500 });
  const lapsed = await prisma.billingSubscription.findMany({ where: { status: "GRACE", graceEndsAt: { lt: now } }, take: 500 });
  const info = await planInfoOf([...ending, ...lapsed]);
  for (const s of ending) {
    // Cancelled at period end, or no grace configured → straight to EXPIRED.
    const next = s.cancelAtPeriodEnd || s.graceEndsAt <= now ? "EXPIRED" : "GRACE";
    const r = await prisma.billingSubscription.updateMany({ where: { id: s.id, status: "ACTIVE", endsAt: { lt: now } }, data: { status: next } });
    if (!r.count) continue;
    await prisma.billingSubscriptionEvent.create({ data: { subscriptionId: s.id, type: next === "GRACE" ? "grace_started" : "expired", actorType: "SYSTEM" } });
    if (next === "GRACE") {
      grace++;
      await sendReminder(s.userId, "PLAN_GRACE", info(s), { graceEndsAt: s.graceEndsAt, graceStart: true });
    } else {
      expired++;
      await sendReminder(s.userId, "PLAN_EXPIRED", info(s));
      await refreshListingVisibility(s.userId);
    }
  }
  for (const s of lapsed) {
    const r = await prisma.billingSubscription.updateMany({ where: { id: s.id, status: "GRACE", graceEndsAt: { lt: now } }, data: { status: "EXPIRED" } });
    if (!r.count) continue;
    expired++;
    await prisma.billingSubscriptionEvent.create({ data: { subscriptionId: s.id, type: "expired", actorType: "SYSTEM" } });
    await sendReminder(s.userId, "PLAN_EXPIRED", info(s));
    await refreshListingVisibility(s.userId);
  }
  if (grace || expired) console.info("[billing] subscriptions moved", { grace, expired });
  if (expired) await endPlanAllowances(now);
  return { grace, expired };
}

/**
 * Plan allowances end with the plan: PLAN balances (tenant reports included, free boosts) of a plan that
 * has ended (cancelled, or expired after grace) go to 0. Idempotent; runs after every transition and in
 * the job loop. Add-ons bought separately are not touched.
 */
export async function endPlanAllowances(now = new Date()): Promise<number> {
  const rows = await prisma.billingAddonBalance.findMany({ where: { source: "PLAN", quantity: { gt: 0 }, sourceRef: { not: null } }, select: { sourceRef: true }, distinct: ["sourceRef"], take: 5000 });
  if (!rows.length) return 0;
  const subs = await prisma.billingSubscription.findMany({ where: { id: { in: rows.map((r) => r.sourceRef!) } }, select: { id: true, status: true, endsAt: true, graceEndsAt: true, cancelAtPeriodEnd: true } });
  const ended = new Set(subs.filter((x) => !liveStatus(effectiveStatus(x, now))).map((x) => x.id));
  // Balances of a subscription that no longer exists are ended too.
  for (const r of rows) if (!subs.some((x) => x.id === r.sourceRef)) ended.add(r.sourceRef!);
  if (!ended.size) return 0;
  const r = await prisma.billingAddonBalance.updateMany({ where: { source: "PLAN", sourceRef: { in: [...ended] }, quantity: { gt: 0 } }, data: { quantity: 0 } });
  if (r.count) console.info("[billing] plan allowances ended", { balances: r.count, plans: ended.size });
  return r.count;
}

async function remindOnce(subscriptionId: string, key: string, daysLeft: number): Promise<boolean> {
  const done = await prisma.billingSubscriptionEvent.findFirst({ where: { subscriptionId, type: "reminder", data: { path: "$.key", equals: key } }, select: { id: true } });
  if (done) return false;
  await prisma.billingSubscriptionEvent.create({ data: { subscriptionId, type: "reminder", data: { key, daysLeft }, actorType: "SYSTEM" } });
  return true;
}

/**
 * Reminders from 10:00 IST, each once: PLAN_RENEW_REMINDER 15, 7, 1 days before the end and on the end
 * day; PLAN_GRACE on each of the last 3 grace days; FREE_ENDING 7 and 1 days before a free listing ends.
 */
export async function renewalReminders(now = new Date()): Promise<number> {
  if (istHour(now) < 10) return 0;
  const s = await billingSettings();
  const days = s.reminder_days?.length ? s.reminder_days : RENEW_DAYS;
  const today = istDate(now);
  const maxDays = Math.max(0, ...days);
  const [active, inGrace] = await Promise.all([
    prisma.billingSubscription.findMany({ where: { status: "ACTIVE", cancelAtPeriodEnd: false, endsAt: { gte: now, lte: endOfIstDay(addDays(today, maxDays)) } }, take: 2000 }),
    prisma.billingSubscription.findMany({ where: { status: "GRACE", graceEndsAt: { gte: now, lte: endOfIstDay(addDays(today, GRACE_LAST_DAYS)) } }, take: 2000 }),
  ]);
  const info = await planInfoOf([...active, ...inGrace]);
  let sent = 0;
  for (const sub of active) {
    const due = renewReminderDue(sub, now, days);
    if (!due || !(await remindOnce(sub.id, due.key, due.daysLeft))) continue;
    await sendReminder(sub.userId, "PLAN_RENEW_REMINDER", info(sub), { daysLeft: due.daysLeft });
    await sendOutsideReminder(sub.userId, "PLAN_RENEW_REMINDER", info(sub), { daysLeft: due.daysLeft }, now).catch(() => console.error("[billing] outside reminder failed"));
    sent++;
  }
  for (const sub of inGrace) {
    const due = graceReminderDue(sub, now);
    if (!due || !(await remindOnce(sub.id, due.key, due.daysLeft))) continue;
    await sendReminder(sub.userId, "PLAN_GRACE", info(sub), { daysLeft: due.daysLeft, graceEndsAt: sub.graceEndsAt });
    await sendOutsideReminder(sub.userId, "PLAN_GRACE", info(sub), { daysLeft: due.daysLeft, graceEndsAt: sub.graceEndsAt }, now).catch(() => console.error("[billing] outside reminder failed"));
    sent++;
  }
  // Free listing ending soon (no tenant yet).
  const slots = await prisma.billingFreeSlot.findMany({ where: { status: "IN_USE", kind: "UNIT", firstLeaseId: null, listingEndsAt: { gte: now, lte: endOfIstDay(addDays(today, Math.max(...FREE_ENDING_DAYS))) } }, take: 2000 });
  for (const slot of slots) {
    const sentKeys = Array.isArray(slot.reminders) ? (slot.reminders as string[]) : [];
    const due = freeEndingDue(slot, now, sentKeys);
    if (!due) continue;
    const r = await prisma.billingFreeSlot.updateMany({ where: { id: slot.id, updatedAt: slot.updatedAt }, data: { reminders: [...sentKeys, due.key].slice(-10) } });
    if (!r.count) continue;
    const t = reminderText("FREE_ENDING", { daysLeft: due.daysLeft });
    await notify(slot.userId, t.title, t.body, "/billing", undefined, reminderData("FREE_ENDING", { daysLeft: due.daysLeft }));
    await sendOutsideReminder(slot.userId, "FREE_ENDING", {}, { daysLeft: due.daysLeft }, now).catch(() => console.error("[billing] outside reminder failed"));
    sent++;
  }
  // Grace started / plan expired happen around midnight (quiet hours): their SMS / WhatsApp / email
  // go out in the morning run, once each.
  const recent = await prisma.billingSubscription.findMany({ where: { OR: [{ status: "GRACE", endsAt: { gte: startOfIstDay(addDays(today, -2)) } }, { status: "EXPIRED", graceEndsAt: { gte: startOfIstDay(addDays(today, -2)), lte: now } }] }, take: 2000 });
  const rInfo = await planInfoOf(recent);
  for (const sub of recent) {
    const type = sub.status === "GRACE" ? "PLAN_GRACE" : "PLAN_EXPIRED";
    const key = `outside:${type}:${istDate(sub.status === "GRACE" ? sub.endsAt : sub.graceEndsAt)}`;
    if (!inSendWindow(now) || !(await remindOnce(sub.id, key, 0))) continue;
    await sendOutsideReminder(sub.userId, type, rInfo(sub), { graceEndsAt: sub.graceEndsAt }, now).catch(() => console.error("[billing] outside reminder failed"));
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
      console.error("[billing] reconcile order failed", { userId: o.userId });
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
      console.error("[billing] reconcile refund failed");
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
    ["plan-allowances", () => endPlanAllowances(now)],
    ["reminders", () => renewalReminders(now)],
    ["coupons", () => expireCoupons(now)],
    ["free-slots", () => checkFreeSlots(now)],
    ["boosts", () => grantMonthlyBoosts(now)],
    ["reconcile", () => reconcile(now)],
    ["listing-visibility", () => syncListingVisibility(now)],
    // Google Play: acknowledge purchases; report Razorpay payments / refunds picked on the choice screen.
    ["google-acknowledge", () => acknowledgePending()],
    ["google-external-transactions", () => reportExternalTransactions()],
    ["google-external-refunds", () => reportExternalRefunds()],
  ] as const) {
    try {
      await step();
    } catch {
      console.error("[billing] job failed", { job: name });
    }
  }
}
