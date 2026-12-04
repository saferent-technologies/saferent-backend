import { describe, expect, it } from "vitest";
import { DEFAULT_PLANS } from "../src/lib/billing/catalog";
import { entitlementsOf, type SubscriptionState, type Usage } from "../src/lib/billing/entitlements";
import { EMPTY_SLOT, type SlotState } from "../src/lib/billing/freeSlot";
import { featureBlock, tenancyBlock, type PropertyBillingCtx } from "../src/lib/billing/policy";

const plan = (code: string, status: SubscriptionState["status"] = "ACTIVE"): SubscriptionState => {
  const p = DEFAULT_PLANS.find((x) => x.code === code)!;
  return { family: p.family, planCode: code, status, unitLimit: p.unitLimit, features: p.features };
};
const usage = (occupied = 0): Usage => ({ RESIDENTIAL: { units: 2, occupied }, PG: { units: 0, occupied: 0 } });

function ctx(opts: { subs?: SubscriptionState[]; slot?: SlotState | null; isFree?: boolean; occupied?: number }) {
  const slot = opts.slot ?? null;
  const state = { slot, entitlements: entitlementsOf(opts.subs ?? [], slot, usage(opts.occupied)) };
  return { state, family: "RESIDENTIAL", isFree: !!opts.isFree } as PropertyBillingCtx;
}
const free = (over: Partial<SlotState> = {}): SlotState => ({ ...EMPTY_SLOT, status: "IN_USE", propertyId: "p1", kind: "UNIT", ...over });

describe("billing enforcement", () => {
  it("free property: first tenancy allowed, second needs a plan", () => {
    expect(tenancyBlock(ctx({ slot: free(), isFree: true }))).toBeNull();
    expect(tenancyBlock(ctx({ slot: free({ firstLeaseId: "l1" }), isFree: true }))?.reason).toBe("FREE_USED_UP");
  });
  it("any plan with leases allows new tenants; no plan doesn't", () => {
    expect(tenancyBlock(ctx({ subs: [plan("STARTER")], occupied: 9 }))).toBeNull();
    expect(tenancyBlock(ctx({ subs: [plan("PRO")], occupied: 200 }))).toBeNull();
    expect(tenancyBlock(ctx({ subs: [plan("PRO", "EXPIRED")] }))?.reason).toBe("EXPIRED");
    expect(tenancyBlock(ctx({}))?.reason).toBe("FEATURE");
  });
  it("features follow the plan; expired plans ask to renew", () => {
    expect(featureBlock(ctx({ subs: [plan("STARTER")] }), "inspections")?.suggestedPlan).toBe("PRO");
    expect(featureBlock(ctx({ subs: [plan("PRO")] }), "inspections")).toBeNull();
    expect(featureBlock(ctx({ subs: [plan("PRO", "EXPIRED")] }), "inspections")?.reason).toBe("EXPIRED");
    expect(featureBlock(ctx({ subs: [plan("PRO", "GRACE")] }), "qr_codes")).toBeNull();
  });
  it("free listing ends after its days unless a plan covers it", () => {
    const ended = free({ startedAt: new Date("2026-01-01"), listingEndsAt: new Date("2026-04-01") });
    expect(featureBlock(ctx({ slot: ended, isFree: true }), "listing")?.reason).toBe("FREE_USED_UP");
    expect(featureBlock(ctx({ slot: free({ startedAt: new Date(), listingEndsAt: new Date(Date.now() + 86_400_000) }), isFree: true }), "listing")).toBeNull();
    expect(featureBlock(ctx({ slot: ended, isFree: true, subs: [plan("STARTER")] }), "listing")).toBeNull();
  });
});
