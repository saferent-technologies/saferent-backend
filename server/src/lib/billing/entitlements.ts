import { BOOLEAN_FEATURES, DEFAULT_PLANS, FREE_FEATURES, NUMBER_FEATURES, type BooleanFeature, type Family, type FeatureMap, type NumberFeature } from "./catalog";
import { freeCapacity, type SlotState } from "./freeSlot";

/*
 * What a landlord may do now (pure). Inputs: their subscriptions (per family), the free slot and usage.
 * GRACE works like ACTIVE (with a renew banner). EXPIRED / CANCELLED give nothing: data stays readable,
 * paid actions are blocked with 402 PLAN_REQUIRED.
 */

export type Reason = "FEATURE" | "UNIT_LIMIT" | "FREE_USED_UP" | "EXPIRED";

// ───── Billing units ─────

export interface PropertyForBilling {
  id: string;
  structure: "MULTI_UNIT" | "VILLA" | "SINGLE_UNIT" | "ROOMS_BEDS";
  archived: boolean;
  /** Active, non-archived units (flats, villas, portions, plots). */
  units: Array<{ occupied: boolean }>;
  /** Active beds (PG / hostel). */
  beds: Array<{ occupied: boolean }>;
}

export const familyOf = (structure: PropertyForBilling["structure"]): Family => (structure === "ROOMS_BEDS" ? "PG" : "RESIDENTIAL");

/** Units a property counts as: single unit properties 1; apartments / buildings / villa communities each unit; PG / hostel each bed. */
export function unitsOf(p: PropertyForBilling): { units: number; occupied: number } {
  if (p.archived) return { units: 0, occupied: 0 };
  if (p.structure === "ROOMS_BEDS") return { units: p.beds.length, occupied: p.beds.filter((b) => b.occupied).length };
  if (p.structure === "SINGLE_UNIT") return { units: 1, occupied: p.units.some((u) => u.occupied) ? 1 : 0 };
  return { units: Math.max(1, p.units.length), occupied: p.units.filter((u) => u.occupied).length };
}

export type Usage = Record<Family, { units: number; occupied: number }>;

/** Usage per family, leaving out the free property (it doesn't count against a plan). */
export function usageOf(properties: PropertyForBilling[], freePropertyId: string | null): Usage {
  const u: Usage = { RESIDENTIAL: { units: 0, occupied: 0 }, PG: { units: 0, occupied: 0 } };
  for (const p of properties) {
    if (p.id === freePropertyId) continue;
    const x = unitsOf(p);
    u[familyOf(p.structure)].units += x.units;
    u[familyOf(p.structure)].occupied += x.occupied;
  }
  return u;
}

// ───── Entitlements ─────

export interface SubscriptionState {
  family: Family;
  planCode: string;
  status: "ACTIVE" | "GRACE" | "EXPIRED" | "CANCELLED";
  unitLimit: number | null;
  features: FeatureMap;
}

export interface Entitlements {
  features: Record<BooleanFeature, boolean>;
  allowances: Record<NumberFeature, number>;
  families: Record<Family, { live: boolean; planCode: string | null; status: SubscriptionState["status"] | null; unitLimit: number | null; unitsUsed: number; occupied: number; features: FeatureMap }>;
  free: { live: boolean; propertyId: string | null };
}

const live = (s: SubscriptionState | undefined) => !!s && (s.status === "ACTIVE" || s.status === "GRACE");

export function entitlementsOf(subs: SubscriptionState[], free: SlotState | null, usage: Usage): Entitlements {
  const features = Object.fromEntries(BOOLEAN_FEATURES.map((k) => [k, false])) as Record<BooleanFeature, boolean>;
  const allowances = Object.fromEntries(NUMBER_FEATURES.map((k) => [k, 0])) as Record<NumberFeature, number>;
  const freeLive = free?.status === "IN_USE";
  if (freeLive) for (const k of BOOLEAN_FEATURES) if (FREE_FEATURES[k]) features[k] = true;
  const families = {} as Entitlements["families"];
  for (const fam of ["RESIDENTIAL", "PG"] as const) {
    const s = subs.find((x) => x.family === fam);
    families[fam] = { live: live(s), planCode: s?.planCode ?? null, status: s?.status ?? null, unitLimit: s?.unitLimit ?? null, unitsUsed: usage[fam].units, occupied: usage[fam].occupied, features: live(s) ? s!.features : {} };
    if (!live(s)) continue;
    for (const k of BOOLEAN_FEATURES) if (s!.features[k]) features[k] = true;
    for (const k of NUMBER_FEATURES) allowances[k] = Math.max(allowances[k], Number(s!.features[k] ?? 0));
  }
  return { features, allowances, families, free: { live: freeLive, propertyId: free?.propertyId ?? null } };
}

export interface Block {
  reason: Reason;
  feature?: string;
  suggestedPlan: string;
  message: string;
}

/** Default plan codes to suggest (plans added in the portal are offered by the app's plan list). */
const STARTER_OF: Record<Family, string> = { RESIDENTIAL: "STARTER", PG: "PG_STARTER" };
const PRO_OF: Record<Family, string> = { RESIDENTIAL: "PRO", PG: "PG_PRO" };
export const suggestFor = (family: Family, current: string | null) => (current ? PRO_OF[family] : STARTER_OF[family]);
/** No plan yet: the starter plan when it includes the feature, else the pro plan. */
const planWith = (family: Family, feature: BooleanFeature) => (DEFAULT_PLANS.find((p) => p.code === STARTER_OF[family])?.features[feature] ? STARTER_OF[family] : PRO_OF[family]);

/**
 * A landlord action that needs a feature. `freeCovered`: the action is on the free property within
 * the free tenancy (listing / lease + rent tracking are allowed there).
 */
export function checkFeature(e: Entitlements, feature: BooleanFeature, family: Family, opts: { freeCovered?: boolean } = {}): Block | null {
  const f = e.families[family];
  if (opts.freeCovered && e.free.live && FREE_FEATURES[feature]) return null;
  if (f.live) {
    if (f.features[feature]) return null;
    return { reason: "FEATURE", feature, suggestedPlan: PRO_OF[family], message: "Upgrade your plan to use this feature." };
  }
  if (f.status === "EXPIRED" || f.status === "CANCELLED") return { reason: "EXPIRED", feature, suggestedPlan: f.planCode ?? suggestFor(family, null), message: "Your plan has expired. Renew it to continue." };
  if (opts.freeCovered === false && e.free.propertyId) return { reason: "FREE_USED_UP", feature, suggestedPlan: planWith(family, feature), message: "Your free plan covers your first property and its first tenancy. Choose a plan to continue." };
  return { reason: "FEATURE", feature, suggestedPlan: planWith(family, feature), message: "Choose a plan to use this feature." };
}

/**
 * Adding units (a property, a flat, a bed). `adding` = how many units the action adds to this family.
 * The free slot covers the first property (1 unit, or up to N PG beds) when it can still be claimed.
 */
export function checkUnitSlot(e: Entitlements, family: Family, adding: number, opts: { freeClaimable: boolean; freeKind?: "UNIT" | "PG_BEDS"; freeBedsLimit?: number }): Block | null {
  const f = e.families[family];
  if (f.live) {
    if (f.unitLimit != null && f.unitsUsed + adding > f.unitLimit) return { reason: "UNIT_LIMIT", suggestedPlan: PRO_OF[family], message: `Your plan covers up to ${f.unitLimit} ${family === "PG" ? "beds" : "units"}. Upgrade to add more.` };
    return null;
  }
  if (opts.freeClaimable && f.unitsUsed === 0) {
    const cap = opts.freeKind ? freeCapacity(opts.freeKind, { free_pg_beds: opts.freeBedsLimit ?? 10 }) : 1;
    if (adding <= cap) return null;
    return { reason: "UNIT_LIMIT", suggestedPlan: suggestFor(family, null), message: family === "PG" ? `The free plan covers up to ${cap} beds. Choose a plan to add more.` : "The free plan covers one unit. Choose a plan to add more." };
  }
  if (f.status === "EXPIRED" || f.status === "CANCELLED") return { reason: "EXPIRED", suggestedPlan: f.planCode ?? suggestFor(family, null), message: "Your plan has expired. Renew it to continue." };
  return { reason: "FREE_USED_UP", suggestedPlan: suggestFor(family, null), message: "Your free property is already used. Choose a plan to add more." };
}
