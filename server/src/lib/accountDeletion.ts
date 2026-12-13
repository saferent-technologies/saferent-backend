/*
 * Self service account deletion (Apple and Google require it): what blocks it and how the user row is
 * anonymised. Pure; the service (services/accountDeletion.ts) loads the counts and writes.
 */

export interface DeletionCounts {
  activeLeases: number;
  pendingBillingOrders: number;
  pendingTopups: number;
  pendingRentRequests: number;
  pendingRefunds: number;
}

export interface Blocker {
  code: "ACTIVE_LEASE" | "PENDING_PAYMENT" | "PENDING_RENT_REQUEST" | "PENDING_REFUND" | "STAFF_ACCOUNT";
  message: string;
}

/** Roles that can delete their own account (staff accounts are removed by a Super Admin). */
export const SELF_DELETE_ROLES = ["LANDLORD", "TENANT", "PROPERTY_AGENT", "SERVICE_PROVIDER"];

/** First thing that must be closed before the account can go (null = nothing blocks). */
export function deletionBlocker(role: string, isFounder: boolean, c: DeletionCounts): Blocker | null {
  if (isFounder || !SELF_DELETE_ROLES.includes(role)) return { code: "STAFF_ACCOUNT", message: "Staff accounts can't be deleted from the app. Ask a Super Admin." };
  if (c.activeLeases) return { code: "ACTIVE_LEASE", message: c.activeLeases === 1 ? "You have an active lease. End it before deleting your account." : `You have ${c.activeLeases} active leases. End them before deleting your account.` };
  if (c.pendingBillingOrders || c.pendingTopups) return { code: "PENDING_PAYMENT", message: "You have a pending payment. Wait for it to finish, then try again." };
  if (c.pendingRentRequests) return { code: "PENDING_RENT_REQUEST", message: "You have a rent payment request waiting for a reply. Close it before deleting your account." };
  if (c.pendingRefunds) return { code: "PENDING_REFUND", message: "You have a refund in progress. Try again after it reaches your account." };
  return null;
}

/** The user row after deletion: no name, phone, email, photo, birth date or location. */
export function anonymisedUser(userId: string, now: Date) {
  return {
    firebaseUid: `deleted:${userId}`,
    fullName: "Deleted user",
    email: null,
    pendingEmail: null,
    phoneNumber: null,
    profileImage: null,
    gender: null,
    dateOfBirth: null,
    city: null,
    state: null,
    safeRentId: null,
    areaLatitude: null,
    areaLongitude: null,
    areaLocality: null,
    areaCity: null,
    areaState: null,
    areaPincode: null,
    areaRole: null,
    areaUpdatedAt: null,
    accountStatus: "DELETED" as const,
    deletedAt: now,
    deletedById: userId,
    deletionReason: "Deleted by the user",
    deletedPhoneHash: null,
    statusReason: null,
    statusChangedAt: now,
    emailVerified: false,
    phoneVerified: false,
    supportSeenAt: null,
  };
}

/** Phone for a deletion request after it is closed: last 4 digits only. */
export const maskedPhone = (phone: string) => `******${phone.replace(/\D/g, "").slice(-4)}`;
