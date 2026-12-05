import { Prisma } from "@prisma/client";
import { FEATURE_LABELS, BOOLEAN_FEATURES, GROUP_LABELS, NUMBER_FEATURES, type FeatureMap, type Family } from "../../lib/billing/catalog";
import { propertyTypeDef } from "../../properties/catalog";
import { generateCode, normalizeCode } from "../../lib/billing/coupons";
import { daysBetween, extendEnd, graceEnd, istDate, periodEnd } from "../../lib/billing/dates";
import { listingLive } from "../../lib/billing/freeSlot";
import { prisma } from "../../lib/prisma";
import { CouponFailure, resolveCoupon } from "./couponService";
import { refreshListingVisibility } from "./hooks";
import { billingSettings } from "./settings";
import { planPrice } from "../../lib/billing/pricing";
import { activeVersion, billingStateOf, num, planWithVersion, unitsCoveredBy, versionPeriods, versionTypes, type VersionRow } from "./state";

/*
 * What the app shows on the Billing screen, and the landlord's own billing actions (no payment):
 * coupon redeem, referral, cancel / resume at period end, scheduled downgrade, invoice GSTIN.
 */

export class AccountError extends Error {
  constructor(
    public readonly code: "NO_PLAN" | "NOT_ALLOWED" | "REFERRAL_INVALID" | "REFERRAL_NOT_ELIGIBLE" | "FREE_USED_UP" | "GSTIN_INVALID",
    message: string,
  ) {
    super(message);
  }
}

const featureList = (f: FeatureMap) => [
  ...BOOLEAN_FEATURES.map((k) => ({ key: k, label: FEATURE_LABELS[k], included: !!f[k] })),
  ...NUMBER_FEATURES.map((k) => ({ key: k, label: FEATURE_LABELS[k], value: Number(f[k] ?? 0) })),
];

export function presentVersion(v: VersionRow) {
  return {
    code: v.plan.code,
    name: v.plan.name,
    family: v.plan.family,
    description: v.plan.description,
    version: v.version,
    sortOrder: v.plan.sortOrder,
    unitLimit: v.unitLimit,
    groupLabel: GROUP_LABELS[v.plan.family as Family] ?? v.plan.family,
    unitLabel: v.plan.family === "PG" ? "beds" : "units",
    /** null = every type of the group (Complete: every type). */
    propertyTypes: typesWithLabels(versionTypes(v)),
    periods: versionPeriods(v).map((p) => ({ ...p, savePercent: planPrice({ periods: versionPeriods(v) }, p.months).savePercent })),
    features: featureList(v.features as FeatureMap),
  };
}

export const typesWithLabels = (t: string[] | null) => (t ? t.map((key) => ({ key, label: propertyTypeDef(key)?.label ?? key })) : null);

/** GET /billing/plans */
export async function plansCatalog() {
  const plans = await prisma.billingPlan.findMany({ where: { isActive: true }, orderBy: [{ family: "asc" }, { sortOrder: "asc" }] });
  const versions = (await Promise.all(plans.map((p) => activeVersion(p.id)))).filter((v): v is VersionRow => !!v);
  const addons = await prisma.billingAddon.findMany({ where: { isActive: true }, orderBy: { pricePaise: "asc" } });
  const s = await billingSettings();
  return {
    plans: versions.map(presentVersion),
    addons: addons.map((a) => ({ code: a.code, name: a.name, pricePaise: num(a.pricePaise), meta: a.meta ?? null })),
    free: { pgBeds: s.free_pg_beds, pgMonths: s.free_pg_months, listingDays: s.free_listing_days, listingRenewals: s.free_listing_renewals, features: featureList({ listing: true, lease_rent_tracking: true }) },
    gstPercent: s.gst_percent,
  };
}

/** GET /billing/me */
export async function billingMe(userId: string, now = new Date()) {
  const s = await billingSettings();
  const state = await billingStateOf(userId);
  const today = istDate(now);
  const balances = await prisma.billingAddonBalance.groupBy({ by: ["addonCode"], where: { userId, quantity: { gt: 0 }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, _sum: { quantity: true } });
  const lp = await prisma.landlordProfile.findUnique({ where: { userId }, select: { billingGstin: true } });
  const plans = state.subs.map((sub) => {
    const u = state.entitlements.plans.find((p) => p.planCode === sub.version.plan.code && p.family === sub.family);
    return {
      family: sub.family,
      groupLabel: GROUP_LABELS[sub.family as Family] ?? sub.family,
      plan: { code: sub.version.plan.code, name: sub.version.plan.name },
      propertyTypes: typesWithLabels(versionTypes(sub.version)),
      status: sub.status,
      live: !!u?.live,
      unitLimit: sub.version.unitLimit,
      unitsUsed: u?.unitsUsed ?? 0,
      occupied: u?.occupied ?? 0,
      periodMonths: sub.periodMonths,
      startsAt: sub.startsAt,
      endsAt: sub.endsAt,
      graceEndsAt: sub.graceEndsAt,
      daysLeft: sub.status === "ACTIVE" ? Math.max(0, daysBetween(today, istDate(sub.endsAt))) : null,
      autoRenew: sub.autoRenew,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      scheduledChange: sub.scheduledChange ?? null,
      source: sub.source,
    };
  });
  // Properties no live plan covers (grouped by type) so the app can offer the right plan.
  const uncoveredMap = new Map<string, { typeKey: string; label: string; group: string; count: number }>();
  for (const u of state.entitlements.uncovered) {
    const row = uncoveredMap.get(u.typeKey) ?? { typeKey: u.typeKey, label: propertyTypeDef(u.typeKey)?.label ?? u.typeKey, group: u.group, count: 0 };
    row.count++;
    uncoveredMap.set(u.typeKey, row);
  }
  const slot = state.slot;
  const freeRow = state.free.row;
  const free = {
    status: !freeRow ? "AVAILABLE" : freeRow.userId !== userId && freeRow.status !== "RESET" ? "USED_ON_ANOTHER_ACCOUNT" : freeRow.status,
    propertyId: slot?.propertyId ?? null,
    kind: slot?.kind ?? null,
    listingLive: slot ? listingLive(slot, now) : false,
    listingEndsAt: slot?.listingEndsAt ?? null,
    listingRenewalsLeft: slot ? Math.max(0, s.free_listing_renewals - slot.listingRenewalsUsed) : s.free_listing_renewals,
    pgFreeUntil: slot?.kind === "PG_BEDS" && slot.startedAt ? periodEnd(slot.startedAt, s.free_pg_months) : null,
    pgBedsLimit: s.free_pg_beds,
    firstTenancyUsed: !!slot?.firstLeaseId,
    usedUpReason: freeRow?.usedUpReason ?? null,
  };
  // One banner the app can show at the top (most urgent first).
  const grace = plans.find((f) => f.status === "GRACE");
  const expiring = plans.find((f) => f.status === "ACTIVE" && f.daysLeft != null && f.daysLeft <= 7 && !f.cancelAtPeriodEnd);
  const expired = plans.find((f) => f.status === "EXPIRED" && !plans.some((x) => x.live && (x.family === f.family || x.family === "ALL")));
  const banner = grace
    ? { type: "GRACE", family: grace.family, message: "Your plan has ended. Renew now to keep your paid features." }
    : expiring
      ? { type: "EXPIRING", family: expiring.family, message: expiring.daysLeft === 0 ? "Your plan ends today." : `Your plan ends in ${expiring.daysLeft} day${expiring.daysLeft === 1 ? "" : "s"}.` }
      : expired
        ? { type: "EXPIRED", family: expired.family, message: "Your plan has expired. Renew to turn paid features back on." }
        : null;
  return {
    enforcement: s.enforce,
    plans,
    uncovered: [...uncoveredMap.values()],
    free,
    features: state.entitlements.features,
    allowances: state.entitlements.allowances,
    balances: balances.map((b) => ({ addonCode: b.addonCode, quantity: b._sum.quantity ?? 0 })),
    billingGstin: lp?.billingGstin ?? null,
    banner,
  };
}

/** GET /billing/history */
export async function history(userId: string, skip: number, take: number) {
  const where: Prisma.BillingOrderWhereInput = { userId, status: { in: ["PAID", "FAILED"] } };
  const [orders, total] = await Promise.all([prisma.billingOrder.findMany({ where, orderBy: { createdAt: "desc" }, skip, take, include: { payments: { select: { method: true, status: true, refundedPaise: true } } } }), prisma.billingOrder.count({ where })]);
  const invoices = await prisma.billingInvoice.findMany({ where: { orderId: { in: orders.map((o) => o.id) } }, select: { id: true, orderId: true, number: true } });
  return {
    items: orders.map((o) => {
      const it = o.items as { planName?: string; addonName?: string; periodMonths?: number; quantity?: number };
      const paid = o.payments.find((p) => p.status !== "FAILED");
      const inv = invoices.find((i) => i.orderId === o.id);
      return {
        id: o.id,
        purpose: o.purpose,
        title: it.planName ? `${it.planName}${it.periodMonths ? `, ${it.periodMonths} months` : ""}` : it.addonName ? `${it.addonName} x ${it.quantity ?? 1}` : o.purpose,
        status: o.status,
        totalPaise: num(o.totalPaise),
        refundedPaise: num(paid?.refundedPaise),
        method: paid?.method ?? null,
        paidAt: o.paidAt,
        createdAt: o.createdAt,
        invoice: inv ? { id: inv.id, number: inv.number } : null,
      };
    }),
    total,
  };
}

/** POST /billing/redeem: FREE_PLAN, FREE_ADDON or EXTRA_DAYS coupons, no payment. */
export async function redeemCoupon(userId: string, rawCode: string, now = new Date()) {
  const s = await billingSettings();
  const coupon = await resolveCoupon(userId, rawCode, { purpose: "REDEEM", subtotalPaise: 0 }, now);
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM billing_coupons WHERE id = ${coupon.id} FOR UPDATE`;
    const c = await tx.billingCoupon.findUniqueOrThrow({ where: { id: coupon.id } });
    if (c.maxRedemptionsTotal != null && c.redemptionsCount >= c.maxRedemptionsTotal) throw new CouponFailure("COUPON_LIMIT_REACHED");
    const mine = await tx.billingCouponRedemption.count({ where: { couponId: c.id, userId, status: { in: ["RESERVED", "REDEEMED"] } } });
    if (mine >= c.maxRedemptionsPerUser) throw new CouponFailure("COUPON_LIMIT_REACHED");

    let applied: { type: string; planCode?: string; endsAt?: Date; days?: number; addons?: { code: string; quantity: number }[] };
    if (c.type === "FREE_PLAN") {
      const pv = await planWithVersion(c.freePlanCode ?? "", now);
      if (!pv) throw new CouponFailure("COUPON_NOT_APPLICABLE");
      const family = pv.plan.family;
      const days = c.freePlanDays ?? 30;
      const sub = await tx.billingSubscription.findUnique({ where: { userId_family: { userId, family } } });
      if (sub && (sub.status === "ACTIVE" || sub.status === "GRACE")) {
        // Already on a plan: the free days extend it (no plan change).
        const endsAt = extendEnd(sub.endsAt, days);
        await tx.billingSubscription.update({ where: { id: sub.id }, data: { endsAt, graceEndsAt: graceEnd(endsAt, s.grace_days), status: "ACTIVE" } });
        await tx.billingSubscriptionEvent.create({ data: { subscriptionId: sub.id, type: "extended", data: { days, couponId: c.id }, actorType: "USER", actorId: userId } });
        applied = { type: "EXTENDED", days, endsAt };
      } else {
        const endsAt = extendEnd(now, days);
        const data = { planVersionId: pv.version.id, status: "ACTIVE", seats: 0, periodMonths: 0, startsAt: now, endsAt, graceEndsAt: graceEnd(endsAt, s.grace_days), periodPaidPaise: BigInt(0), source: "COUPON", cancelAtPeriodEnd: false, scheduledChange: Prisma.DbNull, paidFeatureUsedAt: null };
        const saved = sub ? await tx.billingSubscription.update({ where: { id: sub.id }, data }) : await tx.billingSubscription.create({ data: { ...data, userId, family } });
        await tx.billingSubscriptionEvent.create({ data: { subscriptionId: saved.id, type: "complimentary_granted", data: { days, couponId: c.id, planVersionId: pv.version.id }, actorType: "USER", actorId: userId } });
        applied = { type: "FREE_PLAN", planCode: pv.plan.code, days, endsAt };
      }
    } else if (c.type === "FREE_ADDON") {
      const addons = ((c.freeAddons as { code: string; quantity: number }[] | null) ?? []).filter((a) => a.quantity > 0);
      if (!addons.length) throw new CouponFailure("COUPON_NOT_APPLICABLE");
      for (const a of addons) await tx.billingAddonBalance.create({ data: { userId, addonCode: a.code, quantity: a.quantity, source: "COUPON", sourceRef: c.id } });
      applied = { type: "FREE_ADDON", addons };
    } else {
      const days = c.extraDays ?? 0;
      const subs = await tx.billingSubscription.findMany({ where: { userId, status: { in: ["ACTIVE", "GRACE"] } } });
      if (!days || !subs.length) throw new CouponFailure("COUPON_NOT_APPLICABLE");
      for (const sub of subs) {
        const endsAt = extendEnd(sub.endsAt, days);
        await tx.billingSubscription.update({ where: { id: sub.id }, data: { endsAt, graceEndsAt: graceEnd(endsAt, s.grace_days), status: "ACTIVE" } });
        await tx.billingSubscriptionEvent.create({ data: { subscriptionId: sub.id, type: "extended", data: { days, couponId: c.id }, actorType: "USER", actorId: userId } });
      }
      applied = { type: "EXTRA_DAYS", days };
    }
    await tx.billingCouponRedemption.create({ data: { couponId: c.id, userId, orderId: null, status: "REDEEMED" } });
    await tx.billingCoupon.update({ where: { id: c.id }, data: { redemptionsCount: { increment: 1 } } });
    return applied;
  });
  console.info("[billing] coupon redeemed", { couponId: coupon.id, type: result.type });
  await refreshListingVisibility(userId);
  return { ...result, title: coupon.title };
}

/** GET /billing/referral: my code (created on first call) and how many joined / rewarded. */
export async function myReferral(userId: string) {
  let row = await prisma.billingReferralCode.findUnique({ where: { userId } });
  for (let i = 0; !row && i < 5; i++) {
    row = await prisma.billingReferralCode.create({ data: { userId, code: generateCode(8, "SR") } }).catch(() => null);
  }
  if (!row) throw new Error("referral code");
  const [joined, rewarded, mine] = await Promise.all([
    prisma.billingReferral.count({ where: { referrerId: userId } }),
    prisma.billingReferral.count({ where: { referrerId: userId, rewardedAt: { not: null } } }),
    prisma.billingReferral.findUnique({ where: { refereeId: userId } }),
  ]);
  const s = await billingSettings();
  return { code: row.code, joined, rewarded, rewardDays: s.referral_reward_days, referredBy: mine ? { rewarded: !!mine.rewardedAt } : null };
}

/** POST /billing/referral/apply: a new landlord enters a friend's code before their first payment. */
export async function applyReferral(userId: string, rawCode: string) {
  const code = normalizeCode(rawCode);
  const owner = code ? await prisma.billingReferralCode.findUnique({ where: { code } }) : null;
  if (!owner || owner.userId === userId) throw new AccountError("REFERRAL_INVALID", "This referral code isn't valid.");
  const [existing, paid, user] = await Promise.all([
    prisma.billingReferral.findUnique({ where: { refereeId: userId } }),
    prisma.billingOrder.count({ where: { userId, status: "PAID", totalPaise: { gt: 0 } } }),
    prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true } }),
  ]);
  if (existing) throw new AccountError("REFERRAL_NOT_ELIGIBLE", "You've already used a referral code.");
  if (paid > 0) throw new AccountError("REFERRAL_NOT_ELIGIBLE", "Referral codes work only before your first payment.");
  if (user && Date.now() - user.createdAt.getTime() > 60 * 86_400_000) throw new AccountError("REFERRAL_NOT_ELIGIBLE", "Referral codes work only for new accounts.");
  await prisma.billingReferral.create({ data: { refereeId: userId, referrerId: owner.userId } });
  const s = await billingSettings();
  return { ok: true, rewardDays: s.referral_reward_days };
}

async function liveSub(userId: string, family: Family) {
  const sub = await prisma.billingSubscription.findUnique({ where: { userId_family: { userId, family } } });
  if (!sub || !(sub.status === "ACTIVE" || sub.status === "GRACE")) throw new AccountError("NO_PLAN", "You don't have an active plan.");
  return sub;
}

/** Cancel at the end of the period (no refund; paid features stay on until the end date). */
export async function setCancelAtPeriodEnd(userId: string, family: Family, cancel: boolean) {
  const sub = await liveSub(userId, family);
  if (sub.cancelAtPeriodEnd === cancel) return sub;
  const updated = await prisma.billingSubscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: cancel, ...(cancel ? { autoRenew: false } : {}) } });
  await prisma.billingSubscriptionEvent.create({ data: { subscriptionId: sub.id, type: cancel ? "cancelled" : "resumed", data: { atPeriodEnd: true }, actorType: "USER", actorId: userId } });
  return updated;
}

/** A smaller plan from the next renewal (Pro → Starter). Null clears it. */
export async function scheduleDowngrade(userId: string, family: Family, planCode: string | null) {
  const sub = await liveSub(userId, family);
  if (planCode) {
    const pv = await planWithVersion(planCode);
    if (!pv || !pv.plan.isActive || pv.plan.family !== family) throw new AccountError("NOT_ALLOWED", "Choose a plan of the same kind.");
    const state = await billingStateOf(userId);
    const covered = unitsCoveredBy(state.properties, state.freePropertyId, { family, propertyTypes: versionTypes(pv.version) });
    if (pv.version.unitLimit != null && covered.units > pv.version.unitLimit) throw new AccountError("NOT_ALLOWED", `This plan covers up to ${pv.version.unitLimit} and you have ${covered.units}.`);
  }
  const value = planCode ? { type: "DOWNGRADE", planCode, at: sub.endsAt.toISOString() } : Prisma.DbNull;
  const updated = await prisma.billingSubscription.update({ where: { id: sub.id }, data: { scheduledChange: value } });
  await prisma.billingSubscriptionEvent.create({ data: { subscriptionId: sub.id, type: planCode ? "downgrade_scheduled" : "downgrade_cleared", data: planCode ? { planCode } : {}, actorType: "USER", actorId: userId } });
  return updated;
}

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export async function setBillingGstin(userId: string, raw: string | null) {
  const gstin = raw?.trim().toUpperCase() || null;
  if (gstin && !GSTIN.test(gstin)) throw new AccountError("GSTIN_INVALID", "Enter a valid 15 character GSTIN.");
  const lp = await prisma.landlordProfile.findUnique({ where: { userId }, select: { userId: true } });
  if (!lp) throw new AccountError("NOT_ALLOWED", "Complete your landlord profile first.");
  await prisma.landlordProfile.update({ where: { userId }, data: { billingGstin: gstin } });
  return { billingGstin: gstin };
}
