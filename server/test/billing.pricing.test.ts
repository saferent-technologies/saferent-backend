import { describe, expect, it } from "vitest";
import { DEFAULT_PLANS } from "../src/lib/billing/catalog";
import { addMonths, graceEnd, istDate, nextPeriodStart, periodDays, periodEnd, remainingDays } from "../src/lib/billing/dates";
import { financialYear, invoiceNumber, isIntraState } from "../src/lib/billing/invoices";
import { addonPrice, breakup, gstFor, planPrice, priceForMonths, PricingError, upgradeAmount, type VersionPricing } from "../src/lib/billing/pricing";

const v = (code: string): VersionPricing => {
  const p = DEFAULT_PLANS.find((x) => x.code === code)!;
  return { periods: p.periods };
};

describe("billing dates (IST)", () => {
  it("a 12 month plan ends 23:59:59 IST the day before", () => {
    const start = new Date("2026-12-04T10:00:00Z"); // 4 Dec 15:30 IST
    const end = periodEnd(start, 12);
    expect(end.toISOString()).toBe("2027-12-03T18:29:59.999Z"); // 3 Dec 2027 23:59:59.999 IST
    expect(istDate(nextPeriodStart(end))).toBe("2027-12-04");
    expect(periodDays(start, end)).toBe(365);
  });
  it("late evening UTC is already the next IST day", () => {
    expect(istDate(new Date("2026-12-04T19:00:00Z"))).toBe("2026-12-05");
  });
  it("month ends are clamped", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
  });
  it("grace and remaining days", () => {
    const end = new Date("2027-12-03T18:29:59.999Z");
    expect(graceEnd(end, 7).toISOString()).toBe("2027-12-10T18:29:59.999Z");
    expect(remainingDays(new Date("2027-12-03T05:00:00Z"), end)).toBe(1);
    expect(remainingDays(new Date("2027-12-03T19:00:00Z"), end)).toBe(0);
  });
});

describe("plan prices", () => {
  const custom: VersionPricing = { periods: [{ months: 1, pricePaise: 50_000 }, { months: 3, pricePaise: 135_000 }, { months: 12, pricePaise: 500_000 }] };
  it("one price per period, set in the portal", () => {
    expect(planPrice(custom, 1)).toEqual({ listPaise: 50_000, savePercent: 0, subtotalPaise: 50_000 });
    expect(planPrice(custom, 3)).toEqual({ listPaise: 135_000, savePercent: 10, subtotalPaise: 135_000 });
    expect(planPrice(custom, 12).savePercent).toBe(17); // ₹6,000 monthly vs ₹5,000 yearly
  });
  it("default plans have monthly and yearly prices", () => {
    for (const code of ["STARTER", "PRO", "PG_STARTER", "PG_PRO"]) {
      expect(v(code).periods.map((p) => p.months)).toEqual([1, 12]);
    }
  });
  it("rejects periods that aren't offered", () => {
    expect(() => planPrice(custom, 6)).toThrow(PricingError);
  });
  it("any number of months: exact period, else the monthly rate", () => {
    expect(priceForMonths(custom, 12)).toBe(500_000);
    expect(priceForMonths(custom, 6)).toBe(300_000);
  });
});

describe("GST and breakup", () => {
  it("18% split into CGST + SGST inside the state, IGST outside", () => {
    expect(gstFor(99_900, 18, true)).toEqual({ cgstPaise: 8_991, sgstPaise: 8_991, igstPaise: 0, gstPaise: 17_982 });
    expect(gstFor(99_900, 18, false)).toEqual({ cgstPaise: 0, sgstPaise: 0, igstPaise: 17_982, gstPaise: 17_982 });
  });
  it("rounds each line to the nearest paisa", () => {
    // 82,650 × 9% = 7,438.5 → 7,439 each
    expect(gstFor(82_650, 18, true)).toEqual({ cgstPaise: 7_439, sgstPaise: 7_439, igstPaise: 0, gstPaise: 14_878 });
  });
  it("coupon on the subtotal, GST after the discount, never below zero", () => {
    const b = breakup({ listPaise: 99_900, couponDiscountPaise: 20_000, gstPercent: 18, intraState: false });
    expect(b.listPaise).toBe(99_900);
    expect(b).toMatchObject({ subtotalPaise: 99_900, discountPaise: 20_000, taxablePaise: 79_900, igstPaise: 14_382, totalPaise: 94_282 });
    expect(breakup({ listPaise: 99_900, couponDiscountPaise: 999_999, gstPercent: 18, intraState: false }).totalPaise).toBe(0);
  });
});

describe("proration", () => {
  it("upgrade pays only the difference for the days left", () => {
    // Paid Starter ₹999 for 365 days; 100 days left; Pro = ₹2,970 a year.
    expect(upgradeAmount({ paidTaxablePaise: 99_900, newPlanSubtotalPaise: 297_000, remainingDays: 100, periodDays: 365 })).toBe(Math.round(297_000 * 100 / 365) - Math.round(99_900 * 100 / 365));
    expect(upgradeAmount({ paidTaxablePaise: 297_000, newPlanSubtotalPaise: 99_900, remainingDays: 100, periodDays: 365 })).toBe(0);
  });
  it("add-ons: first ownership verification free", () => {
    expect(addonPrice(29_900, 3, 1)).toBe(59_800);
    expect(addonPrice(9_900, 1)).toBe(9_900);
  });
});


describe("invoice numbers", () => {
  it("financial year runs April to March in IST", () => {
    expect(financialYear(new Date("2026-12-04T10:00:00Z"))).toBe("2026-27");
    expect(financialYear(new Date("2027-03-31T19:00:00Z"))).toBe("2027-28"); // 00:30 on 1 April IST
    expect(financialYear(new Date("2027-03-31T10:00:00Z"))).toBe("2026-27");
    expect(invoiceNumber("SR", "2026-27", 123)).toBe("SR/2026-27/000123");
  });
  it("place of supply", () => {
    expect(isIntraState("telangana", "Telangana")).toBe(true);
    expect(isIntraState("Karnataka", "Telangana")).toBe(false);
    expect(isIntraState(null, "Telangana")).toBe(true);
  });
});
