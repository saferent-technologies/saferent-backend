import { describe, expect, it } from "vitest";
import { channelOf, channelPeriods, defaultStoreSetup, storePriceFrom, netRevenue, paidThroughLabel, revenueChannel, storeIds, type PriceRow, type StoreProductRow } from "../src/lib/billing/channels";
import { storeUpgradeCreditDays } from "../src/lib/billing/pricing";

const now = new Date("2026-12-08T10:00:00Z");
const web = [{ months: 1, pricePaise: 19900 }, { months: 12, pricePaise: 199900 }];
const row = (o: Partial<PriceRow>): PriceRow => ({ planCode: "STARTER", periodMonths: 12, channel: "ANDROID", pricePaise: 229900, savePercent: null, active: true, effectiveFrom: new Date("2026-12-01T00:00:00Z"), ...o });

describe("platform param → channel", () => {
  it("android, ios, web; missing or unknown is web (old apps)", () => {
    expect(channelOf("android")).toBe("ANDROID");
    expect(channelOf("IOS")).toBe("IOS");
    expect(channelOf(undefined)).toBe("WEB");
    expect(channelOf("windows")).toBe("WEB");
  });
});

describe("price list per channel", () => {
  it("no row: the web price", () => {
    expect(channelPeriods(web, [], "STARTER", "ANDROID", now).map((p) => p.pricePaise)).toEqual([19900, 199900]);
  });
  it("a row sets the channel price; other channels are untouched", () => {
    const rows = [row({}), row({ periodMonths: 1, pricePaise: 22900 })];
    expect(channelPeriods(web, rows, "STARTER", "ANDROID", now)).toEqual([
      { months: 1, pricePaise: 22900, savePercent: 0 },
      { months: 12, pricePaise: 229900, savePercent: 16 },
    ]);
    expect(channelPeriods(web, rows, "STARTER", "IOS", now).map((p) => p.pricePaise)).toEqual([19900, 199900]);
  });
  it("a period can be switched off per channel (e.g. web only)", () => {
    expect(channelPeriods(web, [row({ active: false })], "STARTER", "ANDROID", now).map((p) => p.months)).toEqual([1]);
  });
  it("future prices wait for their date; the latest row in force wins", () => {
    const rows = [row({ pricePaise: 239900, effectiveFrom: new Date("2027-01-01T00:00:00Z") }), row({ pricePaise: 219900, effectiveFrom: new Date("2026-11-01T00:00:00Z") }), row({})];
    expect(channelPeriods(web, rows, "STARTER", "ANDROID", now).find((p) => p.months === 12)?.pricePaise).toBe(229900);
  });
  it("save percent can be set by hand", () => {
    expect(channelPeriods(web, [row({ savePercent: 20 })], "STARTER", "ANDROID", now).find((p) => p.months === 12)?.savePercent).toBe(20);
  });
});

describe("store product ids", () => {
  const products: StoreProductRow[] = [
    { planCode: "STARTER", periodMonths: 12, platform: "GOOGLE", productId: "starter", basePlanId: "prepaid-12m", active: true },
    { planCode: "STARTER", periodMonths: 12, platform: "APPLE", productId: "com.saferenttechnologies.ios.starter.12m", basePlanId: "", active: true },
    { planCode: "STARTER", periodMonths: 1, platform: "GOOGLE", productId: "starter", basePlanId: "prepaid-1m", active: false },
  ];
  it("Android gets product + base plan, iOS the product id, web none", () => {
    expect(storeIds(products, "STARTER", 12, "ANDROID")).toEqual({ productId: "starter", basePlanId: "prepaid-12m" });
    expect(storeIds(products, "STARTER", 12, "IOS")?.productId).toBe("com.saferenttechnologies.ios.starter.12m");
    expect(storeIds(products, "STARTER", 12, "WEB")).toBeNull();
    expect(storeIds(products, "STARTER", 1, "ANDROID")).toBeNull();
  });
});

describe("revenue and invoices by channel", () => {
  it("buckets and labels", () => {
    expect(revenueChannel("ANDROID", "GOOGLE_PLAY")).toBe("ANDROID_PLAY");
    expect(revenueChannel("ANDROID", "RAZORPAY")).toBe("ANDROID_RAZORPAY");
    expect(revenueChannel("IOS", "APPLE")).toBe("IOS");
    expect(revenueChannel("WEB", "RAZORPAY")).toBe("WEB");
    expect(paidThroughLabel("ANDROID", "GOOGLE_PLAY")).toBe("Google Play (Android app)");
    expect(paidThroughLabel("IOS", "APPLE")).toBe("Apple App Store (iPhone app)");
    expect(netRevenue(271282, 40692, 41382)).toBe(189208);
  });
  it("store upgrade: unused days become extra days on the new plan", () => {
    // Paid 1,999 for 365 days, 100 days left; new plan 3,650 for 365 days → about 54 days.
    expect(storeUpgradeCreditDays({ paidTaxablePaise: 199900, remainingDays: 100, periodDays: 365, newPricePaise: 365000, newPeriodDays: 365 })).toBe(54);
    expect(storeUpgradeCreditDays({ paidTaxablePaise: 0, remainingDays: 100, periodDays: 365, newPricePaise: 365000, newPeriodDays: 365 })).toBe(0);
  });
});

describe("default Android / iOS setup", () => {
  it("store price = web + uplift, rounded up to a price ending in 9", () => {
    expect(storePriceFrom(199900, 15)).toBe(229900); // ₹1,999 → ₹2,299
    expect(storePriceFrom(19900, 15)).toBe(22900); // ₹199 → ₹229
    expect(storePriceFrom(199900, 25)).toBe(249900); // ₹1,999 → ₹2,499
    expect(defaultStoreSetup("PG_STARTER", 12, 199900, 15, 25, "com.saferenttechnologies.ios")).toEqual({
      google: { productId: "pg_starter", basePlanId: "prepaid-12m", pricePaise: 229900 },
      apple: { productId: "com.saferenttechnologies.ios.pg_starter.12m", pricePaise: 249900 },
    });
  });
});
