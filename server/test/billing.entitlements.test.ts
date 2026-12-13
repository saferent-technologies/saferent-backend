import { describe, expect, it } from "vitest";
import { DEFAULT_PLANS, groupOfType } from "../src/lib/billing/catalog";
import { checkFeature, checkUnitSlot, coverOf, entitlementsOf, unitsOf, type PlanOffer, type PropertyForBilling, type SubscriptionState } from "../src/lib/billing/entitlements";
import { EMPTY_SLOT, type SlotState } from "../src/lib/billing/freeSlot";

const plan = (code: string, status: SubscriptionState["status"] = "ACTIVE", propertyTypes: string[] | null = null): SubscriptionState => {
  const p = DEFAULT_PLANS.find((x) => x.code === code)!;
  return { family: p.family, planCode: code, status, unitLimit: p.unitLimit, propertyTypes: propertyTypes ?? p.propertyTypes, features: p.features };
};
const offers: PlanOffer[] = DEFAULT_PLANS.map((p) => ({ code: p.code, family: p.family, sortOrder: p.sortOrder, propertyTypes: p.propertyTypes, features: p.features, unitLimit: p.unitLimit }));
const units = (n: number, occ = 0) => Array.from({ length: n }, (_, i) => ({ occupied: i < occ }));
const prop = (id: string, typeKey: string, group: PropertyForBilling["group"], structure: PropertyForBilling["structure"], u = 1, occ = 0): PropertyForBilling => ({ id, typeKey, group, structure, archived: false, units: structure === "ROOMS_BEDS" ? [] : units(u, occ), beds: structure === "ROOMS_BEDS" ? units(u, occ) : [] });
const APT = { typeKey: "APARTMENT", group: "RESIDENTIAL" as const };
const SHOP = { typeKey: "SHOP", group: "COMMERCIAL" as const };
const PG = { typeKey: "PG", group: "PG" as const };
const freeSlot: SlotState = { ...EMPTY_SLOT, status: "IN_USE", propertyId: "free", kind: "UNIT" };

describe("property groups", () => {
  it("type → group", () => {
    expect(groupOfType("RESIDENTIAL", "ROOMS_BEDS")).toBe("PG");
    expect(groupOfType("COMMERCIAL", "MULTI_UNIT")).toBe("COMMERCIAL");
    expect(groupOfType("LAND", "SINGLE_UNIT")).toBe("LAND");
    expect(groupOfType("RESIDENTIAL", "MULTI_UNIT")).toBe("RESIDENTIAL");
  });
  it("counts units per property kind", () => {
    expect(unitsOf(prop("a", "APARTMENT", "RESIDENTIAL", "MULTI_UNIT", 8, 3))).toEqual({ units: 8, occupied: 3 });
    expect(unitsOf(prop("pg", "PG", "PG", "ROOMS_BEDS", 30, 12))).toEqual({ units: 30, occupied: 12 });
  });
});

describe("plans cover their property types only", () => {
  it("a homes plan covers homes, not shops or PGs", () => {
    const e = entitlementsOf([plan("PRO")], null, [prop("a", "APARTMENT", "RESIDENTIAL", "MULTI_UNIT", 5, 2), prop("s", "SHOP", "COMMERCIAL", "MULTI_UNIT", 2)], offers);
    expect(checkFeature(e, "inspections", APT)).toBeNull();
    expect(checkFeature(e, "inspections", SHOP)).toMatchObject({ reason: "TYPE_NOT_COVERED", suggestedPlan: "COMMERCIAL_PRO" });
    expect(checkUnitSlot(e, PG, 1, { freeClaimable: false })).toMatchObject({ reason: "TYPE_NOT_COVERED", suggestedPlan: "PG_STARTER" });
    expect(e.uncovered.map((u) => u.id)).toEqual(["s"]);
    expect(e.plans[0]!.unitsUsed).toBe(5);
  });
  it("a plan narrowed to some types covers only those", () => {
    const e = entitlementsOf([plan("PRO", "ACTIVE", ["APARTMENT"])], null, [], offers);
    expect(checkFeature(e, "documents", APT)).toBeNull();
    expect(checkFeature(e, "documents", { typeKey: "VILLA", group: "RESIDENTIAL" })?.reason).toBe("TYPE_NOT_COVERED");
  });
  it("SafeRent Complete covers every type and every feature", () => {
    const e = entitlementsOf([plan("COMPLETE")], null, [prop("a", "APARTMENT", "RESIDENTIAL", "MULTI_UNIT", 50), prop("s", "SHOP", "COMMERCIAL", "MULTI_UNIT", 5), prop("p", "PG", "PG", "ROOMS_BEDS", 80)], offers);
    for (const t of [APT, SHOP, PG, { typeKey: "AGRICULTURAL_LAND", group: "LAND" as const }]) {
      expect(checkFeature(e, "society", t)).toBeNull();
      expect(checkUnitSlot(e, t, 100, { freeClaimable: false })).toBeNull();
    }
    expect(e.uncovered).toEqual([]);
  });
  it("group plan first, Complete fills missing features", () => {
    const e = entitlementsOf([plan("STARTER"), plan("COMPLETE")], null, [prop("a", "APARTMENT", "RESIDENTIAL", "MULTI_UNIT", 4)], offers);
    expect(coverOf(e.plans, APT)?.planCode).toBe("STARTER");
    expect(checkFeature(e, "inspections", APT)).toBeNull();
  });
});

describe("limits, expiry and the free property", () => {
  it("Starter: 10 units, Pro suggested above", () => {
    const e = entitlementsOf([plan("STARTER")], null, [prop("a", "APARTMENT", "RESIDENTIAL", "MULTI_UNIT", 9)], offers);
    expect(checkUnitSlot(e, APT, 1, { freeClaimable: false })).toBeNull();
    expect(checkUnitSlot(e, APT, 2, { freeClaimable: false })).toMatchObject({ reason: "UNIT_LIMIT", suggestedPlan: "PRO" });
    expect(checkFeature(e, "inspections", APT)).toMatchObject({ reason: "FEATURE", suggestedPlan: "PRO" });
  });
  it("PG Starter bed limit", () => {
    const e = entitlementsOf([plan("PG_STARTER")], null, [prop("p", "PG", "PG", "ROOMS_BEDS", 28)], offers);
    expect(checkUnitSlot(e, PG, 2, { freeClaimable: false })).toBeNull();
    expect(checkUnitSlot(e, PG, 3, { freeClaimable: false })).toMatchObject({ reason: "UNIT_LIMIT", suggestedPlan: "PG_PRO" });
  });
  it("grace works; expired asks to renew the same plan", () => {
    expect(checkFeature(entitlementsOf([plan("PRO", "GRACE")], null, [], offers), "society", APT)).toBeNull();
    const e = entitlementsOf([plan("PRO", "EXPIRED")], null, [], offers);
    expect(checkFeature(e, "society", APT)).toMatchObject({ reason: "EXPIRED", suggestedPlan: "PRO" });
    expect(checkUnitSlot(e, APT, 1, { freeClaimable: false })?.reason).toBe("EXPIRED");
  });
  it("free: listing + lease tracking on the free property only", () => {
    const e = entitlementsOf([], freeSlot, [prop("free", "INDIVIDUAL_HOUSE", "RESIDENTIAL", "SINGLE_UNIT")], offers);
    expect(e.features.listing).toBe(true);
    expect(checkFeature(e, "lease_rent_tracking", APT, { freeCovered: true })).toBeNull();
    expect(checkFeature(e, "lease_rent_tracking", APT, { freeCovered: false })?.reason).toBe("FREE_USED_UP");
    expect(checkFeature(e, "receipts_pdf", APT, { freeCovered: true })).toMatchObject({ reason: "FEATURE", suggestedPlan: "STARTER" });
  });
  it("first property is free (1 unit, or up to 10 PG beds)", () => {
    const e = entitlementsOf([], null, [], offers);
    expect(checkUnitSlot(e, APT, 1, { freeClaimable: true, freeKind: "UNIT" })).toBeNull();
    expect(checkUnitSlot(e, APT, 4, { freeClaimable: true, freeKind: "UNIT" })?.reason).toBe("UNIT_LIMIT");
    expect(checkUnitSlot(e, PG, 10, { freeClaimable: true, freeKind: "PG_BEDS", freeBedsLimit: 10 })).toBeNull();
    expect(checkUnitSlot(e, APT, 1, { freeClaimable: false })?.reason).toBe("FREE_USED_UP");
  });
  it("uncovered never counts the property holding the free slot while it is IN_USE", () => {
    const props = [prop("free", "APARTMENT", "RESIDENTIAL", "MULTI_UNIT", 4, 1), prop("p2", "VILLA", "RESIDENTIAL", "VILLA", 3), prop("s", "SHOP", "COMMERCIAL", "MULTI_UNIT", 2)];
    expect(entitlementsOf([], freeSlot, props, offers).uncovered.map((u) => u.id)).toEqual(["p2", "s"]);
    // Used up: the old free property is uncovered like any other.
    expect(entitlementsOf([], { ...freeSlot, status: "USED_UP" }, props, offers).uncovered.map((u) => u.id)).toEqual(["free", "p2", "s"]);
    // A plan covering homes leaves only the shop; the free property never counts against the plan's units.
    const e = entitlementsOf([plan("STARTER")], freeSlot, props, offers);
    expect(e.uncovered.map((u) => u.id)).toEqual(["s"]);
    expect(e.plans[0]!.unitsUsed).toBe(3);
  });
});
