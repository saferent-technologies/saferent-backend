import { describe, expect, it } from "vitest";
import { anonymisedUser, deletionBlocker, maskedPhone } from "../src/lib/accountDeletion";
import { inSendWindow, msisdn } from "../src/lib/messagingRules";

const none = { activeLeases: 0, pendingBillingOrders: 0, pendingTopups: 0, pendingRentRequests: 0, pendingRefunds: 0 };

describe("account deletion blockers", () => {
  it("refuses with an active lease, a pending payment, a rent request or a refund", () => {
    expect(deletionBlocker("LANDLORD", false, { ...none, activeLeases: 1 })).toEqual({ code: "ACTIVE_LEASE", message: "You have an active lease. End it before deleting your account." });
    expect(deletionBlocker("TENANT", false, { ...none, pendingBillingOrders: 1 })?.message).toBe("You have a pending payment. Wait for it to finish, then try again.");
    expect(deletionBlocker("TENANT", false, { ...none, pendingTopups: 2 })?.code).toBe("PENDING_PAYMENT");
    expect(deletionBlocker("TENANT", false, { ...none, pendingRentRequests: 1 })?.code).toBe("PENDING_RENT_REQUEST");
    expect(deletionBlocker("LANDLORD", false, { ...none, pendingRefunds: 1 })?.code).toBe("PENDING_REFUND");
  });
  it("allows customers with nothing open; never staff or the founder", () => {
    expect(deletionBlocker("LANDLORD", false, none)).toBeNull();
    expect(deletionBlocker("PROPERTY_AGENT", false, none)).toBeNull();
    expect(deletionBlocker("ADMIN", false, none)?.code).toBe("STAFF_ACCOUNT");
    expect(deletionBlocker("LANDLORD", true, none)?.code).toBe("STAFF_ACCOUNT");
  });
  it("anonymises every personal field of the user row", () => {
    const now = new Date("2026-12-07T10:00:00Z");
    const u = anonymisedUser("u1", now);
    expect(u).toMatchObject({ firebaseUid: "deleted:u1", fullName: "Deleted user", email: null, phoneNumber: null, profileImage: null, dateOfBirth: null, city: null, areaLatitude: null, accountStatus: "DELETED", deletedPhoneHash: null });
    expect(JSON.stringify(u)).not.toMatch(/\+91|@/);
  });
  it("masks the phone of a closed request", () => {
    expect(maskedPhone("+919876543210")).toBe("******3210");
  });
});

describe("messages outside the app", () => {
  it("only Indian mobiles, in the 10:00 to 20:00 IST window", () => {
    expect(msisdn("+91 98765 43210")).toBe("919876543210");
    expect(msisdn("12345")).toBeNull();
    expect(inSendWindow(new Date("2026-12-07T05:00:00Z"))).toBe(true); // 10:30 IST
    expect(inSendWindow(new Date("2026-12-07T15:00:00Z"))).toBe(false); // 20:30 IST
    expect(inSendWindow(new Date("2026-12-07T03:00:00Z"))).toBe(false); // 08:30 IST
  });
});
