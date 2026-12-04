import type { Prisma } from "@prisma/client";
import { DEFAULT_BILLING_SETTINGS, type BillingSettings } from "../../lib/billing/catalog";
import { prisma } from "../../lib/prisma";

/** Billing settings (billing_settings key / value, defaults from the catalog). Cached for 30 seconds. */
let cache: { at: number; value: BillingSettings } | null = null;

export async function billingSettings(): Promise<BillingSettings> {
  if (cache && Date.now() - cache.at < 30_000) return cache.value;
  const rows = await prisma.billingSetting.findMany();
  const value = { ...DEFAULT_BILLING_SETTINGS } as BillingSettings;
  for (const r of rows) if (r.key in value) (value as unknown as Record<string, unknown>)[r.key] = r.value;
  cache = { at: Date.now(), value };
  return value;
}

export function clearBillingSettingsCache(): void {
  cache = null;
}

/** Saves changed keys (staff); callers write the billing audit log. */
export async function saveBillingSettings(changes: Partial<BillingSettings>, staffId: string): Promise<void> {
  for (const [key, value] of Object.entries(changes)) {
    if (!(key in DEFAULT_BILLING_SETTINGS) || value === undefined) continue;
    await prisma.billingSetting.upsert({ where: { key }, create: { key, value: value as Prisma.InputJsonValue, updatedById: staffId }, update: { value: value as Prisma.InputJsonValue, updatedById: staffId } });
  }
  clearBillingSettingsCache();
}
