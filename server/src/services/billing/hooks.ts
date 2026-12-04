import type { BillingFreeSlot } from "@prisma/client";
import { familyOf, type PropertyForBilling } from "../../lib/billing/entitlements";
import { canClaim, claim, listingLive, onLeaseEnded, onLeaseStarted, onListingApproved, onPropertyDeleted, renewListing, type SlotState } from "../../lib/billing/freeSlot";
import { notify } from "../../lib/notify";
import { prisma } from "../../lib/prisma";
import { propertyTypeDef } from "../../properties/catalog";
import { billingSettings } from "./settings";
import { billingStateOf, freeSlotOf, slotState } from "./state";

/*
 * Billing side effects of property / lease events. They always run (enforcement switch or not), so the
 * free slot and listing visibility are right the day enforcement is switched on. Never throw into the
 * caller: a billing hiccup must not fail a lease or a property save.
 */

const safe =
  <A extends unknown[]>(name: string, fn: (...a: A) => Promise<void>) =>
  async (...a: A): Promise<void> => {
    try {
      await fn(...a);
    } catch {
      console.error("[billing] hook failed", { hook: name });
    }
  };

function slotData(s: SlotState) {
  return { status: s.status, propertyId: s.propertyId, kind: s.kind, startedAt: s.startedAt, listingEndsAt: s.listingEndsAt, listingRenewalsUsed: s.listingRenewalsUsed, firstLeaseId: s.firstLeaseId, usedUpAt: s.usedUpAt, usedUpReason: s.usedUpReason };
}

async function saveSlot(row: BillingFreeSlot, next: SlotState, guardStatus = row.status): Promise<boolean> {
  const r = await prisma.billingFreeSlot.updateMany({ where: { id: row.id, status: guardStatus, updatedAt: row.updatedAt }, data: slotData(next) });
  return r.count > 0;
}

const slotFor = (propertyId: string) => prisma.billingFreeSlot.findFirst({ where: { propertyId, status: "IN_USE" } });
const structureOf = (typeKey: string) => (propertyTypeDef(typeKey)?.structure ?? "SINGLE_UNIT") as PropertyForBilling["structure"];

/** First property of a person with no live plan for its family → it takes the free slot. */
export const onPropertyCreated = safe("property-created", async (ownerId: string, propertyId: string, propertyTypeKey: string) => {
  const family = familyOf(structureOf(propertyTypeKey));
  const state = await billingStateOf(ownerId);
  if (state.entitlements.families[family].live) return;
  const others = state.properties.filter((p) => p.id !== propertyId && !p.archived).length;
  if (others > 0) return;
  const { row, identityKey } = await freeSlotOf(ownerId);
  const current = row ? slotState(row) : null;
  if (!canClaim(current, propertyId)) return;
  const next = claim(current, propertyId, family === "PG" ? "PG_BEDS" : "UNIT");
  if (row && row.status === "IN_USE") return;
  if (row && row.status === "AVAILABLE") {
    await prisma.billingFreeSlot.updateMany({ where: { id: row.id, status: "AVAILABLE" }, data: { ...slotData(next), userId: ownerId } });
    return;
  }
  // No row yet, or the last one was RESET by staff → a new slot row (history kept).
  await prisma.billingFreeSlot.create({ data: { identityKey, userId: ownerId, ...slotData(next) } });
  console.info("[billing] free slot claimed", { propertyId });
});

/** Property archived / deleted: before any tenancy the free chance comes back. */
export const onPropertyRemoved = safe("property-removed", async (propertyId: string) => {
  const row = await slotFor(propertyId);
  if (!row) return;
  const hadTenant = (await prisma.lease.count({ where: { propertyId } })) > 0;
  const next = onPropertyDeleted(slotState(row), propertyId, hadTenant);
  if (next.status !== row.status) await saveSlot(row, next);
});

/** Listing approved: the free listing days (and PG free months) start. */
export const onPropertyApproved = safe("property-approved", async (propertyId: string) => {
  const row = await slotFor(propertyId);
  if (!row || row.startedAt) return;
  const next = onListingApproved(slotState(row), new Date(), await billingSettings());
  await saveSlot(row, next);
});

export const onLeaseCreated = safe("lease-created", async (lease: { id: string; propertyId: string }) => {
  const row = await slotFor(lease.propertyId);
  if (!row || row.firstLeaseId) return;
  const { slot } = onLeaseStarted(slotState(row), lease.id);
  await saveSlot(row, slot);
});

export const onLeaseClosed = safe("lease-closed", async (lease: { id: string; propertyId: string }) => {
  const row = await slotFor(lease.propertyId);
  if (!row || row.firstLeaseId !== lease.id) return;
  const next = onLeaseEnded(slotState(row), lease.id, new Date());
  if (next.status === row.status) return;
  if (await saveSlot(row, next)) {
    await notify(row.userId, "Your free tenancy has ended", "Choose a plan to keep managing this property and add new tenants.", "/billing", undefined, { type: "FREE_SLOT_USED_UP" });
    await refreshListingVisibility(row.userId);
  }
});

/** App: renew the free listing once (another free_listing_days). */
export async function renewFreeListing(userId: string): Promise<SlotState> {
  const s = await billingSettings();
  const { row } = await freeSlotOf(userId);
  if (!row || row.userId !== userId || row.status !== "IN_USE") throw new Error("FREE_USED_UP");
  const next = renewListing(slotState(row), new Date(), s);
  if (!(await saveSlot(row, next))) throw new Error("CONFLICT");
  await refreshListingVisibility(userId);
  return next;
}

/**
 * Listing visibility for one landlord: published listings are hidden from search while the owner has no
 * plan (or free listing time) for them. Only while enforcement is ON; OFF shows everything.
 */
export async function refreshListingVisibility(userId: string): Promise<void> {
  const s = await billingSettings();
  const published = await prisma.property.findMany({ where: { ownerId: userId, revisionOfId: null, publicationStatus: "PUBLISHED" }, select: { id: true, propertyTypeKey: true, billingHidden: true } });
  if (!published.length) return;
  if (!s.enforce) {
    await prisma.property.updateMany({ where: { id: { in: published.filter((p) => p.billingHidden).map((p) => p.id) } }, data: { billingHidden: false } });
    return;
  }
  const state = await billingStateOf(userId);
  const now = new Date();
  for (const p of published) {
    const family = familyOf(structureOf(p.propertyTypeKey));
    const fam = state.entitlements.families[family];
    const isFree = state.slot?.status === "IN_USE" && state.slot.propertyId === p.id;
    const visible = (fam.live && !!fam.features.listing) || (isFree && listingLive(state.slot!, now));
    if (visible === !p.billingHidden) continue;
    await prisma.property.update({ where: { id: p.id }, data: { billingHidden: !visible } });
  }
}

/** Job: everyone with published listings (hourly), or un-hide all when enforcement is OFF. */
let lastVisibility = 0;
let lastEnforce: boolean | null = null;
export async function syncListingVisibility(now = new Date(), force = false): Promise<number> {
  const s = await billingSettings();
  const toggled = force || (lastEnforce !== null && lastEnforce !== s.enforce);
  lastEnforce = s.enforce;
  if (!toggled && now.getTime() - lastVisibility < 55 * 60_000) return 0;
  lastVisibility = now.getTime();
  if (!s.enforce) return (await prisma.property.updateMany({ where: { billingHidden: true }, data: { billingHidden: false } })).count;
  const owners = await prisma.property.findMany({ where: { revisionOfId: null, publicationStatus: "PUBLISHED" }, distinct: ["ownerId"], select: { ownerId: true } });
  for (const o of owners) await refreshListingVisibility(o.ownerId).catch(() => console.error("[billing] visibility failed"));
  return owners.length;
}
