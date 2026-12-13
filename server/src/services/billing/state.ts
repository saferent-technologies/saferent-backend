import type { BillingFreeSlot, BillingPlan, BillingPlanVersion, BillingSubscription } from "@prisma/client";
import { env } from "../../config/env";
import type { FeatureMap, Family, PeriodOption } from "../../lib/billing/catalog";
import { coversType, entitlementsOf, unitsOf, type PlanOffer, type PropertyForBilling, type SubscriptionState } from "../../lib/billing/entitlements";
import { identityKeyFor, type SlotState } from "../../lib/billing/freeSlot";
import type { VersionPricing } from "../../lib/billing/pricing";
import { prisma } from "../../lib/prisma";
import { billingProperties } from "./usage";

/* Loading billing state from MySQL (subscriptions, plan versions, the free slot) for the pure engine. */

export type VersionRow = BillingPlanVersion & { plan: BillingPlan };
export type SubscriptionRow = BillingSubscription & { version: VersionRow };

export const num = (b: bigint | number | null | undefined) => (b == null ? 0 : Number(b));

/** Periods with their prices. Old versions (base price + discount %) are read as explicit prices. */
export function versionPeriods(v: Pick<BillingPlanVersion, "periods" | "pricePaise" | "priceUnitMonths">): PeriodOption[] {
  const raw = (v.periods as unknown as Array<{ months: number; pricePaise?: number; discountPercent?: number }>) ?? [];
  return raw
    .map((p) => ({ months: p.months, pricePaise: typeof p.pricePaise === "number" ? p.pricePaise : Math.round(((num(v.pricePaise) * p.months) / Math.max(1, v.priceUnitMonths)) * (1 - (p.discountPercent ?? 0) / 100)) }))
    .sort((a, b) => a.months - b.months);
}

/** Property types a version covers (null = every type of its group). */
export function versionTypes(v: Pick<BillingPlanVersion, "propertyTypes">): string[] | null {
  const t = v.propertyTypes as unknown;
  return Array.isArray(t) && t.length ? (t as string[]) : null;
}

/** Active plans (current versions) for suggestions. */
export async function planOffers(at = new Date()): Promise<PlanOffer[]> {
  const plans = await prisma.billingPlan.findMany({ where: { isActive: true } });
  const out: PlanOffer[] = [];
  for (const p of plans) {
    const v = await activeVersion(p.id, at);
    if (v) out.push({ code: p.code, family: p.family as Family, sortOrder: p.sortOrder, propertyTypes: versionTypes(v), features: v.features as FeatureMap, unitLimit: v.unitLimit });
  }
  return out;
}

export function versionPricing(v: BillingPlanVersion): VersionPricing {
  return { periods: versionPeriods(v) };
}

/** The version that applies at `at` (new purchases and renewals use it). */
export async function activeVersion(planId: string, at = new Date()): Promise<VersionRow | null> {
  return prisma.billingPlanVersion.findFirst({ where: { planId, effectiveFrom: { lte: at } }, orderBy: { version: "desc" }, include: { plan: true } });
}

export async function planWithVersion(code: string, at = new Date()) {
  const plan = await prisma.billingPlan.findUnique({ where: { code } });
  if (!plan) return null;
  const version = await activeVersion(plan.id, at);
  return version ? { plan, version } : null;
}

export async function subscriptionsOf(userId: string): Promise<SubscriptionRow[]> {
  const rows = await prisma.billingSubscription.findMany({ where: { userId } });
  if (!rows.length) return [];
  const versions = await prisma.billingPlanVersion.findMany({ where: { id: { in: rows.map((r) => r.planVersionId) } }, include: { plan: true } });
  return rows.map((r) => ({ ...r, version: versions.find((v) => v.id === r.planVersionId)! }));
}

export function subState(s: SubscriptionRow): SubscriptionState {
  return {
    family: s.family as Family,
    propertyTypes: versionTypes(s.version),
    planCode: s.version.plan.code,
    status: s.status as SubscriptionState["status"],
    unitLimit: s.version.unitLimit,
    features: s.version.features as FeatureMap,
    endsAt: s.endsAt,
    graceEndsAt: s.graceEndsAt,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
  };
}

/** The person behind an account for the free chance: PAN, else Aadhaar e-KYC, else the verified phone. */
export async function identityKeyOf(userId: string): Promise<string> {
  const [user, landlord, idv] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { phoneNumber: true } }),
    prisma.landlordProfile.findUnique({ where: { userId }, select: { pan: true, kycStatus: true } }),
    prisma.identityVerification.findFirst({ where: { userId, status: "COMPLETED", name: { not: null }, dob: { not: null }, aadhaarLast4: { not: null } }, orderBy: { completedAt: "desc" }, select: { name: true, dob: true, aadhaarLast4: true } }),
  ]);
  const pan = landlord?.kycStatus === "APPROVED" ? landlord.pan : null;
  return identityKeyFor(env.OTP_PEPPER, {
    pan,
    aadhaar: idv ? { name: idv.name!, dob: idv.dob!, last4: idv.aadhaarLast4! } : null,
    phone: user?.phoneNumber ?? `USER:${userId}`,
  });
}

export function slotState(r: BillingFreeSlot): SlotState {
  return {
    status: r.status as SlotState["status"],
    propertyId: r.propertyId,
    kind: (r.kind as SlotState["kind"]) ?? null,
    startedAt: r.startedAt,
    listingEndsAt: r.listingEndsAt,
    listingRenewalsUsed: r.listingRenewalsUsed,
    firstLeaseId: r.firstLeaseId,
    usedUpAt: r.usedUpAt,
    usedUpReason: (r.usedUpReason as SlotState["usedUpReason"]) ?? null,
  };
}

/** The person's latest free slot (any of their accounts), or null when they never used it. */
export async function freeSlotOf(userId: string): Promise<{ row: BillingFreeSlot | null; identityKey: string }> {
  const identityKey = await identityKeyOf(userId);
  const row = await prisma.billingFreeSlot.findFirst({ where: { identityKey }, orderBy: { createdAt: "desc" } });
  return { row, identityKey };
}

/** Everything the engine needs for one landlord. */
export async function billingStateOf(userId: string) {
  const [subs, free] = await Promise.all([subscriptionsOf(userId), freeSlotOf(userId)]);
  // The free slot belongs to this account only when it was used here (another account of the same person doesn't share properties).
  const slot = free.row && free.row.userId === userId ? slotState(free.row) : null;
  const [properties, offers] = await Promise.all([billingProperties(userId), planOffers()]);
  const entitlements = entitlementsOf(subs.map(subState), slot, properties, offers);
  const freePropertyId = slot?.status === "IN_USE" ? slot.propertyId : null;
  return { subs, free, slot, properties, freePropertyId, entitlements };
}

/** Units of the owner's properties (not the free one) that a plan with these types would cover. */
export function unitsCoveredBy(properties: PropertyForBilling[], freePropertyId: string | null, plan: { family: Family; propertyTypes: string[] | null }) {
  let units = 0;
  let occupied = 0;
  for (const p of properties) {
    if (p.archived || p.id === freePropertyId || !coversType(plan, p)) continue;
    const u = unitsOf(p);
    units += u.units;
    occupied += u.occupied;
  }
  return { units, occupied };
}
