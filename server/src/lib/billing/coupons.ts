import { randomInt } from "node:crypto";

/*
 * Coupon rules (pure). One coupon per payment, never stackable.
 * Checkout coupons: PERCENT, FLAT, EXTRA_DAYS. No-payment coupons (redeem endpoint): FREE_PLAN,
 * FREE_ADDON, and EXTRA_DAYS on a live plan.
 */

export const COUPON_TYPES = ["PERCENT", "FLAT", "EXTRA_DAYS", "FREE_PLAN", "FREE_ADDON"] as const;
export const COUPON_AUDIENCES = ["ASSIGNED", "SEGMENT", "PUBLIC", "REFERRAL"] as const;
export const COUPON_STATUSES = ["DRAFT", "PENDING_APPROVAL", "ACTIVE", "PAUSED", "EXPIRED", "ARCHIVED"] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

export type CouponError = "COUPON_INVALID" | "COUPON_EXPIRED" | "COUPON_NOT_FOR_YOU" | "COUPON_LIMIT_REACHED" | "COUPON_NOT_APPLICABLE" | "COUPON_MIN_AMOUNT" | "COUPON_TOO_MANY_TRIES" | "COUPON_NOT_FOR_STORE";

export const COUPON_MESSAGES: Record<CouponError, string> = {
  COUPON_INVALID: "This coupon code isn't valid. Check the code and try again.",
  COUPON_NOT_FOR_STORE: "Coupons can't be used for App Store purchases.",
  COUPON_EXPIRED: "This coupon has expired.",
  COUPON_NOT_FOR_YOU: "This coupon isn't available for your account.",
  COUPON_LIMIT_REACHED: "This coupon has already been used the maximum number of times.",
  COUPON_NOT_APPLICABLE: "This coupon can't be used for this plan or purchase.",
  COUPON_MIN_AMOUNT: "Add a little more to use this coupon. The order is below its minimum amount.",
  COUPON_TOO_MANY_TRIES: "Too many wrong codes. Try again in 30 minutes.",
};

export interface CouponRules {
  type: CouponType;
  audience: (typeof COUPON_AUDIENCES)[number];
  status: (typeof COUPON_STATUSES)[number];
  validFrom: Date;
  validTo: Date;
  percentOff?: number | null;
  maxDiscountPaise?: number | null;
  flatOffPaise?: number | null;
  extraDays?: number | null;
  planCodes?: string[] | null;
  periodMonths?: number[] | null;
  addonCodes?: string[] | null;
  minAmountPaise?: number;
  appliesTo?: "FIRST_PERIOD" | "N_RENEWALS";
  renewalsCount?: number | null;
  maxRedemptionsTotal?: number | null;
  maxRedemptionsPerUser?: number;
  firstPurchaseOnly?: boolean;
  redemptionsCount?: number;
}

export interface Purchase {
  /** NEW | RENEW | UPGRADE (plans) or ADDON, or REDEEM (no payment) */
  purpose: "NEW" | "RENEW" | "UPGRADE" | "ADDON" | "REDEEM";
  planCode?: string | null;
  periodMonths?: number | null;
  addonCode?: string | null;
  /** Amount the coupon applies to (after the period discount, before GST). */
  subtotalPaise: number;
  /** For RENEW: how many renewals this subscription has had before this one (1 = first renewal). */
  renewalNumber?: number;
}

export interface CouponContext {
  now: Date;
  isAssigned: boolean;
  segmentMatch: boolean;
  userRedemptions: number;
  isFirstPurchase: boolean;
}

export type CouponCheck = { ok: true } | { ok: false; error: CouponError };

const NO_PAYMENT: CouponType[] = ["FREE_PLAN", "FREE_ADDON"];

export function checkCoupon(c: CouponRules, ctx: CouponContext, p: Purchase): CouponCheck {
  const no = (error: CouponError): CouponCheck => ({ ok: false, error });
  if (c.status === "EXPIRED" || ctx.now > c.validTo) return no("COUPON_EXPIRED");
  if (c.status !== "ACTIVE" || ctx.now < c.validFrom) return no("COUPON_INVALID");
  if (c.audience === "ASSIGNED" && !ctx.isAssigned) return no("COUPON_NOT_FOR_YOU");
  if (c.audience === "SEGMENT" && !ctx.segmentMatch) return no("COUPON_NOT_FOR_YOU");
  if (c.firstPurchaseOnly && !ctx.isFirstPurchase) return no("COUPON_NOT_FOR_YOU");
  if (c.maxRedemptionsTotal != null && (c.redemptionsCount ?? 0) >= c.maxRedemptionsTotal) return no("COUPON_LIMIT_REACHED");
  if (ctx.userRedemptions >= (c.maxRedemptionsPerUser ?? 1)) return no("COUPON_LIMIT_REACHED");

  // Where the coupon can be used.
  if (p.purpose === "REDEEM" ? !(NO_PAYMENT.includes(c.type) || c.type === "EXTRA_DAYS") : NO_PAYMENT.includes(c.type)) return no("COUPON_NOT_APPLICABLE");
  if (p.purpose === "ADDON") {
    if (!p.addonCode || !c.addonCodes?.length || !c.addonCodes.includes(p.addonCode)) return no("COUPON_NOT_APPLICABLE");
  } else if (p.purpose !== "REDEEM") {
    if (c.planCodes?.length && (!p.planCode || !c.planCodes.includes(p.planCode))) return no("COUPON_NOT_APPLICABLE");
    if (c.periodMonths?.length && (!p.periodMonths || !c.periodMonths.includes(p.periodMonths))) return no("COUPON_NOT_APPLICABLE");
    if (!c.planCodes?.length && c.addonCodes?.length) return no("COUPON_NOT_APPLICABLE");
    const appliesTo = c.appliesTo ?? "FIRST_PERIOD";
    if (appliesTo === "FIRST_PERIOD" && p.purpose !== "NEW" && p.purpose !== "UPGRADE") return no("COUPON_NOT_APPLICABLE");
    if (appliesTo === "N_RENEWALS" && p.purpose === "RENEW" && (p.renewalNumber ?? 1) > (c.renewalsCount ?? 0)) return no("COUPON_NOT_APPLICABLE");
  }
  if (p.purpose !== "REDEEM" && p.subtotalPaise < (c.minAmountPaise ?? 0)) return no("COUPON_MIN_AMOUNT");
  return { ok: true };
}

/** Discount on the subtotal (PERCENT with an optional cap, FLAT up to the subtotal). */
export function couponDiscount(c: Pick<CouponRules, "type" | "percentOff" | "maxDiscountPaise" | "flatOffPaise">, subtotalPaise: number): number {
  if (c.type === "PERCENT") {
    const d = Math.round((subtotalPaise * (c.percentOff ?? 0)) / 100);
    return Math.min(subtotalPaise, c.maxDiscountPaise != null ? Math.min(d, c.maxDiscountPaise) : d);
  }
  if (c.type === "FLAT") return Math.min(subtotalPaise, c.flatOffPaise ?? 0);
  return 0;
}

/** Large coupons need a second person (SUPER_ADMIN or FINANCE) to approve them. */
export function needsApproval(c: Pick<CouponRules, "type" | "percentOff" | "maxDiscountPaise" | "flatOffPaise">, approvalLimitPaise: number): boolean {
  if (c.type === "FREE_PLAN") return true;
  if (c.type === "PERCENT") return (c.percentOff ?? 0) > 50 || (c.maxDiscountPaise ?? 0) > approvalLimitPaise;
  if (c.type === "FLAT") return (c.flatOffPaise ?? 0) > approvalLimitPaise;
  return false;
}

export interface SegmentRules {
  roles?: string[];
  propertyKinds?: string[];
  cities?: string[];
  joinedWithinDays?: number;
  expiredMoreThanDays?: number;
  neverPaid?: boolean;
}
export interface SegmentFacts {
  roles: string[];
  propertyKinds: string[];
  cities: string[];
  joinedDaysAgo: number;
  /** Days since the last plan expired (null = no expired plan). */
  expiredDaysAgo: number | null;
  hasPaid: boolean;
}

/** Every rule that is set must match. */
export function matchesSegment(r: SegmentRules, f: SegmentFacts): boolean {
  const lower = (xs: string[]) => xs.map((x) => x.trim().toLowerCase());
  if (r.roles?.length && !r.roles.some((x) => f.roles.includes(x))) return false;
  if (r.propertyKinds?.length && !r.propertyKinds.some((x) => f.propertyKinds.includes(x))) return false;
  if (r.cities?.length && !lower(r.cities).some((x) => lower(f.cities).includes(x))) return false;
  if (r.joinedWithinDays != null && f.joinedDaysAgo > r.joinedWithinDays) return false;
  if (r.expiredMoreThanDays != null && (f.expiredDaysAgo == null || f.expiredDaysAgo <= r.expiredMoreThanDays)) return false;
  if (r.neverPaid && f.hasPaid) return false;
  return true;
}

export const normalizeCode = (code: string) => code.trim().toUpperCase();
export const CODE_PATTERN = /^[A-Z0-9]{4,20}$/;

/** Random code without look-alike characters (no 0/O, 1/I/L). */
export function generateCode(length = 8, prefix = ""): string {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let s = prefix;
  while (s.length < prefix.length + length) s += chars[randomInt(chars.length)];
  return s;
}

/** 5 wrong codes within 10 minutes → blocked for 30 minutes from the 5th. */
export function blockedUntil(wrongAttempts: Date[], now: Date): Date | null {
  const t = wrongAttempts.map((d) => d.getTime()).sort((a, b) => a - b);
  for (let i = t.length - 1; i >= 4; i--) {
    if (t[i]! - t[i - 4]! <= 10 * 60_000) {
      const until = t[i]! + 30 * 60_000;
      return until > now.getTime() ? new Date(until) : null;
    }
  }
  return null;
}
