import type { BillingAddon, BillingCoupon } from "@prisma/client";
import { z } from "zod";
import type { BillingSettings, Family } from "../../lib/billing/catalog";
import { couponDiscount } from "../../lib/billing/coupons";
import { extendEnd, istDate, nextPeriodStart, periodDays, periodEnd, remainingDays } from "../../lib/billing/dates";
import { isIntraState } from "../../lib/billing/invoices";
import { addonPrice, breakup, planPrice, priceForMonths, PricingError, upgradeAmount, type Breakup } from "../../lib/billing/pricing";
import { prisma } from "../../lib/prisma";
import { CouponFailure, resolveCoupon } from "./couponService";
import { billingSettings } from "./settings";
import { billingStateOf, num, planWithVersion, unitsCoveredBy, versionPricing, versionTypes, type SubscriptionRow, type VersionRow } from "./state";

/*
 * Quote = the full price breakup for a purchase, computed on the server. Checkout uses the same quote,
 * so what the user saw is what they pay.
 */

export const quoteSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("PLAN"), planCode: z.string().trim().min(2).max(30), periodMonths: z.coerce.number().int().min(1).max(60), couponCode: z.string().trim().max(40).optional() }).strict(),
  z.object({ kind: z.literal("ADDON"), addonCode: z.string().trim().min(2).max(40), quantity: z.coerce.number().int().min(1).max(100).default(1), couponCode: z.string().trim().max(40).optional(), targetIds: z.array(z.string().uuid()).max(100).optional() }).strict(),
]);
export type QuoteInput = z.infer<typeof quoteSchema>;

export class QuoteError extends Error {
  constructor(
    public readonly code: "PLAN_NOT_FOUND" | "PERIOD_NOT_OFFERED" | "QUANTITY_INVALID" | "DOWNGRADE_AT_RENEWAL" | "ADDON_NOT_FOUND" | "UNIT_LIMIT",
    message: string,
  ) {
    super(message);
  }
}

export interface Quote {
  purpose: "NEW" | "RENEW" | "UPGRADE" | "ADDON";
  family: Family | null;
  plan: { code: string; name: string; versionId: string; version: number } | null;
  periodMonths: number | null;
  addon: { code: string; name: string; quantity: number; freeUnits: number; targetIds: string[] } | null;
  breakup: Breakup & { savePercent: number };
  startsAt: string | null;
  endsAt: string | null;
  /** Upgrades: days charged out of the period. */
  prorated: { remainingDays: number; periodDays: number } | null;
  coupon: { id: string; code: string; title: string; discountPaise: number; extraDays: number } | null;
  couponError: { code: string; message: string } | null;
  gstPercent: number;
  intraState: boolean;
}


async function customerState(userId: string): Promise<string | null> {
  const [lp, u] = await Promise.all([prisma.landlordProfile.findUnique({ where: { userId }, select: { state: true } }), prisma.user.findUnique({ where: { id: userId }, select: { state: true } })]);
  return lp?.state ?? u?.state ?? null;
}

function couponFor(rawErr: unknown): { code: string; message: string } {
  if (rawErr instanceof CouponFailure) return { code: rawErr.code, message: rawErr.message };
  throw rawErr;
}

/**
 * Prices a purchase for a user. `strictCoupon`: checkout fails on a coupon problem; the quote screen
 * returns the price without the coupon and the coupon error instead.
 */
export async function quoteFor(userId: string, input: QuoteInput, opts: { strictCoupon?: boolean; now?: Date } = {}): Promise<Quote> {
  const now = opts.now ?? new Date();
  const settings = await billingSettings();
  const intraState = isIntraState(await customerState(userId), settings.company_state);
  const state = await billingStateOf(userId);
  const base = { gstPercent: settings.gst_percent, intraState, coupon: null, couponError: null } as const;

  const withCoupon = async (subtotal: number, purchase: Parameters<typeof resolveCoupon>[2], code?: string) => {
    if (!code?.trim()) return { coupon: null as BillingCoupon | null, discount: 0, extraDays: 0, error: null };
    try {
      const c = await resolveCoupon(userId, code, purchase, now);
      return { coupon: c, discount: couponDiscount({ type: c.type as never, percentOff: c.percentOff, maxDiscountPaise: c.maxDiscountPaise == null ? null : num(c.maxDiscountPaise), flatOffPaise: c.flatOffPaise == null ? null : num(c.flatOffPaise) }, subtotal), extraDays: c.type === "EXTRA_DAYS" ? (c.extraDays ?? 0) : 0, error: null };
    } catch (e) {
      if (opts.strictCoupon) throw e;
      return { coupon: null, discount: 0, extraDays: 0, error: couponFor(e) };
    }
  };

  try {
    if (input.kind === "ADDON") {
      const addon: BillingAddon | null = await prisma.billingAddon.findUnique({ where: { code: input.addonCode } });
      if (!addon || !addon.isActive) throw new QuoteError("ADDON_NOT_FOUND", "This add-on isn't available.");
      const freeUnits = addon.code === "OWNERSHIP_VERIFICATION" ? await firstVerificationFree(userId) : 0;
      const list = addonPrice(num(addon.pricePaise), input.quantity, freeUnits);
      const c = await withCoupon(list, { purpose: "ADDON", addonCode: addon.code, subtotalPaise: list }, input.couponCode);
      const b = breakup({ listPaise: list, couponDiscountPaise: c.discount, gstPercent: settings.gst_percent, intraState });
      return { ...base, purpose: "ADDON", family: null, plan: null, periodMonths: null, addon: { code: addon.code, name: addon.name, quantity: input.quantity, freeUnits: Math.min(freeUnits, input.quantity), targetIds: input.targetIds ?? [] }, breakup: { ...b, savePercent: 0 }, startsAt: null, endsAt: null, prorated: null, coupon: c.coupon ? { id: c.coupon.id, code: c.coupon.code, title: c.coupon.title, discountPaise: b.discountPaise, extraDays: 0 } : null, couponError: c.error };
    }

    // PLAN: new, renewal or upgrade.
    const pv = await planWithVersion(input.planCode, now);
    if (!pv || !pv.plan.isActive) throw new QuoteError("PLAN_NOT_FOUND", "This plan isn't available.");
    const family = pv.plan.family as Family;
    const sub = state.subs.find((s) => s.family === family);
    const live = !!sub && (sub.status === "ACTIVE" || sub.status === "GRACE");
    const pricing = versionPricing(pv.version);
    const word = family === "PG" ? "beds" : "units";
    const covered = unitsCoveredBy(state.properties, state.freePropertyId, { family, propertyTypes: versionTypes(pv.version) });
    if (pv.version.unitLimit != null && covered.units > pv.version.unitLimit) throw new QuoteError("UNIT_LIMIT", `This plan covers up to ${pv.version.unitLimit} ${word} and you have ${covered.units}. Choose a bigger plan.`);
    const price = planPrice(pricing, input.periodMonths);

    // A trial / complimentary / coupon plan is simply replaced by a paid one (no proration).
    const paidLive = live && sub!.source === "PAID";
    let purpose: Quote["purpose"] = "NEW";
    if (live && sub!.version.plan.code === pv.plan.code) purpose = "RENEW";
    else if (live && !paidLive) purpose = "NEW";
    else if (live && pv.plan.sortOrder > sub!.version.plan.sortOrder && now <= sub!.endsAt) purpose = "UPGRADE";
    else if (live && now <= sub!.endsAt) throw new QuoteError("DOWNGRADE_AT_RENEWAL", "A smaller plan starts at your next renewal. Schedule the change instead.");
    else if (sub && sub.version.plan.code === pv.plan.code) purpose = "RENEW";

    if (purpose === "UPGRADE") {
      const left = remainingDays(now, sub!.endsAt);
      const total = periodDays(sub!.startsAt, sub!.endsAt);
      // The new plan for the same span, priced on the current period length.
      const months = sub!.periodMonths > 0 ? sub!.periodMonths : input.periodMonths;
      const newFull = priceForMonths(pricing, months);
      const amount = upgradeAmount({ paidTaxablePaise: num(sub!.periodPaidPaise), newPlanSubtotalPaise: newFull, remainingDays: left, periodDays: total });
      const c = await withCoupon(amount, { purpose: "UPGRADE", planCode: pv.plan.code, periodMonths: months, subtotalPaise: amount }, input.couponCode);
      const b = breakup({ listPaise: amount, couponDiscountPaise: c.discount, gstPercent: settings.gst_percent, intraState });
      return { ...base, purpose, family, plan: planInfo(pv.version), periodMonths: months, addon: null, breakup: { ...b, savePercent: 0 }, startsAt: now.toISOString(), endsAt: sub!.endsAt.toISOString(), prorated: { remainingDays: left, periodDays: total }, coupon: c.coupon ? { id: c.coupon.id, code: c.coupon.code, title: c.coupon.title, discountPaise: b.discountPaise, extraDays: c.extraDays } : null, couponError: c.error };
    }

    const renewalNumber = purpose === "RENEW" ? (await prisma.billingSubscriptionEvent.count({ where: { subscriptionId: sub!.id, type: "renewed" } })) + 1 : undefined;
    const c = await withCoupon(price.subtotalPaise, { purpose, planCode: pv.plan.code, periodMonths: input.periodMonths, subtotalPaise: price.subtotalPaise, renewalNumber }, input.couponCode);
    const b = breakup({ listPaise: price.listPaise, couponDiscountPaise: c.discount, gstPercent: settings.gst_percent, intraState });
    const { startsAt, endsAt } = periodFor(sub, purpose, input.periodMonths, c.extraDays, now);
    return { ...base, purpose, family, plan: planInfo(pv.version), periodMonths: input.periodMonths, addon: null, breakup: { ...b, savePercent: price.savePercent }, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), prorated: null, coupon: c.coupon ? { id: c.coupon.id, code: c.coupon.code, title: c.coupon.title, discountPaise: b.discountPaise, extraDays: c.extraDays } : null, couponError: c.error };
  } catch (e) {
    if (e instanceof PricingError) throw new QuoteError(e.code === "PERIOD_NOT_OFFERED" ? "PERIOD_NOT_OFFERED" : "QUANTITY_INVALID", e.message);
    throw e;
  }
}

const planInfo = (v: VersionRow) => ({ code: v.plan.code, name: v.plan.name, versionId: v.id, version: v.version });

/** New period dates: early renewal starts right after the current end; otherwise now. */
export function periodFor(sub: SubscriptionRow | undefined, purpose: Quote["purpose"], months: number, extraDays: number, now: Date) {
  const startsAt = purpose === "RENEW" && sub && sub.status === "ACTIVE" && sub.endsAt > now ? nextPeriodStart(sub.endsAt) : now;
  const end = periodEnd(startsAt, months);
  return { startsAt, endsAt: extraDays ? extendEnd(end, extraDays) : end };
}

/** The first ownership verification is free (per person's account): 1 free unit if none bought or used yet. */
async function firstVerificationFree(userId: string): Promise<number> {
  const bought = await prisma.billingOrder.count({ where: { userId, status: "PAID", purpose: "ADDON", items: { path: "$.addonCode", equals: "OWNERSHIP_VERIFICATION" } } });
  return bought > 0 ? 0 : 1;
}

export const isoDay = (d: Date) => istDate(d);
export type { BillingSettings };
