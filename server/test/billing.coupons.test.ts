import { describe, expect, it } from "vitest";
import { blockedUntil, checkCoupon, couponDiscount, generateCode, matchesSegment, needsApproval, type CouponRules } from "../src/lib/billing/coupons";

const now = new Date("2026-12-05T06:00:00Z");
const base: CouponRules = { type: "PERCENT", percentOff: 20, audience: "PUBLIC", status: "ACTIVE", validFrom: new Date("2026-12-01"), validTo: new Date("2026-12-31"), maxRedemptionsPerUser: 1 };
const ctx = { now, isAssigned: false, segmentMatch: false, userRedemptions: 0, isFirstPurchase: true };
const buy = { purpose: "NEW" as const, planCode: "STARTER", periodMonths: 12, subtotalPaise: 99_900 };

describe("coupon checks", () => {
  it("active public coupon works on a new plan", () => {
    expect(checkCoupon(base, ctx, buy)).toEqual({ ok: true });
  });
  it("status and dates", () => {
    expect(checkCoupon({ ...base, status: "PAUSED" }, ctx, buy)).toEqual({ ok: false, error: "COUPON_INVALID" });
    expect(checkCoupon({ ...base, validTo: new Date("2026-12-04") }, ctx, buy)).toEqual({ ok: false, error: "COUPON_EXPIRED" });
    expect(checkCoupon({ ...base, validFrom: new Date("2026-12-10") }, ctx, buy)).toEqual({ ok: false, error: "COUPON_INVALID" });
  });
  it("audience", () => {
    expect(checkCoupon({ ...base, audience: "ASSIGNED" }, ctx, buy)).toEqual({ ok: false, error: "COUPON_NOT_FOR_YOU" });
    expect(checkCoupon({ ...base, audience: "ASSIGNED" }, { ...ctx, isAssigned: true }, buy)).toEqual({ ok: true });
    expect(checkCoupon({ ...base, audience: "SEGMENT" }, ctx, buy)).toEqual({ ok: false, error: "COUPON_NOT_FOR_YOU" });
    expect(checkCoupon({ ...base, firstPurchaseOnly: true }, { ...ctx, isFirstPurchase: false }, buy)).toEqual({ ok: false, error: "COUPON_NOT_FOR_YOU" });
  });
  it("limits", () => {
    expect(checkCoupon({ ...base, maxRedemptionsTotal: 10, redemptionsCount: 10 }, ctx, buy)).toEqual({ ok: false, error: "COUPON_LIMIT_REACHED" });
    expect(checkCoupon(base, { ...ctx, userRedemptions: 1 }, buy)).toEqual({ ok: false, error: "COUPON_LIMIT_REACHED" });
  });
  it("plan, period, add-on, renewals, minimum", () => {
    expect(checkCoupon({ ...base, planCodes: ["PRO"] }, ctx, buy)).toEqual({ ok: false, error: "COUPON_NOT_APPLICABLE" });
    expect(checkCoupon({ ...base, periodMonths: [24] }, ctx, buy)).toEqual({ ok: false, error: "COUPON_NOT_APPLICABLE" });
    expect(checkCoupon(base, ctx, { ...buy, purpose: "RENEW" })).toEqual({ ok: false, error: "COUPON_NOT_APPLICABLE" });
    expect(checkCoupon({ ...base, appliesTo: "N_RENEWALS", renewalsCount: 2 }, ctx, { ...buy, purpose: "RENEW", renewalNumber: 2 })).toEqual({ ok: true });
    expect(checkCoupon({ ...base, appliesTo: "N_RENEWALS", renewalsCount: 2 }, ctx, { ...buy, purpose: "RENEW", renewalNumber: 3 })).toEqual({ ok: false, error: "COUPON_NOT_APPLICABLE" });
    expect(checkCoupon({ ...base, addonCodes: ["TENANT_REPORT"] }, ctx, { purpose: "ADDON", addonCode: "TENANT_REPORT", subtotalPaise: 9_900 })).toEqual({ ok: true });
    expect(checkCoupon(base, ctx, { purpose: "ADDON", addonCode: "TENANT_REPORT", subtotalPaise: 9_900 })).toEqual({ ok: false, error: "COUPON_NOT_APPLICABLE" });
    expect(checkCoupon({ ...base, minAmountPaise: 150_000 }, ctx, buy)).toEqual({ ok: false, error: "COUPON_MIN_AMOUNT" });
  });
  it("no-payment coupons only through redeem", () => {
    const free: CouponRules = { ...base, type: "FREE_PLAN" };
    expect(checkCoupon(free, ctx, buy)).toEqual({ ok: false, error: "COUPON_NOT_APPLICABLE" });
    expect(checkCoupon(free, ctx, { purpose: "REDEEM", subtotalPaise: 0 })).toEqual({ ok: true });
    expect(checkCoupon({ ...base, type: "EXTRA_DAYS", extraDays: 30 }, ctx, { purpose: "REDEEM", subtotalPaise: 0 })).toEqual({ ok: true });
    expect(checkCoupon(base, ctx, { purpose: "REDEEM", subtotalPaise: 0 })).toEqual({ ok: false, error: "COUPON_NOT_APPLICABLE" });
  });
});

describe("coupon amounts and rules", () => {
  it("percent with cap, flat up to the subtotal, extra days no discount", () => {
    expect(couponDiscount({ type: "PERCENT", percentOff: 20 }, 99_900)).toBe(19_980);
    expect(couponDiscount({ type: "PERCENT", percentOff: 50, maxDiscountPaise: 10_000 }, 99_900)).toBe(10_000);
    expect(couponDiscount({ type: "FLAT", flatOffPaise: 150_000 }, 99_900)).toBe(99_900);
    expect(couponDiscount({ type: "EXTRA_DAYS" }, 99_900)).toBe(0);
  });
  it("large coupons need approval", () => {
    expect(needsApproval({ type: "PERCENT", percentOff: 51 }, 500_000)).toBe(true);
    expect(needsApproval({ type: "PERCENT", percentOff: 30 }, 500_000)).toBe(false);
    expect(needsApproval({ type: "FREE_PLAN" }, 500_000)).toBe(true);
    expect(needsApproval({ type: "FLAT", flatOffPaise: 600_000 }, 500_000)).toBe(true);
  });
  it("segments", () => {
    const facts = { roles: ["LANDLORD"], propertyKinds: ["PG" as const], cities: ["Hyderabad"], joinedDaysAgo: 5, expiredDaysAgo: null, hasPaid: false };
    expect(matchesSegment({ roles: ["LANDLORD"], propertyKinds: ["PG"], cities: ["hyderabad"], joinedWithinDays: 30, neverPaid: true }, facts)).toBe(true);
    expect(matchesSegment({ cities: ["Pune"] }, facts)).toBe(false);
    expect(matchesSegment({ expiredMoreThanDays: 30 }, facts)).toBe(false);
    expect(matchesSegment({ expiredMoreThanDays: 30 }, { ...facts, expiredDaysAgo: 45 })).toBe(true);
  });
  it("wrong code attempts: 5 in 10 minutes block for 30 minutes", () => {
    const t = (m: number) => new Date(now.getTime() - m * 60_000);
    expect(blockedUntil([t(9), t(7), t(5), t(3), t(1)], now)?.toISOString()).toBe(new Date(t(1).getTime() + 30 * 60_000).toISOString());
    expect(blockedUntil([t(30), t(20), t(5), t(3), t(1)], now)).toBeNull();
    expect(blockedUntil([t(45), t(44), t(43), t(42), t(41)], now)).toBeNull();
  });
  it("random codes avoid look-alike characters", () => {
    const c = generateCode(10, "SR");
    expect(c).toMatch(/^SR[A-HJ-KM-NP-Z2-9]{10}$/);
  });
});
