import { createHmac } from "node:crypto";
import type { BillingSettings } from "./catalog";

/*
 * The free property (once per person). Pure state transitions; the service saves the result.
 *
 *   AVAILABLE → IN_USE   when the person's first property is added (UNIT, or PG_BEDS up to N beds)
 *   IN_USE → AVAILABLE   the free property is deleted before any tenant moved in (chance not used)
 *   IN_USE → USED_UP     the first lease on it ends, PG free months end, or the free listing (90 + 90 days) ends
 *   any → RESET          staff reset (with a reason); a RESET slot can be claimed again
 * The free chance belongs to the person (KYC identity, else verified phone), not the account.
 */

export type SlotStatus = "AVAILABLE" | "IN_USE" | "USED_UP" | "RESET";
export type SlotKind = "UNIT" | "PG_BEDS";

export interface SlotState {
  status: SlotStatus;
  propertyId: string | null;
  kind: SlotKind | null;
  startedAt: Date | null;
  listingEndsAt: Date | null;
  listingRenewalsUsed: number;
  firstLeaseId: string | null;
  usedUpAt: Date | null;
  usedUpReason: "LEASE_ENDED" | "PG_MONTHS_ENDED" | "LISTING_ENDED" | null;
}

export const EMPTY_SLOT: SlotState = { status: "AVAILABLE", propertyId: null, kind: null, startedAt: null, listingEndsAt: null, listingRenewalsUsed: 0, firstLeaseId: null, usedUpAt: null, usedUpReason: null };

/** Identity key: PAN, else Aadhaar e-KYC (name + date of birth + last 4), else the verified phone. HMAC, never reversible. */
export function identityKeyFor(secret: string, id: { pan?: string | null; aadhaar?: { name: string; dob: string; last4: string } | null; phone?: string | null }): string {
  const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, " ");
  const raw = id.pan ? `PAN:${norm(id.pan)}` : id.aadhaar ? `AADHAAR:${norm(id.aadhaar.name)}|${id.aadhaar.dob.trim()}|${id.aadhaar.last4.trim()}` : id.phone ? `PHONE:${id.phone.replace(/[^\d+]/g, "")}` : null;
  if (!raw) throw new Error("No identity to key the free plan on.");
  return createHmac("sha256", secret).update(raw).digest("hex");
}

/** Can this property take the person's free slot? `current` = the person's latest slot (or null). */
export function canClaim(current: SlotState | null, propertyId: string): boolean {
  if (!current) return true;
  if (current.status === "AVAILABLE" || current.status === "RESET") return true;
  return current.status === "IN_USE" && current.propertyId === propertyId;
}

/** PG / hostel free beds; other properties: one unit. */
export function freeCapacity(kind: SlotKind, s: Pick<BillingSettings, "free_pg_beds">): number {
  return kind === "PG_BEDS" ? s.free_pg_beds : 1;
}

export function claim(current: SlotState | null, propertyId: string, kind: SlotKind): SlotState {
  if (!canClaim(current, propertyId)) throw new Error("FREE_USED_UP");
  if (current?.status === "IN_USE") return current;
  return { ...EMPTY_SLOT, status: "IN_USE", propertyId, kind };
}

/**
 * A new property was created: the slot to save, or null to leave it. The person's first property takes
 * the free slot right away (whether enforcement is on or not) when no live plan covers its type and it
 * is their only property.
 */
export function claimOnCreate(i: { current: SlotState | null; propertyId: string; kind: SlotKind; coveredByPlan: boolean; otherProperties: number }): SlotState | null {
  if (i.coveredByPlan || i.otherProperties > 0) return null;
  if (i.current?.status === "IN_USE") return null; // already used on this or another property
  if (!canClaim(i.current, i.propertyId)) return null;
  return claim(i.current, i.propertyId, i.kind);
}

export interface BackfillLease {
  id: string;
  status: "ACTIVE" | "ENDED" | "TERMINATED";
  startDate: Date;
  endedAt: Date | null;
}

/**
 * One time backfill for landlords who had properties before billing: the free slot goes to their oldest
 * property. A tenancy there that already ended means the free chance is used up; a running one becomes
 * the free tenancy. A live listing starts its free listing days now.
 */
export function backfillSlot(i: { propertyId: string; kind: SlotKind; leases: BackfillLease[]; listed: boolean; now: Date }, settings: Pick<BillingSettings, "free_listing_days">): SlotState {
  const leases = [...i.leases].sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  const ended = leases.filter((l) => l.status !== "ACTIVE");
  const base: SlotState = { ...EMPTY_SLOT, status: "IN_USE", propertyId: i.propertyId, kind: i.kind };
  if (ended.length) {
    const first = leases[0]!;
    const lastEnd = Math.max(...ended.map((l) => (l.endedAt ?? i.now).getTime()));
    return { ...base, status: "USED_UP", firstLeaseId: first.id, usedUpAt: new Date(lastEnd), usedUpReason: "LEASE_ENDED" };
  }
  const running = leases.find((l) => l.status === "ACTIVE");
  const listing = i.listed ? { startedAt: i.now, listingEndsAt: new Date(i.now.getTime() + settings.free_listing_days * 86_400_000) } : {};
  return { ...base, ...listing, firstLeaseId: running?.id ?? null };
}

/** Free property deleted before anyone moved in → the chance comes back. Otherwise nothing changes. */
export function onPropertyDeleted(s: SlotState, propertyId: string, hadTenant: boolean): SlotState {
  if (s.status !== "IN_USE" || s.propertyId !== propertyId) return s;
  if (hadTenant || s.firstLeaseId) return s;
  return { ...EMPTY_SLOT };
}

/** First approval of the free listing: starts the free listing period (and the PG free months). */
export function onListingApproved(s: SlotState, now: Date, settings: Pick<BillingSettings, "free_listing_days">): SlotState {
  if (s.status !== "IN_USE" || s.startedAt) return s;
  return { ...s, startedAt: now, listingEndsAt: new Date(now.getTime() + settings.free_listing_days * 86_400_000) };
}

/** The first lease on the free property is the free tenancy; later leases are not covered. */
export function onLeaseStarted(s: SlotState, leaseId: string): { slot: SlotState; covered: boolean } {
  if (s.status !== "IN_USE") return { slot: s, covered: false };
  if (!s.firstLeaseId) return { slot: { ...s, firstLeaseId: leaseId }, covered: true };
  return { slot: s, covered: s.firstLeaseId === leaseId };
}

/** The tenant of the free tenancy vacated → the free chance is used up. */
export function onLeaseEnded(s: SlotState, leaseId: string, now: Date): SlotState {
  if (s.status !== "IN_USE" || s.firstLeaseId !== leaseId) return s;
  return { ...s, status: "USED_UP", usedUpAt: now, usedUpReason: "LEASE_ENDED" };
}

/** One free renewal of the listing (another free_listing_days). */
export function renewListing(s: SlotState, now: Date, settings: Pick<BillingSettings, "free_listing_days" | "free_listing_renewals">): SlotState {
  if (s.status !== "IN_USE" || !s.listingEndsAt) throw new Error("FREE_USED_UP");
  if (s.listingRenewalsUsed >= settings.free_listing_renewals) throw new Error("FREE_USED_UP");
  const from = Math.max(now.getTime(), s.listingEndsAt.getTime());
  return { ...s, listingEndsAt: new Date(from + settings.free_listing_days * 86_400_000), listingRenewalsUsed: s.listingRenewalsUsed + 1 };
}

/**
 * Daily check: PG free months over, or the free listing ended with no renewal left and no tenant.
 * Returns the new state (unchanged when nothing is due).
 */
export function dailyCheck(s: SlotState, now: Date, settings: Pick<BillingSettings, "free_pg_months" | "free_listing_renewals">): SlotState {
  if (s.status !== "IN_USE" || !s.startedAt) return s;
  if (s.kind === "PG_BEDS") {
    const end = new Date(s.startedAt);
    end.setUTCMonth(end.getUTCMonth() + settings.free_pg_months);
    if (now >= end) return { ...s, status: "USED_UP", usedUpAt: now, usedUpReason: "PG_MONTHS_ENDED" };
    return s;
  }
  if (!s.firstLeaseId && s.listingEndsAt && now > s.listingEndsAt && s.listingRenewalsUsed >= settings.free_listing_renewals) {
    return { ...s, status: "USED_UP", usedUpAt: now, usedUpReason: "LISTING_ENDED" };
  }
  return s;
}

/** Is the free listing visible now (UNIT: inside its 90 day window or a tenant lives there; PG: inside its free months)? */
export function listingLive(s: SlotState, now: Date): boolean {
  if (s.status !== "IN_USE") return false;
  if (!s.listingEndsAt) return true; // not approved yet
  return s.kind === "PG_BEDS" || !!s.firstLeaseId || now <= s.listingEndsAt;
}
