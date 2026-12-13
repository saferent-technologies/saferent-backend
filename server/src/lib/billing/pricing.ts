import type { PeriodOption } from "./catalog";

/*
 * The one pricing function used by quote and checkout (never trust a client price).
 * All amounts are integer paise; every percentage is rounded to the nearest paisa on its own line.
 *
 *   list     = the plan's price for the chosen period (set in the portal, e.g. 1 month or 12 months)
 *   coupon   = on the list price (one coupon per payment)
 *   taxable  = list − coupon
 *   GST      = taxable × GST % (CGST + SGST inside the company's state, else IGST)
 *   total    = taxable + GST
 */

export interface VersionPricing {
  periods: PeriodOption[];
}

export class PricingError extends Error {
  constructor(
    public readonly code: "PERIOD_NOT_OFFERED" | "QUANTITY_INVALID",
    message: string,
  ) {
    super(message);
  }
}

const pct = (amount: number, percent: number) => Math.round((amount * percent) / 100);

export function periodOption(v: VersionPricing, months: number): PeriodOption {
  const p = v.periods.find((x) => x.months === months);
  if (!p) throw new PricingError("PERIOD_NOT_OFFERED", "This billing period isn't offered for this plan.");
  return p;
}

export interface PlanPrice {
  listPaise: number;
  /** Saving against paying the shortest period again and again (for "save 17%" labels). */
  savePercent: number;
  subtotalPaise: number;
}

/** Cheapest price per month among the periods (the "monthly" reference). */
function baseMonthly(v: VersionPricing): number {
  const shortest = [...v.periods].sort((a, b) => a.months - b.months)[0];
  return shortest ? shortest.pricePaise / shortest.months : 0;
}

export function planPrice(v: VersionPricing, months: number): PlanPrice {
  const p = periodOption(v, months);
  const ref = baseMonthly(v) * months;
  const savePercent = ref > 0 && p.pricePaise < ref ? Math.round(((ref - p.pricePaise) / ref) * 100) : 0;
  return { listPaise: p.pricePaise, savePercent, subtotalPaise: p.pricePaise };
}

/** Price for any number of months: the exact period when offered, else the shortest period's monthly rate. */
export function priceForMonths(v: VersionPricing, months: number): number {
  const exact = v.periods.find((x) => x.months === months);
  if (exact) return exact.pricePaise;
  return Math.round(baseMonthly(v) * months);
}

export interface Tax {
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  gstPaise: number;
}

/** GST on the taxable value; inside the company's state it is split equally into CGST and SGST. */
export function gstFor(taxablePaise: number, gstPercent: number, intraState: boolean): Tax {
  if (intraState) {
    const half = pct(taxablePaise, gstPercent / 2);
    return { cgstPaise: half, sgstPaise: half, igstPaise: 0, gstPaise: half * 2 };
  }
  const igst = pct(taxablePaise, gstPercent);
  return { cgstPaise: 0, sgstPaise: 0, igstPaise: igst, gstPaise: igst };
}

export interface Breakup extends Tax {
  listPaise: number;
  subtotalPaise: number;
  discountPaise: number;
  taxablePaise: number;
  totalPaise: number;
}

/** Price → coupon → GST → total. */
export function breakup(input: { listPaise: number; couponDiscountPaise?: number; gstPercent: number; intraState: boolean }): Breakup {
  const subtotalPaise = input.listPaise;
  const discountPaise = Math.min(Math.max(0, input.couponDiscountPaise ?? 0), subtotalPaise);
  const taxablePaise = subtotalPaise - discountPaise;
  const tax = gstFor(taxablePaise, input.gstPercent, input.intraState);
  return { listPaise: input.listPaise, subtotalPaise, discountPaise, taxablePaise, ...tax, totalPaise: taxablePaise + tax.gstPaise };
}

/**
 * Upgrade (e.g. Starter → Pro) for the days left: the new plan's price for those days minus the
 * unused value of what was paid. The end date stays the same. Never negative.
 */
export function upgradeAmount(input: { paidTaxablePaise: number; newPlanSubtotalPaise: number; remainingDays: number; periodDays: number }): number {
  if (input.periodDays <= 0 || input.remainingDays <= 0) return 0;
  const share = Math.min(1, input.remainingDays / input.periodDays);
  const credit = Math.round(input.paidTaxablePaise * share);
  const cost = Math.round(input.newPlanSubtotalPaise * share);
  return Math.max(0, cost - credit);
}

/** One-time add-ons: price × quantity, minus free units (e.g. the first ownership verification). */
export function addonPrice(pricePaise: number, quantity: number, freeUnits = 0): number {
  if (!Number.isInteger(quantity) || quantity < 1) throw new PricingError("QUANTITY_INVALID", "Choose a quantity of at least 1.");
  return pricePaise * Math.max(0, quantity - freeUnits);
}

/** "₹1,234.50" for user-facing text (amounts are never logged). */
export function rupees(paise: number): string {
  const r = paise / 100;
  return `₹${r.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/**
 * Store upgrade (Play / App Store sell fixed prices, no proration): the new plan starts now at its full
 * store price, and the unused value of the current period becomes extra days on the new plan.
 */
export function storeUpgradeCreditDays(i: { paidTaxablePaise: number; remainingDays: number; periodDays: number; newPricePaise: number; newPeriodDays: number }): number {
  if (i.periodDays <= 0 || i.remainingDays <= 0 || i.newPricePaise <= 0 || i.newPeriodDays <= 0) return 0;
  const unused = (i.paidTaxablePaise * Math.min(i.remainingDays, i.periodDays)) / i.periodDays;
  return Math.max(0, Math.floor(unused / (i.newPricePaise / i.newPeriodDays)));
}
