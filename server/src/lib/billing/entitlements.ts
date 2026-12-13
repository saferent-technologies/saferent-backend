import { effectiveStatus, liveStatus } from "./allowances";
import { BOOLEAN_FEATURES, FREE_FEATURES, GROUP_LABELS, NUMBER_FEATURES, type BooleanFeature, type Family, type FeatureMap, type NumberFeature, type PropertyGroup } from "./catalog";
import { freeCapacity, type SlotState } from "./freeSlot";

/*
 * What a landlord may do now (pure). A property is covered by a live plan of its group whose property
 * types include its type, or by a live Complete (ALL) plan. GRACE works like ACTIVE (with a renew
 * banner). EXPIRED / CANCELLED give nothing: data stays readable, paid actions are blocked with 402.
 */

export type Reason = "FEATURE" | "UNIT_LIMIT" | "TYPE_NOT_COVERED" | "FREE_USED_UP" | "EXPIRED";

// ───── Billing units ─────

export interface PropertyForBilling {
  id: string;
  typeKey: string;
  group: PropertyGroup;
  structure: "MULTI_UNIT" | "VILLA" | "SINGLE_UNIT" | "ROOMS_BEDS";
  archived: boolean;
  /** Active, non-archived units (flats, villas, portions, shops, plots). */
  units: Array<{ occupied: boolean }>;
  /** Active beds (PG / hostel). */
  beds: Array<{ occupied: boolean }>;
}

/** Units a property counts as: single unit properties 1; buildings / communities each unit; PG / hostel each bed. */
export function unitsOf(p: Pick<PropertyForBilling, "structure" | "archived" | "units" | "beds">): { units: number; occupied: number } {
  if (p.archived) return { units: 0, occupied: 0 };
  if (p.structure === "ROOMS_BEDS") return { units: p.beds.length, occupied: p.beds.filter((b) => b.occupied).length };
  if (p.structure === "SINGLE_UNIT") return { units: 1, occupied: p.units.some((u) => u.occupied) ? 1 : 0 };
  return { units: Math.max(1, p.units.length), occupied: p.units.filter((u) => u.occupied).length };
}

// ───── Plans ─────

export interface SubscriptionState {
  family: Family;
  planCode: string;
  status: "ACTIVE" | "GRACE" | "EXPIRED" | "CANCELLED";
  unitLimit: number | null;
  /** Property type keys covered. NULL = every type of the group (ALL: every type). */
  propertyTypes: string[] | null;
  features: FeatureMap;
  /** Dates: an ACTIVE plan past its end date is treated as ended even before the job runs. */
  endsAt?: Date | null;
  graceEndsAt?: Date | null;
  cancelAtPeriodEnd?: boolean;
}

/** Active plans for suggestions (cheapest fitting plan first). */
export interface PlanOffer {
  code: string;
  family: Family;
  sortOrder: number;
  propertyTypes: string[] | null;
  features: FeatureMap;
  unitLimit: number | null;
}

export const isLive = (s: Pick<SubscriptionState, "status" | "endsAt" | "graceEndsAt" | "cancelAtPeriodEnd"> | undefined | null, now = new Date()) => !!s && liveStatus(effectiveStatus(s, now));

export function coversType(s: Pick<SubscriptionState, "family" | "propertyTypes">, target: { typeKey: string; group: PropertyGroup }): boolean {
  if (s.family !== "ALL" && s.family !== target.group) return false;
  return !s.propertyTypes || s.propertyTypes.length === 0 || s.propertyTypes.includes(target.typeKey);
}

export interface PlanUsage extends SubscriptionState {
  live: boolean;
  unitsUsed: number;
  occupied: number;
}

export interface Entitlements {
  /** Account wide: any live plan (or the free property) has it. */
  features: Record<BooleanFeature, boolean>;
  allowances: Record<NumberFeature, number>;
  plans: PlanUsage[];
  free: { live: boolean; propertyId: string | null };
  /** Properties (not free, not archived) that no live plan covers. */
  uncovered: Array<{ id: string; typeKey: string; group: PropertyGroup }>;
  offers: PlanOffer[];
}

/** The live plan that covers a type: the group plan first, else Complete. */
export function coverOf(plans: PlanUsage[], target: { typeKey: string; group: PropertyGroup }): PlanUsage | null {
  return plans.find((p) => p.live && p.family === target.group && coversType(p, target)) ?? plans.find((p) => p.live && p.family === "ALL" && coversType(p, target)) ?? null;
}

export function entitlementsOf(subs: SubscriptionState[], free: SlotState | null, properties: PropertyForBilling[], offers: PlanOffer[] = []): Entitlements {
  const features = Object.fromEntries(BOOLEAN_FEATURES.map((k) => [k, false])) as Record<BooleanFeature, boolean>;
  const allowances = Object.fromEntries(NUMBER_FEATURES.map((k) => [k, 0])) as Record<NumberFeature, number>;
  const freeLive = free?.status === "IN_USE";
  if (freeLive) for (const k of BOOLEAN_FEATURES) if (FREE_FEATURES[k]) features[k] = true;
  const plans: PlanUsage[] = subs.map((s) => ({ ...s, status: effectiveStatus(s), live: isLive(s), unitsUsed: 0, occupied: 0 }));
  for (const p of plans) {
    if (!p.live) continue;
    for (const k of BOOLEAN_FEATURES) if (p.features[k]) features[k] = true;
    for (const k of NUMBER_FEATURES) allowances[k] = Math.max(allowances[k], Number(p.features[k] ?? 0));
  }
  const uncovered: Entitlements["uncovered"] = [];
  for (const prop of properties) {
    if (prop.archived || (freeLive && prop.id === free?.propertyId)) continue;
    const cover = coverOf(plans, prop);
    if (!cover) {
      uncovered.push({ id: prop.id, typeKey: prop.typeKey, group: prop.group });
      continue;
    }
    const u = unitsOf(prop);
    cover.unitsUsed += u.units;
    cover.occupied += u.occupied;
  }
  return { features, allowances, plans, free: { live: freeLive, propertyId: free?.propertyId ?? null }, uncovered, offers };
}

export interface Block {
  reason: Reason;
  feature?: string;
  suggestedPlan: string;
  message: string;
}

export interface Target {
  typeKey: string;
  group: PropertyGroup;
  /** "Office space", "Apartment" … for messages. */
  typeLabel?: string;
}

/** Cheapest fitting plan (lowest level) for a type and feature; Complete last. Falls back to COMPLETE. */
export function suggestPlan(offers: PlanOffer[], target: Target, feature?: BooleanFeature, minLevelAbove?: { family: Family; sortOrder: number }): string {
  const fit = offers
    .filter((o) => coversType(o, target) && (!feature || o.features[feature]))
    .filter((o) => !minLevelAbove || o.family !== minLevelAbove.family || o.sortOrder > minLevelAbove.sortOrder)
    .sort((a, b) => (a.family === "ALL" ? 1 : 0) - (b.family === "ALL" ? 1 : 0) || a.sortOrder - b.sortOrder);
  return fit[0]?.code ?? "COMPLETE";
}

const typeWord = (t: Target) => t.typeLabel ?? GROUP_LABELS[t.group].toLowerCase();

/** The last (not live) plan that would have covered this type, for "renew" messages. */
function lapsedCover(e: Entitlements, t: Target) {
  return e.plans.find((p) => !p.live && coversType(p, t) && (p.status === "EXPIRED" || p.status === "CANCELLED"));
}

/**
 * A landlord action that needs a feature on a property of this type. `freeCovered`: the action is on the
 * free property (listing / lease + rent tracking are allowed there).
 */
export function checkFeature(e: Entitlements, feature: BooleanFeature, target: Target, opts: { freeCovered?: boolean } = {}): Block | null {
  if (opts.freeCovered && e.free.live && FREE_FEATURES[feature]) return null;
  const cover = coverOf(e.plans, target);
  if (cover) {
    if (cover.features[feature]) return null;
    // Complete may cover it even when the group plan doesn't have the feature.
    const all = e.plans.find((p) => p.live && p.family === "ALL" && coversType(p, target) && p.features[feature]);
    if (all) return null;
    return { reason: "FEATURE", feature, suggestedPlan: suggestPlan(e.offers, target, feature, { family: cover.family, sortOrder: e.offers.find((o) => o.code === cover.planCode)?.sortOrder ?? 0 }), message: "This feature isn't included in your current plan. Upgrade to use it." };
  }
  const lapsed = lapsedCover(e, target);
  if (lapsed) return { reason: "EXPIRED", feature, suggestedPlan: lapsed.planCode, message: "Your plan has expired. Renew it to continue." };
  if (opts.freeCovered === false && e.free.propertyId) return { reason: "FREE_USED_UP", feature, suggestedPlan: suggestPlan(e.offers, target, feature), message: "Your free plan covers your first property and its first tenancy. Choose a plan to continue." };
  if (e.plans.some((p) => p.live)) return { reason: "TYPE_NOT_COVERED", feature, suggestedPlan: suggestPlan(e.offers, target, feature), message: `Your current plan doesn't cover ${typeWord(target)}. Choose a plan for it, or SafeRent Complete.` };
  return { reason: "FEATURE", feature, suggestedPlan: suggestPlan(e.offers, target, feature), message: "This feature isn't included in the free plan. Choose a plan to use it." };
}

/**
 * Adding units (a property, a flat, a bed) of this type. The free slot covers the first property
 * (1 unit, or up to N PG beds) when it can still be claimed.
 */
export function checkUnitSlot(e: Entitlements, target: Target, adding: number, opts: { freeClaimable: boolean; freeKind?: "UNIT" | "PG_BEDS"; freeBedsLimit?: number }): Block | null {
  const word = target.group === "PG" ? "beds" : "units";
  const cover = coverOf(e.plans, target);
  if (cover) {
    if (cover.unitLimit != null && cover.unitsUsed + adding > cover.unitLimit) {
      return { reason: "UNIT_LIMIT", suggestedPlan: suggestPlan(e.offers.filter((o) => o.unitLimit == null || o.unitLimit >= cover.unitsUsed + adding), target, undefined, { family: cover.family, sortOrder: e.offers.find((o) => o.code === cover.planCode)?.sortOrder ?? 0 }), message: `You have reached the ${cover.unitLimit} ${cover.unitLimit === 1 ? word.replace(/s$/, "") : word} limit of your plan. Upgrade to add more.` };
    }
    return null;
  }
  const anyUsed = e.plans.some((p) => p.unitsUsed > 0) || e.uncovered.length > 0;
  if (opts.freeClaimable && !anyUsed) {
    const cap = opts.freeKind ? freeCapacity(opts.freeKind, { free_pg_beds: opts.freeBedsLimit ?? 10 }) : 1;
    if (adding <= cap) return null;
    return { reason: "UNIT_LIMIT", suggestedPlan: suggestPlan(e.offers, target), message: target.group === "PG" ? `You have reached the ${cap} bed limit of the free plan. Choose a plan to add more.` : "You have reached the 1 unit limit of the free plan. Choose a plan to add more." };
  }
  const lapsed = lapsedCover(e, target);
  if (lapsed) return { reason: "EXPIRED", suggestedPlan: lapsed.planCode, message: "Your plan has expired. Renew it to continue." };
  if (e.plans.some((p) => p.live)) return { reason: "TYPE_NOT_COVERED", suggestedPlan: suggestPlan(e.offers, target), message: `Your current plan doesn't cover ${typeWord(target)}. Choose a plan for it, or SafeRent Complete.` };
  return { reason: "FREE_USED_UP", suggestedPlan: suggestPlan(e.offers, target), message: "Your free plan covers one property, and it is already in use. Choose a plan to add more." };
}
