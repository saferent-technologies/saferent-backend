import type { BillingCoupon, Prisma } from "@prisma/client";
import { blockedUntil, checkCoupon, COUPON_MESSAGES, matchesSegment, normalizeCode, type CouponError, type CouponRules, type Purchase, type SegmentRules } from "../../lib/billing/coupons";
import { groupOfType } from "../../lib/billing/catalog";
import { prisma } from "../../lib/prisma";
import { propertyTypeDef } from "../../properties/catalog";
import { num } from "./state";

/* Coupon lookup and checks against the database (assignments, segments, limits, wrong-code attempts). */

export class CouponFailure extends Error {
  constructor(public readonly code: CouponError) {
    super(COUPON_MESSAGES[code]);
  }
}

export function couponRules(c: BillingCoupon): CouponRules {
  return {
    type: c.type as CouponRules["type"],
    audience: c.audience as CouponRules["audience"],
    status: c.status as CouponRules["status"],
    validFrom: c.validFrom,
    validTo: c.validTo,
    percentOff: c.percentOff,
    maxDiscountPaise: c.maxDiscountPaise == null ? null : num(c.maxDiscountPaise),
    flatOffPaise: c.flatOffPaise == null ? null : num(c.flatOffPaise),
    extraDays: c.extraDays,
    planCodes: (c.planCodes as string[] | null) ?? null,
    periodMonths: (c.periodMonths as number[] | null) ?? null,
    addonCodes: (c.addonCodes as string[] | null) ?? null,
    minAmountPaise: num(c.minAmountPaise),
    appliesTo: c.appliesTo as CouponRules["appliesTo"],
    renewalsCount: c.renewalsCount,
    maxRedemptionsTotal: c.maxRedemptionsTotal,
    maxRedemptionsPerUser: c.maxRedemptionsPerUser,
    firstPurchaseOnly: c.firstPurchaseOnly,
    redemptionsCount: c.redemptionsCount,
  };
}

async function wrongAttempt(userId: string): Promise<void> {
  await prisma.billingCouponAttempt.create({ data: { userId } });
}

async function assertNotBlocked(userId: string, now: Date): Promise<void> {
  const recent = await prisma.billingCouponAttempt.findMany({ where: { userId, createdAt: { gte: new Date(now.getTime() - 40 * 60_000) } }, select: { createdAt: true } });
  if (blockedUntil(recent.map((r) => r.createdAt), now)) throw new CouponFailure("COUPON_TOO_MANY_TRIES");
}

/** Facts for SEGMENT coupons. */
export async function segmentFacts(userId: string, now: Date) {
  const [user, roles, props, subs, paid] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { role: true, createdAt: true, city: true } }),
    prisma.userRole.findMany({ where: { userId }, select: { role: true } }),
    prisma.property.findMany({ where: { ownerId: userId, revisionOfId: null }, select: { propertyTypeKey: true, city: true } }),
    prisma.billingSubscription.findMany({ where: { userId, status: "EXPIRED" }, select: { graceEndsAt: true } }),
    prisma.billingOrder.count({ where: { userId, status: "PAID", totalPaise: { gt: 0 } } }),
  ]);
  const lastExpired = subs.map((s) => s.graceEndsAt.getTime()).sort((a, b) => b - a)[0];
  return {
    roles: [user?.role ?? "", ...roles.map((r) => r.role)],
    // Property groups the landlord has (RESIDENTIAL, PG, COMMERCIAL, LAND).
    propertyKinds: [...new Set(props.map((p) => { const d = propertyTypeDef(p.propertyTypeKey); return groupOfType(d?.category, d?.structure); }))],
    cities: [...new Set([user?.city, ...props.map((p) => p.city)].filter((c): c is string => !!c))],
    joinedDaysAgo: user ? Math.floor((now.getTime() - user.createdAt.getTime()) / 86_400_000) : 0,
    expiredDaysAgo: lastExpired ? Math.floor((now.getTime() - lastExpired) / 86_400_000) : null,
    hasPaid: paid > 0,
  };
}

/**
 * Finds a coupon by code and checks it for this user and purchase. Wrong / unknown codes count as
 * attempts (5 in 10 minutes → 30 minute block). Throws CouponFailure.
 */
export async function resolveCoupon(userId: string, rawCode: string, purchase: Purchase, now = new Date()): Promise<BillingCoupon> {
  await assertNotBlocked(userId, now);
  const code = normalizeCode(rawCode);
  const coupon = code ? await prisma.billingCoupon.findUnique({ where: { code } }) : null;
  if (!coupon || coupon.status === "DRAFT" || coupon.status === "PENDING_APPROVAL" || coupon.status === "ARCHIVED") {
    await wrongAttempt(userId);
    throw new CouponFailure("COUPON_INVALID");
  }
  const [assigned, used, paidOrders] = await Promise.all([
    coupon.audience === "ASSIGNED" ? prisma.billingCouponAssignment.count({ where: { couponId: coupon.id, userId } }) : Promise.resolve(0),
    prisma.billingCouponRedemption.count({ where: { couponId: coupon.id, userId, status: { in: ["RESERVED", "REDEEMED"] } } }),
    prisma.billingOrder.count({ where: { userId, status: "PAID" } }),
  ]);
  const segmentMatch = coupon.audience === "SEGMENT" ? matchesSegment((coupon.segmentRules as SegmentRules | null) ?? {}, await segmentFacts(userId, now)) : false;
  const r = checkCoupon(couponRules(coupon), { now, isAssigned: assigned > 0, segmentMatch, userRedemptions: used, isFirstPurchase: paidOrders === 0 }, purchase);
  if (!r.ok) throw new CouponFailure(r.error);
  return coupon;
}

/** Reserve a redemption for an order (counts toward limits). Locks the coupon row; re-checks the total limit. */
export async function reserveRedemption(tx: Prisma.TransactionClient, couponId: string, userId: string, orderId: string, discountPaise: number): Promise<void> {
  await tx.$queryRaw`SELECT id FROM billing_coupons WHERE id = ${couponId} FOR UPDATE`;
  const c = await tx.billingCoupon.findUniqueOrThrow({ where: { id: couponId } });
  if (c.maxRedemptionsTotal != null && c.redemptionsCount >= c.maxRedemptionsTotal) throw new CouponFailure("COUPON_LIMIT_REACHED");
  const mine = await tx.billingCouponRedemption.count({ where: { couponId, userId, status: { in: ["RESERVED", "REDEEMED"] } } });
  if (mine >= c.maxRedemptionsPerUser) throw new CouponFailure("COUPON_LIMIT_REACHED");
  await tx.billingCouponRedemption.create({ data: { couponId, userId, orderId, status: "RESERVED", discountPaise: BigInt(discountPaise) } });
  await tx.billingCoupon.update({ where: { id: couponId }, data: { redemptionsCount: { increment: 1 } } });
}

/** Failed / expired order: give the reservation back. */
export async function releaseRedemption(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
  const r = await tx.billingCouponRedemption.findUnique({ where: { orderId } });
  if (!r || r.status !== "RESERVED") return;
  await tx.$queryRaw`SELECT id FROM billing_coupons WHERE id = ${r.couponId} FOR UPDATE`;
  const done = await tx.billingCouponRedemption.updateMany({ where: { id: r.id, status: "RESERVED" }, data: { status: "RELEASED" } });
  if (done.count) await tx.billingCoupon.update({ where: { id: r.couponId }, data: { redemptionsCount: { decrement: 1 } } });
}

export async function redeemReservation(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
  await tx.billingCouponRedemption.updateMany({ where: { orderId, status: "RESERVED" }, data: { status: "REDEEMED" } });
}
