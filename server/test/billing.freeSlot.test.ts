import { describe, expect, it } from "vitest";
import { DEFAULT_BILLING_SETTINGS as S } from "../src/lib/billing/catalog";
import { canClaim, claim, dailyCheck, identityKeyFor, listingLive, onLeaseEnded, onLeaseStarted, onListingApproved, onPropertyDeleted, renewListing } from "../src/lib/billing/freeSlot";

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
