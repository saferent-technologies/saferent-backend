import { activeConfig } from "../../appConfig/service";
import { channelPeriods, storeIds, storePlatformOf, type Channel, type ChannelPeriod, type PriceRow, type StoreProductRow } from "../../lib/billing/channels";
import type { VersionPricing } from "../../lib/billing/pricing";
import { prisma } from "../../lib/prisma";
import { versionPeriods, type VersionRow } from "./state";

/*
 * Channel price lists (plan_period_prices) and store product ids (plan_period_store_products), cached for
 * 30 seconds. A store channel (ANDROID / IOS) offers a period only when it has an active store product.
 */

let cache: { at: number; rows: PriceRow[]; products: StoreProductRow[] } | null = null;

export function clearChannelCache(): void {
  cache = null;
}

export async function channelData(): Promise<{ rows: PriceRow[]; products: StoreProductRow[] }> {
  if (cache && Date.now() - cache.at < 30_000) return cache;
  const [rows, products] = await Promise.all([prisma.planPeriodPrice.findMany(), prisma.planPeriodStoreProduct.findMany()]);
  cache = { at: Date.now(), rows, products };
  return cache;
}

export interface OfferedPeriod extends ChannelPeriod {
  store: { productId: string; basePlanId: string } | null;
}

/** Periods of a plan version sold on a channel, with store ids. Empty → not sold there. */
export async function offeredPeriods(v: VersionRow, channel: Channel, now = new Date()): Promise<OfferedPeriod[]> {
  const { rows, products } = await channelData();
  const periods = channelPeriods(versionPeriods(v), rows, v.plan.code, channel, now);
  const out: OfferedPeriod[] = [];
  for (const p of periods) {
    const store = storeIds(products, v.plan.code, p.months, channel);
    if (storePlatformOf(channel) && !store) continue;
    out.push({ ...p, store });
  }
  return out;
}

/** Pricing for quotes on a channel. */
export async function channelPricing(v: VersionRow, channel: Channel, now = new Date()): Promise<VersionPricing> {
  return { periods: (await offeredPeriods(v, channel, now)).map((p) => ({ months: p.months, pricePaise: p.pricePaise })) };
}

/** Kill switch (App configuration > Payments): selling plans in that app is on. */
export async function inAppSalesOn(channel: Channel): Promise<boolean> {
  if (channel === "WEB") return true;
  const c = (await activeConfig()).config.payments.inAppPlans;
  return channel === "ANDROID" ? c.android : c.ios;
}
