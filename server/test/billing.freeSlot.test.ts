import { describe, expect, it } from "vitest";
import { DEFAULT_BILLING_SETTINGS as S } from "../src/lib/billing/catalog";
import { backfillSlot, canClaim, claim, claimOnCreate, dailyCheck, identityKeyFor, listingLive, onLeaseEnded, onLeaseStarted, onListingApproved, onPropertyDeleted, renewListing } from "../src/lib/billing/freeSlot";

const now = new Date("2026-12-05T06:00:00Z");
const day = (n: number) => new Date(now.getTime() + n * 86_400_000);

describe("free slot lifecycle", () => {
  it("first property takes the slot; a second property can't", () => {
    const s = claim(null, "p1", "UNIT");
    expect(s).toMatchObject({ status: "IN_USE", propertyId: "p1", kind: "UNIT" });
    expect(canClaim(s, "p1")).toBe(true);
    expect(canClaim(s, "p2")).toBe(false);
    expect(() => claim(s, "p2", "UNIT")).toThrow("FREE_USED_UP");
  });
  it("deleting the free property before a tenant gives the chance back", () => {
    const s = claim(null, "p1", "UNIT");
    const back = onPropertyDeleted(s, "p1", false);
    expect(back.status).toBe("AVAILABLE");
    expect(canClaim(back, "p2")).toBe(true);
    const withLease = onLeaseStarted(s, "l1").slot;
    expect(onPropertyDeleted(withLease, "p1", true).status).toBe("IN_USE");
  });
  it("only the first tenancy is covered; it's used up when that tenant leaves", () => {
    let s = claim(null, "p1", "UNIT");
    const first = onLeaseStarted(s, "l1");
    expect(first.covered).toBe(true);
    s = first.slot;
    expect(onLeaseStarted(s, "l2").covered).toBe(false);
    expect(onLeaseEnded(s, "l2", now).status).toBe("IN_USE");
    const done = onLeaseEnded(s, "l1", now);
    expect(done).toMatchObject({ status: "USED_UP", usedUpReason: "LEASE_ENDED" });
    expect(canClaim(done, "p2")).toBe(false);
  });
  it("PG: free beds for 6 months from the first approval", () => {
    let s = claim(null, "pg", "PG_BEDS");
    s = onListingApproved(s, now, S);
    expect(dailyCheck(s, day(150), S).status).toBe("IN_USE");
    expect(dailyCheck(s, day(185), S)).toMatchObject({ status: "USED_UP", usedUpReason: "PG_MONTHS_ENDED" });
  });
  it("free listing: 90 days, one free renewal, then used up (unless a tenant moved in)", () => {
    let s = onListingApproved(claim(null, "p1", "UNIT"), now, S);
    expect(listingLive(s, day(89))).toBe(true);
    expect(listingLive(s, day(91))).toBe(false);
    s = renewListing(s, day(91), S);
    expect(listingLive(s, day(150))).toBe(true);
    expect(() => renewListing(s, day(182), S)).toThrow("FREE_USED_UP");
    expect(dailyCheck(s, day(200), S)).toMatchObject({ status: "USED_UP", usedUpReason: "LISTING_ENDED" });
    const leased = onLeaseStarted(s, "l1").slot;
    expect(dailyCheck(leased, day(200), S).status).toBe("IN_USE");
  });
  it("staff reset lets the person claim again", () => {
    const used = onLeaseEnded(onLeaseStarted(claim(null, "p1", "UNIT"), "l1").slot, "l1", now);
    expect(canClaim({ ...used, status: "RESET" }, "p9")).toBe(true);
  });
  it("identity key: same KYC identity on another account gives the same key", () => {
    const a = identityKeyFor("secret", { pan: "abcde1234f", phone: "+919876543210" });
    const b = identityKeyFor("secret", { pan: "ABCDE1234F", phone: "+919999999999" });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(identityKeyFor("secret", { phone: "+91 98765 43210" })).toBe(identityKeyFor("secret", { phone: "+919876543210" }));
  });
});

describe("existing landlords (one time backfill)", () => {
  const lease = (id: string, status: "ACTIVE" | "ENDED" | "TERMINATED", start: number, end: number | null = null) => ({ id, status, startDate: day(start), endedAt: end == null ? null : day(end) });
  it("oldest property with no tenancy takes the slot; a live listing starts its free days now", () => {
    expect(backfillSlot({ propertyId: "old", kind: "UNIT", leases: [], listed: false, now }, S)).toMatchObject({ status: "IN_USE", propertyId: "old", kind: "UNIT", startedAt: null, firstLeaseId: null });
    const listed = backfillSlot({ propertyId: "old", kind: "UNIT", leases: [], listed: true, now }, S);
    expect(listed.startedAt).toEqual(now);
    expect(listed.listingEndsAt).toEqual(day(S.free_listing_days));
  });
  it("a running tenancy becomes the free tenancy", () => {
    expect(backfillSlot({ propertyId: "old", kind: "UNIT", leases: [lease("l1", "ACTIVE", -200)], listed: true, now }, S)).toMatchObject({ status: "IN_USE", firstLeaseId: "l1" });
  });
  it("a tenancy that already ended means the free chance is used up", () => {
    const s = backfillSlot({ propertyId: "old", kind: "UNIT", leases: [lease("l2", "ACTIVE", -30), lease("l1", "ENDED", -400, -40)], listed: true, now }, S);
    expect(s).toMatchObject({ status: "USED_UP", usedUpReason: "LEASE_ENDED", firstLeaseId: "l1", propertyId: "old" });
    expect(s.usedUpAt).toEqual(day(-40));
    expect(backfillSlot({ propertyId: "pg", kind: "PG_BEDS", leases: [lease("l1", "TERMINATED", -100, -10)], listed: false, now }, S).status).toBe("USED_UP");
  });
  it("PG properties get the PG beds slot", () => {
    expect(backfillSlot({ propertyId: "pg", kind: "PG_BEDS", leases: [], listed: false, now }, S).kind).toBe("PG_BEDS");
  });
});

describe("first property claims the slot right away", () => {
  it("only property, no plan → IN_USE", () => {
    expect(claimOnCreate({ current: null, propertyId: "p1", kind: "UNIT", coveredByPlan: false, otherProperties: 0 })).toMatchObject({ status: "IN_USE", propertyId: "p1" });
    expect(claimOnCreate({ current: { ...claim(null, "x", "UNIT"), status: "AVAILABLE", propertyId: null }, propertyId: "p1", kind: "PG_BEDS", coveredByPlan: false, otherProperties: 0 })).toMatchObject({ status: "IN_USE", kind: "PG_BEDS" });
  });
  it("not when a plan covers it, another property exists, or the slot is in use / used up", () => {
    expect(claimOnCreate({ current: null, propertyId: "p1", kind: "UNIT", coveredByPlan: true, otherProperties: 0 })).toBeNull();
    expect(claimOnCreate({ current: null, propertyId: "p2", kind: "UNIT", coveredByPlan: false, otherProperties: 1 })).toBeNull();
    expect(claimOnCreate({ current: claim(null, "p1", "UNIT"), propertyId: "p2", kind: "UNIT", coveredByPlan: false, otherProperties: 0 })).toBeNull();
    expect(claimOnCreate({ current: { ...claim(null, "p1", "UNIT"), status: "USED_UP" }, propertyId: "p2", kind: "UNIT", coveredByPlan: false, otherProperties: 0 })).toBeNull();
  });
});
