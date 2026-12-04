import { describe, expect, it } from "vitest";
import { DEFAULT_PLANS } from "../src/lib/billing/catalog";
import { checkFeature, checkUnitSlot, entitlementsOf, unitsOf, usageOf, type SubscriptionState } from "../src/lib/billing/entitlements";
import { EMPTY_SLOT, type SlotState } from "../src/lib/billing/freeSlot";

const plan = (code: string, status: SubscriptionState["status"] = "ACTIVE"): SubscriptionState => {
  const p = DEFAULT_PLANS.find((x) => x.code === code)!;
  return { family: p.family, planCode: code, status, unitLimit: p.unitLimit, features: p.features };
};
const units = (n: number, occ = 0) => Array.from({ length: n }, (_, i) => ({ occupied: i < occ }));
const freeSlot: SlotState = { ...EMPTY_SLOT, status: "IN_USE", propertyId: "free", kind: "UNIT" };

describe("billing units", () => {
  it("counts per property kind", () => {
    expect(unitsOf({ id: "h", structure: "SINGLE_UNIT", archived: false, units: units(1, 1), beds: [] })).toEqual({ units: 1, occupied: 1 });
    expect(unitsOf({ id: "a", structure: "MULTI_UNIT", archived: false, units: units(8, 3), beds: [] })).toEqual({ units: 8, occupied: 3 });
    expect(unitsOf({ id: "v", structure: "VILLA", archived: false, units: units(4, 4), beds: [] })).toEqual({ units: 4, occupied: 4 });
    expect(unitsOf({ id: "pg", structure: "ROOMS_BEDS", archived: false, units: [], beds: units(30, 12) })).toEqual({ units: 30, occupied: 12 });
    expect(unitsOf({ id: "x", structure: "MULTI_UNIT", archived: true, units: units(8), beds: [] })).toEqual({ units: 0, occupied: 0 });
  });
  it("the free property doesn't count against a plan", () => {
    const u = usageOf([{ id: "free", structure: "SINGLE_UNIT", archived: false, units: units(1, 1), beds: [] }, { id: "a", structure: "MULTI_UNIT", archived: false, units: units(5, 2), beds: [] }], "free");
    expect(u.RESIDENTIAL).toEqual({ units: 5, occupied: 2 });
  });
});

describe("entitlements", () => {
  const usage = (res = 0, resOcc = 0, pg = 0, pgOcc = 0) => ({ RESIDENTIAL: { units: res, occupied: resOcc }, PG: { units: pg, occupied: pgOcc } });

  it("free: listing + lease tracking on the free property only", () => {
    const e = entitlementsOf([], freeSlot, usage());
    expect(e.features.listing).toBe(true);
    expect(e.features.receipts_pdf).toBe(false);
    expect(checkFeature(e, "lease_rent_tracking", "RESIDENTIAL", { freeCovered: true })).toBeNull();
    expect(checkFeature(e, "lease_rent_tracking", "RESIDENTIAL", { freeCovered: false })?.reason).toBe("FREE_USED_UP");
    expect(checkFeature(e, "receipts_pdf", "RESIDENTIAL", { freeCovered: true })).toMatchObject({ reason: "FEATURE", suggestedPlan: "STARTER" });
  });
  it("STARTER: 10 units, no PRO features", () => {
    const e = entitlementsOf([plan("STARTER")], null, usage(9));
    expect(checkUnitSlot(e, "RESIDENTIAL", 1, { freeClaimable: false })).toBeNull();
    expect(checkUnitSlot(e, "RESIDENTIAL", 2, { freeClaimable: false })).toMatchObject({ reason: "UNIT_LIMIT", suggestedPlan: "PRO" });
    expect(checkFeature(e, "receipts_pdf", "RESIDENTIAL")).toBeNull();
    expect(checkFeature(e, "inspections", "RESIDENTIAL")).toMatchObject({ reason: "FEATURE", suggestedPlan: "PRO" });
    expect(e.allowances.tenant_reports_included).toBe(3);
  });
  it("PRO: no unit limit and every feature", () => {
    const e = entitlementsOf([plan("PRO")], null, usage(400, 10));
    expect(checkUnitSlot(e, "RESIDENTIAL", 250, { freeClaimable: false })).toBeNull();
    expect(checkFeature(e, "inspections", "RESIDENTIAL")).toBeNull();
  });
  it("PG Starter: bed limit, PG Pro for more", () => {
    const e = entitlementsOf([plan("PG_STARTER")], null, usage(0, 0, 28));
    expect(checkUnitSlot(e, "PG", 2, { freeClaimable: false })).toBeNull();
    expect(checkUnitSlot(e, "PG", 3, { freeClaimable: false })).toMatchObject({ reason: "UNIT_LIMIT", suggestedPlan: "PG_PRO" });
    expect(checkFeature(e, "society", "PG")).toMatchObject({ suggestedPlan: "PG_PRO" });
  });
  it("grace works; expired blocks with EXPIRED", () => {
    expect(checkFeature(entitlementsOf([plan("PRO", "GRACE")], null, usage()), "society", "RESIDENTIAL")).toBeNull();
    const e = entitlementsOf([plan("PRO", "EXPIRED")], null, usage(3));
    expect(checkFeature(e, "society", "RESIDENTIAL")).toMatchObject({ reason: "EXPIRED", suggestedPlan: "PRO" });
    expect(checkUnitSlot(e, "RESIDENTIAL", 1, { freeClaimable: false })?.reason).toBe("EXPIRED");
  });
  it("families are separate: a residential plan doesn't cover a PG", () => {
    const e = entitlementsOf([plan("PRO")], null, usage(5, 0, 0));
    expect(checkUnitSlot(e, "PG", 20, { freeClaimable: false })).toMatchObject({ reason: "FREE_USED_UP", suggestedPlan: "PG_STARTER" });
    expect(checkFeature(e, "society", "PG")).toMatchObject({ suggestedPlan: "PG_PRO" });
  });
  it("first property is free (1 unit, or up to 10 PG beds)", () => {
    const e = entitlementsOf([], null, usage());
    expect(checkUnitSlot(e, "RESIDENTIAL", 1, { freeClaimable: true, freeKind: "UNIT" })).toBeNull();
    expect(checkUnitSlot(e, "RESIDENTIAL", 4, { freeClaimable: true, freeKind: "UNIT" })?.reason).toBe("UNIT_LIMIT");
    expect(checkUnitSlot(e, "PG", 10, { freeClaimable: true, freeKind: "PG_BEDS", freeBedsLimit: 10 })).toBeNull();
    expect(checkUnitSlot(e, "PG", 11, { freeClaimable: true, freeKind: "PG_BEDS", freeBedsLimit: 10 })?.reason).toBe("UNIT_LIMIT");
    expect(checkUnitSlot(e, "RESIDENTIAL", 1, { freeClaimable: false })?.reason).toBe("FREE_USED_UP");
  });
});
