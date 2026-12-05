import { Prisma } from "@prisma/client";
import { DEFAULT_ADDONS, DEFAULT_BILLING_SETTINGS, DEFAULT_PLANS, type FeatureMap, type PeriodOption } from "../../lib/billing/catalog";
import { prisma } from "../../lib/prisma";

/**
 * Startup seed (idempotent): the starting plans, the add-ons and default settings. Only missing
 * rows are created; prices and settings edited in the portal are never overwritten.
 */
export async function syncBillingCatalog(): Promise<void> {
  for (const p of DEFAULT_PLANS) {
    const plan = await prisma.billingPlan.upsert({
      where: { code: p.code },
      create: { code: p.code, name: p.name, family: p.family, sortOrder: p.sortOrder, description: p.description },
      update: {},
    });
    const last = await prisma.billingPlanVersion.findFirst({ where: { planId: plan.id }, orderBy: { version: "desc" } });
    // No version yet, or the old per seat / discount % format from the first billing release → a new version.
    const oldFormat = !!last && (last.pricingModel !== "FLAT" || (last.periods as Array<{ pricePaise?: number }>).some((x) => typeof x.pricePaise !== "number"));
    if (!last || oldFormat) {
      await prisma.billingPlanVersion.create({ data: versionData(plan.id, (last?.version ?? 0) + 1, p.unitLimit, p.features, p.periods, last ? new Date() : new Date(0), null, p.propertyTypes) });
      if (oldFormat) await prisma.billingPlan.update({ where: { id: plan.id }, data: { name: p.name, description: p.description, sortOrder: p.sortOrder } });
    }
  }
  for (const a of DEFAULT_ADDONS) {
    await prisma.billingAddon.upsert({ where: { code: a.code }, create: { code: a.code, name: a.name, pricePaise: BigInt(a.pricePaise), meta: a.meta as Prisma.InputJsonValue }, update: {} });
  }
  for (const [key, value] of Object.entries(DEFAULT_BILLING_SETTINGS)) {
    await prisma.billingSetting.upsert({ where: { key }, create: { key, value: value as Prisma.InputJsonValue }, update: {} });
  }
}

/** A plan version row: one price per period (pricePaise / priceUnitMonths keep the shortest period for lists). */
export function versionData(planId: string, version: number, unitLimit: number | null, features: FeatureMap, periods: PeriodOption[], effectiveFrom: Date, createdById: string | null, propertyTypes: string[] | null = null) {
  const sorted = [...periods].sort((a, b) => a.months - b.months);
  return {
    planId,
    version,
    pricingModel: "FLAT",
    pricePaise: BigInt(sorted[0]?.pricePaise ?? 0),
    priceUnitMonths: sorted[0]?.months ?? 1,
    minChargePaise: BigInt(0),
    tierRules: Prisma.DbNull,
    unitLimit,
    propertyTypes: propertyTypes && propertyTypes.length ? (propertyTypes as Prisma.InputJsonValue) : Prisma.DbNull,
    features: features as Prisma.InputJsonValue,
    periods: sorted as unknown as Prisma.InputJsonValue,
    effectiveFrom,
    createdById,
  };
}
