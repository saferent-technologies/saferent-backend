import type { PeriodOption } from "./catalog";
import { planPrice } from "./pricing";

/*
 * One plan catalog, a price list per sales channel. WEB prices live on the plan version (periods); ANDROID
 * and IOS prices live in plan_period_prices. A row can also switch a period off for a channel. Prices are
 * before GST (the store price in Play Console / App Store Connect = price + GST). Pure.
 */

export const CHANNELS = ["WEB", "ANDROID", "IOS"] as const;
export type Channel = (typeof CHANNELS)[number];

/** ?platform=android|ios|web → channel. Missing or unknown → WEB (old apps). */
export function channelOf(platform: unknown): Channel {
  const p = typeof platform === "string" ? platform.trim().toLowerCase() : "";
  return p === "android" ? "ANDROID" : p === "ios" ? "IOS" : "WEB";
}

export interface PriceRow {
  planCode: string;
  periodMonths: number;
  channel: string;
  pricePaise: number;
  savePercent: number | null;
  active: boolean;
  effectiveFrom: Date;
}

export interface ChannelPeriod extends PeriodOption {
  savePercent: number;
}

/** Latest row in force for one plan period and channel. */
export function rowFor(rows: PriceRow[], planCode: string, months: number, channel: Channel, now: Date): PriceRow | null {
  let best: PriceRow | null = null;
  for (const r of rows) {
    if (r.planCode !== planCode || r.periodMonths !== months || r.channel !== channel || r.effectiveFrom > now) continue;
    if (!best || r.effectiveFrom > best.effectiveFrom) best = r;
  }
  return best;
}

/**
 * Periods (and prices) of a plan on a channel. The plan version decides which periods exist; a channel row
 * sets that channel's price or switches the period off. No row → the web price (until the admin sets one).
 */
export function channelPeriods(webPeriods: PeriodOption[], rows: PriceRow[], planCode: string, channel: Channel, now: Date): ChannelPeriod[] {
  const out: PeriodOption[] = [];
  const save = new Map<number, number | null>();
  for (const p of webPeriods) {
    const row = rowFor(rows, planCode, p.months, channel, now);
    if (row && !row.active) continue;
    out.push({ months: p.months, pricePaise: row ? row.pricePaise : p.pricePaise });
    save.set(p.months, row?.savePercent ?? null);
  }
  out.sort((a, b) => a.months - b.months);
  return out.map((p) => ({ ...p, savePercent: save.get(p.months) ?? planPrice({ periods: out }, p.months).savePercent }));
}

export interface StoreProductRow {
  planCode: string;
  periodMonths: number;
  /** GOOGLE | APPLE */
  platform: string;
  productId: string;
  basePlanId: string;
  active: boolean;
}

export const storePlatformOf = (c: Channel): "GOOGLE" | "APPLE" | null => (c === "ANDROID" ? "GOOGLE" : c === "IOS" ? "APPLE" : null);

/** Store ids of a plan period on a channel (null = not sold in that store). */
export function storeIds(products: StoreProductRow[], planCode: string, months: number, channel: Channel): { productId: string; basePlanId: string } | null {
  const platform = storePlatformOf(channel);
  if (!platform) return null;
  const p = products.find((x) => x.platform === platform && x.active && x.planCode === planCode && x.periodMonths === months);
  return p ? { productId: p.productId, basePlanId: p.basePlanId } : null;
}

/** Suggested Play ids: product "pg_starter", base plan "prepaid-12m" (Play allows dashes in ids). */
export const suggestedGoogleIds = (planCode: string, months: number) => ({ productId: planCode.toLowerCase(), basePlanId: `prepaid-${months}m` });

export const GOOGLE_PRODUCT_PATTERN = /^[a-z0-9][a-z0-9._]{0,39}$/;
export const GOOGLE_BASE_PLAN_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Revenue / invoice bucket of a paid order: WEB, ANDROID_PLAY, ANDROID_RAZORPAY, IOS. */
export function revenueChannel(channel: string, gateway: string): "WEB" | "ANDROID_PLAY" | "ANDROID_RAZORPAY" | "IOS" {
  if (gateway === "APPLE" || channel === "IOS") return "IOS";
  if (gateway === "GOOGLE_PLAY") return "ANDROID_PLAY";
  if (channel === "ANDROID") return "ANDROID_RAZORPAY";
  return "WEB";
}

/** "Paid through" line on invoices. */
export function paidThroughLabel(channel: string, gateway: string): string {
  switch (revenueChannel(channel, gateway)) {
    case "IOS":
      return "Apple App Store (iPhone app)";
    case "ANDROID_PLAY":
      return "Google Play (Android app)";
    case "ANDROID_RAZORPAY":
      return "Razorpay (Android app)";
    default:
      return gateway === "MANUAL" ? "SafeRent (no payment)" : "Razorpay (website)";
  }
}

/** Net revenue: paid minus store / service fee minus GST. */
export const netRevenue = (paidPaise: number, feePaise: number, gstPaise: number) => paidPaise - feePaise - gstPaise;

/**
 * Starting store price from the web price + uplift (store fee): rounded up to a price that ends in 9
 * (₹229, ₹2,299). Under ₹1,000 to the next ₹10, else to the next ₹100. Paise in, paise out.
 */
export function storePriceFrom(webPaise: number, upliftPercent: number): number {
  const rupees = (webPaise / 100) * (1 + upliftPercent / 100);
  const step = rupees < 1000 ? 10 : 100;
  return (Math.ceil((rupees + 1) / step) * step - 1) * 100;
}

/** Default Android / iOS setup for a plan period: suggested store ids and uplifted prices. */
export function defaultStoreSetup(planCode: string, months: number, webPaise: number, androidUplift: number, iosUplift: number, applePrefix: string) {
  return {
    google: { ...suggestedGoogleIds(planCode, months), pricePaise: storePriceFrom(webPaise, androidUplift) },
    apple: { productId: `${applePrefix}.${planCode.toLowerCase()}.${months}m`, pricePaise: storePriceFrom(webPaise, iosUplift) },
  };
}
