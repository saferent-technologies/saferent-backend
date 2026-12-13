import { describe, expect, it } from "vitest";
import { effectiveStatus, pickBalance, splitBalances, type BalanceRow } from "../src/lib/billing/allowances";
import { DEFAULT_PLANS } from "../src/lib/billing/catalog";
import { checkFeature, entitlementsOf, type PlanOffer, type SubscriptionState } from "../src/lib/billing/entitlements";

const now = new Date("2026-12-08T10:00:00Z");
const past = new Date("2026-12-01T00:00:00Z");
const later = new Date("2026-12-20T00:00:00Z");

describe("a plan that has ended gives nothing", () => {
  it("status from the dates (before the job runs)", () => {
    expect(effectiveStatus({ status: "ACTIVE", endsAt: later, graceEndsAt: later }, now)).toBe("ACTIVE");
    expect(effectiveStatus({ status: "ACTIVE", endsAt: past, graceEndsAt: later }, now)).toBe("GRACE");
    expect(effectiveStatus({ status: "ACTIVE", endsAt: past, graceEndsAt: past }, now)).toBe("EXPIRED");
    expect(effectiveStatus({ status: "ACTIVE", endsAt: past, graceEndsAt: later, cancelAtPeriodEnd: true }, now)).toBe("EXPIRED");
    expect(effectiveStatus({ status: "GRACE", endsAt: past, graceEndsAt: past }, now)).toBe("EXPIRED");
    expect(effectiveStatus({ status: "CANCELLED", endsAt: now, graceEndsAt: now }, now)).toBe("CANCELLED");
  });

  it("ended plan → features all false, 402 reason EXPIRED", () => {
    const p = DEFAULT_PLANS.find((x) => x.code === "PRO")!;
    const sub = (o: Partial<SubscriptionState>): SubscriptionState => ({ family: p.family, planCode: "PRO", status: "ACTIVE", unitLimit: p.unitLimit, propertyTypes: p.propertyTypes, features: p.features, endsAt: later, graceEndsAt: later, ...o });
    const offers: PlanOffer[] = DEFAULT_PLANS.map((x) => ({ code: x.code, family: x.family, sortOrder: x.sortOrder, propertyTypes: x.propertyTypes, features: x.features, unitLimit: x.unitLimit }));
    const live = entitlementsOf([sub({})], null, [], offers);
    expect(live.features.inspections).toBe(true);
    expect(live.allowances.tenant_reports_included > 0).toBe(true);
    for (const ended of [sub({ endsAt: past, graceEndsAt: past }), sub({ status: "CANCELLED", endsAt: past, graceEndsAt: past }), sub({ status: "EXPIRED", endsAt: past, graceEndsAt: past })]) {
      const e = entitlementsOf([ended], null, [], offers);
      expect(Object.values(e.features).every((v) => v === false)).toBe(true);
      expect(Object.values(e.allowances).every((v) => v === 0)).toBe(true);
      expect(e.plans[0]!.live).toBe(false);
      expect(checkFeature(e, "inspections", { typeKey: "APARTMENT", group: "RESIDENTIAL" })).toMatchObject({ reason: "EXPIRED", suggestedPlan: "PRO" });
    }
  });
});

const bal = (o: Partial<BalanceRow>): BalanceRow => ({ id: "b", addonCode: "TENANT_REPORT", quantity: 1, source: "PLAN", sourceRef: "s1", expiresAt: later, ...o });

describe("balances by source", () => {
  const rows = [bal({ id: "plan", quantity: 3 }), bal({ id: "bought", source: "PURCHASE", sourceRef: "o1", expiresAt: null, quantity: 2 })];
  it("live plan: PLAN and ADDON both counted", () => {
    expect(splitBalances(rows, new Set(["s1"]), now)).toEqual([
      { addonCode: "TENANT_REPORT", quantity: 2, source: "ADDON" },
      { addonCode: "TENANT_REPORT", quantity: 3, source: "PLAN" },
    ]);
  });
  it("ended plan: PLAN 0 at once, ADDON kept", () => {
    expect(splitBalances(rows, new Set(), now)).toEqual([
      { addonCode: "TENANT_REPORT", quantity: 2, source: "ADDON" },
      { addonCode: "TENANT_REPORT", quantity: 0, source: "PLAN" },
    ]);
  });
  it("a tenant report uses the plan allowance first, then add-ons, else nothing (402)", () => {
    expect(pickBalance(rows, "TENANT_REPORT", new Set(["s1"]), now)?.id).toBe("plan");
    expect(pickBalance(rows, "TENANT_REPORT", new Set(), now)?.id).toBe("bought");
    expect(pickBalance([rows[0]!], "TENANT_REPORT", new Set(), now)).toBeNull();
    expect(pickBalance([bal({ quantity: 0 })], "TENANT_REPORT", new Set(["s1"]), now)).toBeNull();
    expect(pickBalance([bal({ expiresAt: past })], "TENANT_REPORT", new Set(["s1"]), now)).toBeNull();
  });
  it("free boosts of an ended plan are 0 too", () => {
    const boosts = [bal({ addonCode: "LISTING_BOOST_7", quantity: 3 })];
    expect(splitBalances(boosts, new Set(), now)).toEqual([{ addonCode: "LISTING_BOOST_7", quantity: 0, source: "PLAN" }]);
  });
});
