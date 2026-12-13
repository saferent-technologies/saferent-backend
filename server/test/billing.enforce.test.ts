import { describe, expect, it } from "vitest";
import { DEFAULT_PLANS } from "../src/lib/billing/catalog";
import { entitlementsOf, type PlanOffer, type SubscriptionState, type Target } from "../src/lib/billing/entitlements";
import { EMPTY_SLOT, type SlotState } from "../src/lib/billing/freeSlot";
import { featureBlock, tenancyBlock, type PropertyBillingCtx } from "../src/lib/billing/policy";

const plan = (code: string, status: SubscriptionState["status"] = "ACTIVE"): SubscriptionState => {
  const p = DEFAULT_PLANS.find((x) => x.code === code)!;
  return { family: p.family, planCode: code, status, unitLimit: p.unitLimit, propertyTypes: p.propertyTypes, features: p.features };
};
const offers: PlanOffer[] = DEFAULT_PLANS.map((p) => ({ code: p.code, family: p.family, sortOrder: p.sortOrder, propertyTypes: p.propertyTypes, features: p.features, unitLimit: p.unitLimit }));
const APT: Target = { typeKey: "APARTMENT", group: "RESIDENTIAL" };

function ctx(opts: { subs?: SubscriptionState[]; slot?: SlotState | null; isFree?: boolean; target?: Target }): PropertyBillingCtx {
  const slot = opts.slot ?? null;
  return { state: { slot, entitlements: entitlementsOf(opts.subs ?? [], slot, [], offers) }, target: opts.target ?? APT, isFree: !!opts.isFree };
}
const free = (over: Partial<SlotState> = {}): SlotState => ({ ...EMPTY_SLOT, status: "IN_USE", propertyId: "p1", kind: "UNIT", ...over });

describe("billing enforcement", () => {
  it("free property: first tenancy allowed, second needs a plan", () => {
    expect(tenancyBlock(ctx({ slot: free(), isFree: true }))).toBeNull();
    expect(tenancyBlock(ctx({ slot: free({ firstLeaseId: "l1" }), isFree: true }))?.reason).toBe("FREE_USED_UP");
  });
  it("a plan for the type allows new tenants; another type's plan doesn't", () => {
    expect(tenancyBlock(ctx({ subs: [plan("STARTER")] }))).toBeNull();
    expect(tenancyBlock(ctx({ subs: [plan("PG_PRO")] }))?.reason).toBe("TYPE_NOT_COVERED");
    expect(tenancyBlock(ctx({ subs: [plan("COMPLETE")], target: { typeKey: "WAREHOUSE", group: "COMMERCIAL" } }))).toBeNull();
    expect(tenancyBlock(ctx({ subs: [plan("PRO", "EXPIRED")] }))?.reason).toBe("EXPIRED");
  });
  it("features follow the plan", () => {
    expect(featureBlock(ctx({ subs: [plan("STARTER")] }), "inspections")?.suggestedPlan).toBe("PRO");
    expect(featureBlock(ctx({ subs: [plan("PRO")] }), "inspections")).toBeNull();
    expect(featureBlock(ctx({ subs: [plan("PRO", "GRACE")] }), "qr_codes")).toBeNull();
  });
  it("free listing ends after its days unless a plan covers it", () => {
    const ended = free({ startedAt: new Date("2026-01-01"), listingEndsAt: new Date("2026-04-01") });
    expect(featureBlock(ctx({ slot: ended, isFree: true }), "listing")?.reason).toBe("FREE_USED_UP");
    expect(featureBlock(ctx({ slot: ended, isFree: true, subs: [plan("STARTER")] }), "listing")).toBeNull();
  });
});
