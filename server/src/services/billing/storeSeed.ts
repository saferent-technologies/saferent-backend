import { defaultStoreSetup } from "../../lib/billing/channels";
import { prisma } from "../../lib/prisma";
import { billingSettings } from "./settings";
import { activeVersion, versionPeriods } from "./state";
import { clearChannelCache } from "./storeProducts";

/*
 * Every plan period gets an Android (Google Play) and iOS (App Store) setup the first time it is seen, so
 * the apps show plans right away: suggested store ids (starter + prepaid-12m,
 * com.saferenttechnologies.ios.starter.12m) and a store price = web + uplift % (Billing settings).
 * Done once per plan period (remembered in billing settings), so changes made in Billing > Plans >
 * Channels are never overwritten. The store products must exist in Play Console / App Store Connect with
 * these ids and prices (+ GST) for the purchase to go through.
 */

const KEY = "store_channels_seeded";

export async function seedStoreChannels(): Promise<number> {
  const s = await billingSettings();
  const doneRow = await prisma.billingSetting.findUnique({ where: { key: KEY } });
  const done = new Set(Array.isArray(doneRow?.value) ? (doneRow!.value as string[]) : []);
  const plans = await prisma.billingPlan.findMany({ where: { isActive: true } });
  const existing = await prisma.planPeriodStoreProduct.findMany();
  let added = 0;
  for (const plan of plans) {
    const v = await activeVersion(plan.id);
    if (!v) continue;
    for (const p of versionPeriods(v)) {
      const key = `${plan.code}:${p.months}`;
      if (done.has(key)) continue;
      const d = defaultStoreSetup(plan.code, p.months, p.pricePaise, s.android_price_uplift_percent, s.ios_price_uplift_percent, s.apple_product_prefix);
      const has = (platform: string) => existing.some((e) => e.planCode === plan.code && e.periodMonths === p.months && e.platform === platform);
      const taken = (platform: string, productId: string, basePlanId: string) => existing.some((e) => e.platform === platform && e.productId === productId && e.basePlanId === basePlanId);
      await prisma.$transaction(async (tx) => {
        if (!has("GOOGLE") && !taken("GOOGLE", d.google.productId, d.google.basePlanId)) {
          await tx.planPeriodStoreProduct.create({ data: { planCode: plan.code, periodMonths: p.months, platform: "GOOGLE", productId: d.google.productId, basePlanId: d.google.basePlanId } });
        }
        if (!has("APPLE") && !taken("APPLE", d.apple.productId, "")) {
          await tx.planPeriodStoreProduct.create({ data: { planCode: plan.code, periodMonths: p.months, platform: "APPLE", productId: d.apple.productId, basePlanId: "" } });
        }
        for (const [channel, price] of [["ANDROID", d.google.pricePaise], ["IOS", d.apple.pricePaise]] as const) {
          const any = await tx.planPeriodPrice.count({ where: { planCode: plan.code, periodMonths: p.months, channel } });
          if (!any) await tx.planPeriodPrice.create({ data: { planCode: plan.code, periodMonths: p.months, channel, pricePaise: price, active: true, effectiveFrom: new Date(0) } });
        }
      });
      done.add(key);
      added++;
    }
  }
  if (added) {
    await prisma.billingSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: [...done] }, update: { value: [...done] } });
    clearChannelCache();
    console.info("[billing] store channels set up", { periods: added });
  }
  return added;
}
