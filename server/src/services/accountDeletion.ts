import { Prisma } from "@prisma/client";
import { anonymisedUser, deletionBlocker, type Blocker } from "../lib/accountDeletion";
import { writeAuditLog } from "../lib/audit";
import { adminAuth } from "../lib/firebaseAdmin";
import { prisma } from "../lib/prisma";
import { removeStoredFile } from "../lib/uploads";
import { deleteHomeAlertFor } from "../controllers/homeAlerts.controller";
import { shredTenantDocuments } from "../controllers/idVault.controller";

/*
 * DELETE /api/v1/me (and staff completing a public deletion request).
 * Removes or anonymises personal data: name, phone, email, photos, ID documents and KYC files, addresses,
 * emergency contacts, FCM tokens, sessions, notifications, home alerts. Listings are archived (hidden),
 * plans stop at their end date. Kept, without extra personal fields, because the law needs them:
 * payments, invoices (billed name and GSTIN as issued), GST records, consent records and signed leases.
 * The audit entry has internal ids only.
 */

export class DeletionBlocked extends Error {
  constructor(public readonly blocker: Blocker) {
    super(blocker.message);
  }
}

export async function deletionBlockerFor(userId: string, now = new Date()): Promise<Blocker | null> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true, isFounder: true } });
  const [activeLeases, pendingBillingOrders, pendingTopups, pendingRentRequests, pendingRefunds] = await Promise.all([
    prisma.lease.count({ where: { status: "ACTIVE", OR: [{ tenantId: userId }, { landlordId: userId }] } }),
    prisma.billingOrder.count({ where: { userId, status: "CREATED", gatewayOrderId: { not: null }, expiresAt: { gt: now } } }),
    prisma.walletTopup.count({ where: { userId, status: { in: ["CREATED", "PENDING"] }, createdAt: { gt: new Date(now.getTime() - 60 * 60_000) } } }),
    prisma.rentPaymentRequest.count({ where: { status: "PENDING", OR: [{ tenantId: userId }, { landlordId: userId }] } }),
    prisma.billingRefund.count({ where: { status: "PENDING", payment: { order: { userId } } } }),
  ]);
  return deletionBlocker(user.role, user.isFounder, { activeLeases, pendingBillingOrders, pendingTopups, pendingRentRequests, pendingRefunds });
}

/** Erases the account. Throws DeletionBlocked when something must be closed first. */
export async function eraseAccount(userId: string, opts: { by: "SELF" | "STAFF"; staffId?: string; ip?: string | null; userAgent?: string | null }, now = new Date()) {
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { landlordProfile: { select: { selfiePath: true } } } });
  if (!user) throw new Error("NOT_FOUND");
  if (user.accountStatus === "DELETED") return { deleted: true as const, already: true };
  const blocker = await deletionBlockerFor(userId, now);
  if (blocker) throw new DeletionBlocked(blocker);

  const uid = user.firebaseUid;
  const kyc = await prisma.identityVerification.findMany({ where: { userId }, select: { photoPath: true, frontPath: true, backPath: true } });
  const files = [user.profileImage, user.landlordProfile?.selfiePath, ...kyc.flatMap((k) => [k.photoPath, k.frontPath, k.backPath])].filter((f): f is string => !!f && !/^https?:/i.test(f));

  const archived = await prisma.$transaction(
    async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { ...anonymisedUser(userId, now), deletedSnapshot: Prisma.DbNull, ...(opts.by === "STAFF" && opts.staffId ? { deletedById: opts.staffId, deletionReason: "Deleted on the user's request" } : {}) } });
      await tx.landlordProfile.updateMany({
        where: { userId },
        data: { businessName: null, address: null, pincode: null, pan: null, selfiePath: null, alternatePhone: null, emergencyContactName: null, emergencyContactPhone: null, emergencyContactRelation: null, billingGstin: null },
      });
      await tx.tenantProfile.updateMany({ where: { userId }, data: { occupation: null, employer: null, emergencyContactName: null, emergencyContactPhone: null } });
      await tx.agentProfile.updateMany({ where: { userId }, data: { agencyName: null, licenseNumber: null } });
      await tx.serviceProviderProfile.updateMany({ where: { userId }, data: { businessName: null } });
      await tx.identityVerification.updateMany({
        where: { userId },
        data: { name: null, dob: null, gender: null, aadhaarLast4: null, city: null, state: null, pincode: null, photoPath: null, documentNumberEnc: null, documentLast4: null, frontPath: null, backPath: null, fileMeta: Prisma.DbNull },
      });
      await tx.tenantRentalDetails.updateMany({ where: { tenantId: userId }, data: { companyName: null, petDetails: null, referencesEnc: null } });
      await tx.userDevice.deleteMany({ where: { userUid: uid } });
      await tx.authSession.deleteMany({ where: { userId } });
      await tx.notification.deleteMany({ where: { userId } });
      await tx.tenantInvitation.deleteMany({ where: { landlordId: userId, status: "PENDING" } });
      // Unpublish: listings are archived and hidden from search.
      const props = await tx.property.updateMany({ where: { ownerId: userId, activeStatus: { not: "ARCHIVED" } }, data: { activeStatus: "ARCHIVED", billingHidden: true } });
      // Plans stop at their end date; nothing renews.
      await tx.billingSubscription.updateMany({ where: { userId, status: { in: ["ACTIVE", "GRACE"] } }, data: { autoRenew: false, cancelAtPeriodEnd: true } });
      // Security log rows keep the user id but not the email address.
      await tx.auditLog.updateMany({ where: { userId }, data: { email: null, firebaseUid: null } });
      return props.count;
    },
    { timeout: 30_000 },
  );

  await shredTenantDocuments(userId, opts.staffId ?? userId);
  await deleteHomeAlertFor(userId);
  for (const f of files) await removeStoredFile(f).catch(() => undefined);
  // Firebase sign-in account (phone / email): deleted, so the person can't sign in to this account again.
  let firebase: "deleted" | "missing" | "failed" = "deleted";
  try {
    await adminAuth.deleteUser(uid);
  } catch (e) {
    firebase = (e as { code?: string }).code === "auth/user-not-found" ? "missing" : "failed";
  }
  await writeAuditLog({ action: "account.erased", outcome: "success", userId, metadata: { by: opts.by, staffId: opts.staffId ?? null, archivedProperties: archived, firebase }, ip: opts.ip ?? null, userAgent: opts.userAgent ?? null });
  console.info("[account] erased", { userId, by: opts.by, firebase });
  return { deleted: true as const, already: false };
}
