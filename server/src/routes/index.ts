import { Router } from "express";
import * as account from "../controllers/account.controller";
import * as admin from "../controllers/admin.controller";
import * as auth from "../controllers/auth.controller";
import * as finance from "../controllers/finance.controller";
import * as insights from "../controllers/insights.controller";
import * as ops from "../controllers/operations.controller";
import * as tenantReq from "../controllers/tenantRequests.controller";
import * as announcements from "../controllers/announcements.controller";
import * as idVault from "../controllers/idVault.controller";
import * as homeAlerts from "../controllers/homeAlerts.controller";
import * as userArea from "../controllers/userArea.controller";
import * as badges from "../controllers/badges.controller";
import * as profile from "../controllers/profile.controller";
import * as ownerDetails from "../controllers/ownerDetails.controller";
import * as assignments from "../controllers/properties.controller";
import * as rentals from "../controllers/rentals.controller";
import * as rent from "../controllers/rent.controller";
import * as rentDues from "../controllers/rentDues.controller";
import * as leaseDates from "../controllers/leaseDates.controller";
import * as payReq from "../controllers/paymentRequests.controller";
import * as invitations from "../controllers/invitations.controller";
import * as reviews from "../controllers/reviews.controller";
import * as referrals from "../controllers/referrals.controller";
import * as leaseExit from "../controllers/leaseExit.controller";
import * as pan from "../controllers/pan.controller";
import * as kyc from "../controllers/kyc.controller";
import * as identityDocs from "../controllers/identityDocs.controller";
import * as kycAdmin from "../controllers/kycAdmin.controller";
import * as appCfg from "../controllers/appConfig.controller";
import * as consents from "../controllers/consents.controller";
import * as demographicsCtl from "../controllers/demographics.controller";
import * as payments from "../controllers/payments.controller";
import * as billing from "../controllers/billing.controller";
import * as billingAdmin from "../controllers/billingAdmin.controller";
import { byLeaseParam, requireAccountFeature, requireFeature, requireTenancy, requireUnits } from "../services/billing/enforce";
import * as documents from "../controllers/documents.controller";
import * as roles from "../controllers/roles.controller";
import * as userOverview from "../controllers/userOverview.controller";
import * as users from "../controllers/users.controller";
import * as tenantLookup from "../controllers/tenantLookup.controller";
import { uploadAnnouncementImage, uploadCouponImage, uploadVaultPages, uploadAvatar, uploadDocument, uploadImages, uploadPaymentProof, uploadSelfie, uploadVideo, uploadMaintenanceMedia } from "../lib/uploads";
import { verifyAppCheck } from "../middleware/appCheck";
import { authenticate, authenticateAllowBlocked, loadUser, protect as p, requireAnyPermission } from "../middleware/auth";
import * as browse from "../properties/controllers/browse.controller";
import * as videos from "../properties/controllers/videos.controller";
import * as inventory from "../properties/controllers/inventory.controller";
import * as safety from "../properties/controllers/safety.controller";
import * as compliance from "../properties/controllers/compliance.controller";
import * as society from "../properties/controllers/society.controller";
import * as smart from "../properties/controllers/smart.controller";
import * as visitBooking from "../properties/controllers/visitBooking.controller";
import { MAX_PHOTOS_PER_ITEM } from "../lib/inventory";
import * as publicSite from "../properties/controllers/public.controller";
import * as appAssets from "../controllers/appAssets.controller";
import * as details from "../properties/controllers/details.controller";
import * as inspections from "../properties/controllers/inspection.controller";
import * as media from "../properties/controllers/media.controller";
import * as pc from "../properties/controllers/property.controller";
import * as revisions from "../properties/controllers/revision.controller";
import * as geo from "../properties/controllers/geo.controller";
import * as rooms from "../properties/controllers/room.controller";
import * as units from "../properties/controllers/unit.controller";
import { writeLimit } from "../middleware/writeLimit";
import { publicLimit } from "../middleware/publicLimit";
import * as accountDeletion from "../controllers/accountDeletion.controller";

/**
 * SafeRent API. Every business route is wrapped in `p(...)`:
 *   App Check → Firebase ID token → active SafeRent account → verified session → permission(s)
 * Resource-level scope (own / assigned / all) is then applied inside each handler.
 * Express 5 forwards errors from async handlers to the error middleware automatically.
 */
export const api = Router();

api.get("/health", (_req, res) => {
  res.json({ ok: true });
});

/* ─── Public website (no login): published listings and their approved photos, read-only ─── */
const publicReads = publicLimit(120, 60_000);
const publicPhotos = publicLimit(600, 60_000);
api.get("/public/locations", verifyAppCheck, publicReads, browse.locationSuggestions);
api.get("/public/listings", verifyAppCheck, publicReads, publicSite.listPublicListings);
api.get("/public/listings/:propertyId", verifyAppCheck, publicReads, publicSite.getPublicListing);
api.get("/public/images/:imageId", publicPhotos, publicSite.getPublicImage);
api.get("/public/kyc-tutorials/:id/file", publicPhotos, kycAdmin.tutorialFile);
api.get("/public/videos/:videoId", publicPhotos, videos.getPublicVideo);
api.get("/public/videos/:videoId/thumbnail", publicPhotos, videos.getPublicVideoThumbnail);
api.post("/public/account-deletion-requests", publicLimit(10, 60 * 60_000), accountDeletion.publicRequest);

/* ─── App configuration (public, no login): what the Android app needs before / without signing in ─── */
api.get("/app/config", verifyAppCheck, appCfg.getPublicConfig);
api.get("/app/config/version", verifyAppCheck, appCfg.getPublicConfigVersion);
api.get("/app/config/check-update", verifyAppCheck, appCfg.checkUpdate);
// Files uploaded for the splash / onboarding (public: shown before sign-in).
api.get("/app/assets/:file", publicLimit(600, 60_000), appAssets.serveAppAsset);

/* ─── Auth (login flows) ─── */
const signedIn = [verifyAppCheck, authenticate];
const account_ = [...signedIn, loadUser];
api.post("/auth/password-reset", verifyAppCheck, auth.requestPasswordReset);
api.post("/auth/logout", verifyAppCheck, authenticateAllowBlocked, auth.logout);
api.get("/auth/me", signedIn, auth.me);
api.put("/devices/fcm-token", signedIn, auth.updateFcmToken);
api.get("/admin/users/:uid/consents", p("consents.view"), consents.adminUserConsents);
api.post("/auth/phone/complete", signedIn, auth.completePhoneLogin);
api.post("/auth/register", signedIn, auth.register);
api.post("/auth/email-otp/request", account_, auth.requestEmailOtp);
api.post("/auth/email-otp/verify", account_, auth.verifyEmailOtp);
api.post("/auth/session/rebind", account_, auth.rebindSession);

/* ─── Own account ─── */
api.get("/profile", p("profile.manage"), profile.getProfile);
api.put("/profile", p("profile.manage"), profile.updateProfile);
// Owner contact details (landlords): alternate number, address, language, contact method, emergency contact.
api.get("/landlord/owner-details", p(), ownerDetails.getOwnerDetails);
api.put("/landlord/owner-details", p(), ownerDetails.putOwnerDetails);
// User profile screen (after OTP): one call for first-time users (creates the account) and existing users
// (updates it); also records the Terms / Privacy / WhatsApp consents sent with it.
api.post("/userProfile", verifyAppCheck, authenticate, demographicsCtl.demographics);
api.put("/userProfile", verifyAppCheck, authenticate, demographicsCtl.demographics);
api.post("/profile/image", p("profile.manage"), uploadAvatar, profile.uploadProfileImage);
api.get("/profile/image/:userId", p(), profile.getProfileImage);
api.get("/profile/pan", p("profile.manage"), pan.getMyPan);
api.put("/profile/pan", p("profile.manage"), pan.updateMyPan);
api.get("/me/activity", p(), admin.recentActivity);
api.get("/me/roles", p(), users.myRoles);
api.post("/me/roles", p(), users.addMyRole);
api.delete("/me/roles/:role", p(), users.removeMyRole);
api.post("/account/password", p(), account.changePassword);
api.post("/account/email", p(), account.requestEmailChange);
api.post("/account/phone/sync", p(), account.syncPhoneNumber);
api.get("/dashboard", p("dashboard.view"), insights.dashboard);
api.get("/notifications", p("notifications.view"), ops.listNotifications);
api.post("/notifications/read", p("notifications.view"), ops.markNotificationsRead);

/* ─── Users, roles & permissions ─── */
// Finance / support roles can look users up too; what they see per user depends on their permissions.
api.get("/users", p(), requireAnyPermission("users.view", "payments.view", "rent.view", "wallet.adjust", "support.manage"), users.listUsers);
// ?phone= / ?safeRentId= → landlord finds a tenant to invite; ?role=&q= → staff pick lists (permissions checked inside).
api.get("/users/lookup", p(), users.lookupUsers);
api.get("/tenants/report", p(), tenantLookup.tenantReport);
api.post("/users", p("users.manage"), users.createUser);
api.get("/users/:id/overview", p(), requireAnyPermission("users.view", "payments.view", "rent.view", "wallet.adjust", "support.manage"), userOverview.userOverview);
api.get("/users/:id", p(), requireAnyPermission("users.view", "payments.view", "rent.view", "wallet.adjust", "support.manage"), users.getUser);
api.patch("/users/:id", p("users.manage"), users.updateUser);
api.post("/users/:id/status", p("users.deactivate"), users.setUserStatus);
api.delete("/users/:id", p("users.delete"), users.deleteUser);
api.post("/users/:id/restore", p("users.delete"), users.restoreUser);
// Account deletion: self service (Apple / Google requirement) and the public request form.
api.delete("/me", p(), accountDeletion.deleteMe);
api.get("/me/deletion-check", p(), accountDeletion.deletionCheck);
api.get("/admin/account-deletion-requests", p("users.delete"), accountDeletion.adminList);
api.patch("/admin/account-deletion-requests/:id", p("users.delete"), accountDeletion.adminUpdate);
api.post("/admin/account-deletion-requests/:id/complete", p("users.delete"), accountDeletion.adminComplete);
api.post("/users/:id/revoke-sessions", p("users.manage"), users.revokeSessions);
api.post("/users/:id/reset-profile", p("users.manage"), users.resetProfile);
api.post("/users/:id/role", p("roles.manage"), users.assignRole);
api.post("/users/:id/roles", p("users.manage"), users.addUserRole);
api.delete("/users/:id/roles/:role", p("users.manage"), users.removeUserRole);
api.put("/users/:id/permissions", p("roles.manage"), users.setUserPermissions);
api.get("/users/:id/activity", p("users.view"), users.userActivity);
api.get("/roles", p(), requireAnyPermission("users.view", "roles.manage"), roles.listRoles);
api.put("/roles/:role/permissions", p("roles.manage"), roles.setRolePermissions);
api.post("/roles/:role/reset", p("roles.manage"), roles.resetRole);

/* ─── Property catalog (shared by Android, iOS and the Admin Panel) ─── */
/* Device location → address (Google Maps; key stays on the server). Used by the add-property address step. */
api.get("/geo/reverse", p("properties.create"), geo.reverseGeocode);
api.get("/property-types", p(), pc.listPropertyTypes);
api.get("/property-types/manage", p("property_types.manage"), pc.listManagedPropertyTypes);
api.patch("/property-types/:typeKey", p("property_types.manage"), pc.setPropertyTypeEnabled);
api.get("/amenities", p(), pc.listAmenities);
api.get("/settings/completeness-weights", p("settings.manage"), pc.getCompletenessWeights);
api.put("/settings/completeness-weights", p("settings.manage"), pc.putCompletenessWeights);

/* ─── Tenant search & listing pages ─── */
api.get("/browse/locations", p("properties.browse"), browse.locationSuggestions);
api.get("/browse", p("properties.browse"), browse.browseProperties);
api.get("/browse/:propertyId", p("properties.browse"), browse.browseProperty);
api.post("/browse/:propertyId/apply", p("applications.create"), rentals.applyForProperty);
api.post("/browse/:propertyId/enquire", p("enquiries.create"), ops.createEnquiry);

/* ─── Properties (scope: landlord = own, manager / agent = assigned, staff = all) ─── */
const write = writeLimit;
api.get("/properties/summary", p("properties.view"), pc.propertySummaryStats);
api.get("/properties/review-queue", p(), requireAnyPermission("listings.approve", "documents.verify"), pc.reviewQueue);
api.post("/properties", p("properties.create"), write, pc.createProperty);
api.get("/properties", p("properties.view"), pc.listProperties);
api.get("/properties/:propertyId", p("properties.view"), pc.getProperty);
api.patch("/properties/:propertyId", p("properties.manage"), write, pc.updateProperty);
api.delete("/properties/:propertyId", p("properties.manage"), write, pc.archiveProperty);
api.get("/properties/:propertyId/completeness", p("properties.view"), pc.getCompleteness);
api.post("/properties/:propertyId/submit", p("properties.manage"), requireFeature("listing"), write, pc.submitProperty);
/* Change requests for approved / live listings (edits wait for SafeRent before going live). */
api.post("/properties/:propertyId/revision/submit", p("properties.manage"), requireFeature("listing"), write, revisions.submitRevision);
api.delete("/properties/:propertyId/revision", p("properties.manage"), write, revisions.discardRevision);
api.get("/admin/property-revisions", p("listings.approve"), revisions.listRevisions);
api.get("/admin/property-revisions/:revisionId", p("listings.approve"), revisions.getRevision);
api.post("/admin/property-revisions/:revisionId/review", p("listings.approve"), write, revisions.reviewRevision);
api.get("/properties/:propertyId/possible-duplicates", p("listings.approve"), pc.possibleDuplicates);
api.post("/properties/:propertyId/review", p("listings.approve"), write, pc.reviewProperty);
api.post("/properties/:propertyId/publish", p(), requireAnyPermission("properties.manage", "listings.approve"), requireFeature("listing"), write, pc.publishProperty);
api.post("/properties/:propertyId/unpublish", p(), requireAnyPermission("properties.manage", "listings.approve"), write, pc.unpublishProperty);
api.post("/properties/:propertyId/status", p(), requireAnyPermission("properties.manage", "listings.approve"), write, pc.changeStatus);
api.post("/properties/:propertyId/transfer-ownership", p("properties.manage", "users.manage"), write, pc.transferOwnership);
api.get("/properties/:propertyId/status-history", p("properties.view"), pc.statusHistory);
api.get("/properties/:propertyId/audit", p("properties.view"), pc.auditHistory);

/* units (flats, villas, houses, duplexes, commercial spaces, plots) */
api.post("/properties/:propertyId/units", p("properties.manage"), requireUnits(() => 1), write, units.createUnit);
api.post("/properties/:propertyId/units/bulk", p("properties.manage"), requireUnits((req) => (Array.isArray(req.body?.units) ? req.body.units.length : 0)), write, units.createUnitsBulk);
api.get("/properties/:propertyId/units", p("properties.view"), units.listUnits);
api.get("/properties/:propertyId/units/:unitId", p("properties.view"), units.getUnit);
api.patch("/properties/:propertyId/units/:unitId", p("properties.manage"), write, units.updateUnit);
api.delete("/properties/:propertyId/units/:unitId", p("properties.manage"), write, units.archiveUnit);
api.put("/properties/:propertyId/units/:unitId/floors", p("properties.manage"), write, units.setDuplexFloors);
api.get("/properties/:propertyId/units/:unitId/utilities", p("properties.view"), details.getUtilities);
api.put("/properties/:propertyId/units/:unitId/utilities", p("properties.manage"), write, details.putUtilities);
api.get("/properties/:propertyId/units/:unitId/pricing", p("properties.view"), details.getPricing);
api.put("/properties/:propertyId/units/:unitId/pricing", p("properties.manage"), write, details.putPricing);

/* PG / hostel rooms and beds */
api.post("/properties/:propertyId/rooms", p("properties.manage"), write, rooms.createRoom);
api.get("/properties/:propertyId/rooms", p("properties.view"), rooms.listRooms);
api.patch("/properties/:propertyId/rooms/:roomId", p("properties.manage"), write, rooms.updateRoom);
api.post("/properties/:propertyId/rooms/:roomId/beds", p("properties.manage"), requireUnits(() => 1), write, rooms.createBed);
api.patch("/properties/:propertyId/rooms/:roomId/beds/:bedId", p("properties.manage"), write, rooms.updateBed);
api.post("/properties/:propertyId/rooms/:roomId/beds/:bedId/assign", p("properties.manage"), requireTenancy(), write, rooms.assignBed);
api.post("/properties/:propertyId/rooms/:roomId/beds/:bedId/release", p("properties.manage"), write, rooms.releaseBed);

/* utilities, policies, amenities, pricing */
api.get("/properties/:propertyId/utilities", p("properties.view"), details.getUtilities);
api.put("/properties/:propertyId/utilities", p("properties.manage"), write, details.putUtilities);
api.get("/properties/:propertyId/policies", p("properties.view"), details.getPolicies);
api.put("/properties/:propertyId/policies", p("properties.manage"), write, details.putPolicies);
api.put("/properties/:propertyId/amenities", p("properties.manage"), write, details.putAmenities);
api.get("/properties/:propertyId/pricing", p("properties.view"), details.getPricing);
api.put("/properties/:propertyId/pricing", p("properties.manage"), write, details.putPricing);

/* images & private documents */
api.post("/properties/:propertyId/images", p("properties.manage"), write, uploadImages("property-images"), media.uploadImages);
api.patch("/properties/:propertyId/images/:imageId", p("properties.manage"), write, media.updateImage);
api.delete("/properties/:propertyId/images/:imageId", p("properties.manage"), write, media.deleteImage);
// Video tours (MP4 ≤ 60 s, ≤ 40 MB; one per building / unit / room; moderated)
api.post("/properties/:propertyId/videos", p("properties.manage"), write, uploadVideo, videos.uploadVideo);
api.delete("/properties/:propertyId/videos/:videoId", p("properties.manage"), write, videos.deleteVideo);
api.get("/files/property-videos/:videoId", p(), videos.getVideoFile);
/* Smart features: inspection comparison, QR codes, smart rent reminders */
api.get("/leases/:leaseId/inspection-comparison", p(), smart.inspectionComparison);
api.get("/properties/:propertyId/qr", p("properties.view"), requireFeature("qr_codes"), smart.qrLinks);
api.get("/properties/:propertyId/qr.svg", p("properties.view"), requireFeature("qr_codes"), smart.qrImage);
api.get("/qr/resolve", p(), smart.resolveQr);
api.get("/rent/reminder-settings", p(), smart.getReminderSettings);
api.put("/rent/reminder-settings", p(), requireAccountFeature("auto_rent_reminders"), write, smart.putReminderSettings);
/* Society / association */
api.get("/properties/:propertyId/society", p("properties.view"), society.getSociety);
api.put("/properties/:propertyId/society", p("properties.manage"), requireFeature("society"), write, society.putSociety);
api.post("/properties/:propertyId/parking-slots", p("properties.manage"), requireFeature("society"), write, society.createSlot);
api.patch("/properties/:propertyId/parking-slots/:slotId", p("properties.manage"), requireFeature("society"), write, society.updateSlot);
api.delete("/properties/:propertyId/parking-slots/:slotId", p("properties.manage"), write, society.deleteSlot);
api.get("/leases/:leaseId/society", p(), society.leaseSociety);
api.put("/leases/:leaseId/society-approval", p(), requireFeature("society", byLeaseParam()), write, society.putSocietyApproval);
/* India compliance */
api.get("/properties/:propertyId/compliance", p("properties.view"), compliance.getCompliance);
api.put("/properties/:propertyId/compliance", p("properties.manage"), requireFeature("compliance"), write, compliance.putCompliance);
api.post("/properties/:propertyId/ownership-declaration", p("properties.manage"), write, compliance.declareOwnership);
api.get("/leases/:leaseId/compliance", p(), compliance.getLeaseCompliance);
api.put("/leases/:leaseId/compliance", p(), requireFeature("compliance", byLeaseParam()), write, compliance.putLeaseCompliance);
/* safety & emergency */
api.get("/properties/:propertyId/safety", p("properties.view"), safety.getSafety);
api.put("/properties/:propertyId/safety", p("properties.manage"), requireFeature("safety"), write, safety.putSafety);
api.get("/leases/:leaseId/emergency", p(), safety.leaseEmergency);
/* furniture & appliance register */
api.get("/properties/:propertyId/inventory", p(), inventory.listInventory);
api.post("/properties/:propertyId/inventory", p("properties.manage"), requireFeature("furniture_register"), write, inventory.createItem);
api.patch("/properties/:propertyId/inventory/:itemId", p("properties.manage"), requireFeature("furniture_register"), write, inventory.updateItem);
api.delete("/properties/:propertyId/inventory/:itemId", p("properties.manage"), write, inventory.deleteItem);
api.post("/properties/:propertyId/inventory/:itemId/photos", p("properties.manage"), requireFeature("furniture_register"), write, uploadImages("inventory-photos", MAX_PHOTOS_PER_ITEM), inventory.uploadItemPhotos);
api.delete("/properties/:propertyId/inventory/:itemId/photos/:photoId", p("properties.manage"), write, inventory.deleteItemPhoto);
api.post("/properties/:propertyId/inventory/:itemId/repairs", p("properties.manage"), requireFeature("furniture_register"), write, inventory.addRepair);
api.patch("/properties/:propertyId/inventory/:itemId/repairs/:repairId", p("properties.manage"), requireFeature("furniture_register"), write, inventory.updateRepair);
api.delete("/properties/:propertyId/inventory/:itemId/repairs/:repairId", p("properties.manage"), write, inventory.deleteRepair);
api.get("/files/inventory-photos/:photoId", p(), inventory.getItemPhoto);
api.get("/files/property-videos/:videoId/thumbnail", p(), videos.getVideoThumbnail);
api.get("/moderation/videos", p("listings.approve"), videos.listVideosForModeration);
api.post("/moderation/videos/:videoId", p("listings.approve"), videos.moderateVideo);
api.post("/properties/:propertyId/documents", p("properties.manage"), write, uploadDocument("property-documents"), documents.uploadDocument);
api.get("/properties/:propertyId/documents", p("properties.view"), documents.listDocuments);
// Ownership: owner type, sole / joint, shares, co-owners, authorized representative (private).
api.get("/properties/:propertyId/ownership", p("properties.view"), ownerDetails.getOwnership);
api.put("/properties/:propertyId/ownership", p("properties.manage"), write, ownerDetails.putOwnership);
api.patch("/documents/:docId", p("properties.manage"), write, documents.updateDocument);
api.post("/documents/:docId/replace", p("properties.manage"), write, uploadDocument("property-documents"), documents.replaceDocument);
api.get("/documents/:docId/versions", p("properties.manage"), documents.documentVersions);
api.post("/documents/:docId/archive", p("properties.manage"), write, documents.archiveDocument);
api.post("/documents/:docId/restore", p("properties.manage"), write, documents.restoreDocument);
api.get("/properties/:propertyId/document-requests", p("properties.manage"), documents.propertyDocumentRequests);
api.post("/document-requests/:id/respond", p("properties.manage"), documents.respondDocumentRequest);
/* Tenant: documents shared with me + requests (relationship checked from the active lease). */
api.get("/my/documents", p(), documents.myDocuments);
api.get("/my/document-requests", p(), documents.myDocumentRequests);
api.post("/leases/:id/document-requests", p("leases.view"), documents.requestDocument);
api.post("/document-requests/:id/cancel", p(), documents.cancelDocumentRequest);
api.post("/documents/:docId/verify", p("documents.verify"), write, media.verifyDocument);
api.get("/files/property-images/:imageId", p(), media.getImageFile);
api.get("/files/documents/:docId", p(), documents.getDocumentFile);
api.get("/files/maintenance-photos/:photoId", p("maintenance.view"), ops.getJobPhoto);

/* inspections & assignments */
api.post("/properties/:propertyId/inspections", p(), requireAnyPermission("inspections.manage", "properties.manage"), requireFeature("inspections"), write, inspections.createInspection);
api.get("/properties/:propertyId/inspections", p("properties.view"), inspections.listInspections);
api.patch("/properties/:propertyId/inspections/:inspectionId", p(), requireAnyPermission("inspections.manage", "properties.manage"), requireFeature("inspections"), write, inspections.updateInspection);
api.post("/properties/:propertyId/inspections/:inspectionId/acknowledge", p(), write, inspections.acknowledgeInspection);
api.post("/properties/:propertyId/assignments", p("assignments.manage"), write, assignments.addAssignment);
api.delete("/properties/:propertyId/assignments/:assignmentId", p("assignments.manage"), write, assignments.removeAssignment);

/* ─── Moderation ─── */
api.post("/moderation/images/:imageId", p("listings.approve"), media.moderateImage);
api.post("/fraud-reports", p("fraud.report"), ops.createFraudReport);
api.get("/fraud-reports", p("fraud.manage"), ops.listFraudReports);
api.patch("/fraud-reports/:id", p("fraud.manage"), ops.updateFraudReport);

/* ─── Rentals ─── */
api.get("/applications", p("applications.view"), rentals.listApplications);
api.post("/applications/:id/decision", p("applications.manage"), rentals.decideApplication);
api.post("/applications/:id/withdraw", p("applications.create"), rentals.withdrawApplication);
/* Tenant invitation links: landlord creates → tenant opens /invite/:token, signs in, accepts. */
api.post("/properties/:propertyId/invitations", p("leases.manage"), requireTenancy(), invitations.createInvitation);
api.get("/invitations", p("leases.manage"), invitations.listInvitations);
api.get("/invitations/mine", p(), invitations.myInvitations);
api.post("/invitations/:id/revoke", p("leases.manage"), invitations.revokeInvitation);
api.post("/invitations/:id/link", p("leases.manage"), invitations.renewInvitationLink);
api.get("/invitations/:id/tenant-details", p("leases.manage"), invitations.invitationTenantDetails);
api.get("/invitations/token/:token", p(), invitations.viewInvitation);
api.post("/invitations/token/:token/accept", p(), invitations.acceptInvitation);
api.post("/invitations/token/:token/reject", p(), invitations.rejectInvitation);
/* Referrals & promotional wallet. The link check is public (the /ref page runs before sign-up). */
api.get("/referrals/codes/:code", verifyAppCheck, referrals.checkCode);
api.get("/referrals/me", p(), referrals.myReferrals);
api.post("/referrals/codes/:kind/rotate", p(), referrals.rotateMyCode);
/* Payment gateway webhooks: no login — verified by the gateway's signature over the raw body. */
api.post("/webhooks/razorpay", payments.razorpayWebhook);
api.post("/billing/quote", p(), billing.quote);
api.post("/billing/checkout", p(), billing.checkout);
api.post("/billing/checkout/:id/verify", p(), billing.verify);
api.get("/billing/orders/:id", p(), billing.orderStatus);
api.get("/billing/me", p(), billing.getMe);
api.post("/billing/apple/intent", p(), billing.appleIntent);
api.post("/billing/apple/verify", p(), billing.appleVerify);
// App Store Server Notifications V2 (public URL in App Store Connect; signed by Apple).
api.post("/billing/apple/notifications", billing.appleNotifications);
api.post("/billing/google/intent", p(), billing.googleIntent);
api.post("/billing/google/verify", p(), billing.googleVerify);
api.post("/billing/google/alternative", p(), billing.googleAlt);
// Real time developer notifications (Pub/Sub push subscription, OIDC token checked in the handler).
api.post("/billing/google/rtdn", billing.googleRtdnHook);
api.get("/billing/plans", p(), billing.getPlans);
api.get("/billing/history", p(), billing.getHistory);
api.get("/billing/invoices/:id/pdf", p(), billing.invoicePdf);
api.post("/billing/redeem", p(), billing.redeem);
api.get("/billing/referral", p(), billing.getReferral);
api.post("/billing/referral/apply", p(), billing.postReferral);
api.post("/billing/subscriptions/:family/cancel", p(), billing.cancelPlan);
api.post("/billing/subscriptions/:family/resume", p(), billing.resumePlan);
api.put("/billing/subscriptions/:family/auto-renew", p(), billing.putAutoRenew);
api.put("/billing/subscriptions/:family/scheduled-change", p(), billing.putScheduledChange);
api.post("/billing/free-listing/renew", p(), billing.renewFree);
api.put("/billing/gstin", p(), billing.putGstin);

/* Billing (portal). */
const B = "/admin/billing";
api.get(`${B}/dashboard`, p("billing.view"), billingAdmin.dashboard);
api.get(`${B}/plans`, p("billing.view"), billingAdmin.plans);
api.post(`${B}/plans`, p("billing.plans.manage"), billingAdmin.createPlan);
api.put(`${B}/plans/:code`, p("billing.plans.manage"), billingAdmin.savePlan);
api.put(`${B}/plans/:code/channels`, p("billing.plans.manage"), billingAdmin.saveChannels);
api.get(`${B}/plans/google-prices`, p("billing.plans.manage"), billingAdmin.googlePrices);
api.get(`${B}/google-report`, p("billing.view"), billingAdmin.googleReport);
api.put(`${B}/addons/:code`, p("billing.plans.manage"), billingAdmin.saveAddon);
api.get(`${B}/coupons`, p(), requireAnyPermission("billing.coupons.manage", "billing.coupons.approve"), billingAdmin.coupons);
api.get(`${B}/coupons/:id`, p(), requireAnyPermission("billing.coupons.manage", "billing.coupons.approve"), billingAdmin.coupon);
api.post(`${B}/coupons`, p("billing.coupons.manage"), billingAdmin.createCoupon);
api.put(`${B}/coupons/:id`, p("billing.coupons.manage"), billingAdmin.updateCoupon);
api.delete(`${B}/coupons/:id`, p("billing.coupons.manage"), billingAdmin.deleteCoupon);
api.post(`${B}/coupons/:id/approve`, p("billing.coupons.approve"), billingAdmin.approveCoupon);
api.post(`${B}/coupons/:id/reject`, p("billing.coupons.approve"), billingAdmin.rejectCoupon);
api.post(`${B}/coupons/:id/status`, p("billing.coupons.manage"), billingAdmin.couponStatus);
api.post(`${B}/coupons/:id/assign`, p("billing.coupons.manage"), billingAdmin.assignCoupon);
api.post(`${B}/coupons/:id/image`, p("billing.coupons.manage"), uploadCouponImage, billingAdmin.couponImage);
api.delete(`${B}/coupons/:id/image`, p("billing.coupons.manage"), billingAdmin.removeCouponImage);
api.get("/files/coupons/:id", p(), billingAdmin.couponImageFile);
api.get(`${B}/subscriptions`, p("billing.view"), billingAdmin.subscriptions);
api.get(`${B}/landlords`, p("billing.view"), billingAdmin.landlords);
api.get(`${B}/customers/:userId`, p("billing.view"), billingAdmin.customer);
api.post(`${B}/customers/:userId/extend`, p(), requireAnyPermission("billing.subscriptions.extend", "billing.subscriptions.manage"), billingAdmin.extend);
api.post(`${B}/customers/:userId/trial`, p(), requireAnyPermission("billing.trials.grant", "billing.subscriptions.manage"), billingAdmin.trial);
api.post(`${B}/customers/:userId/cancel`, p("billing.subscriptions.manage"), billingAdmin.cancel);
api.post(`${B}/customers/:userId/free-slot/reset`, p("billing.free_slots.reset"), billingAdmin.resetFreeSlot);
api.get(`${B}/payments`, p("billing.view"), billingAdmin.payments);
api.get(`${B}/payments/:id/refund`, p("billing.refunds.manage"), billingAdmin.refundInfo);
api.post(`${B}/payments/:id/refund`, p("billing.refunds.manage"), billingAdmin.refund);
api.get(`${B}/invoices`, p("billing.invoices.manage"), billingAdmin.invoices);
api.get(`${B}/invoices/gst.csv`, p("billing.invoices.manage"), billingAdmin.gstCsv);
api.get(`${B}/invoices/:id/pdf`, p("billing.invoices.manage"), billingAdmin.invoicePdf);
api.get(`${B}/webhooks`, p(), requireAnyPermission("billing.audit.view", "billing.settings.manage"), billingAdmin.webhooks);
api.post(`${B}/reconcile`, p("billing.settings.manage"), billingAdmin.runReconcile);
api.get(`${B}/settings`, p("billing.view"), billingAdmin.settings);
api.put(`${B}/settings`, p("billing.settings.manage"), billingAdmin.saveSettings);
api.put(`${B}/settings/razorpay`, p("billing.settings.manage"), billingAdmin.saveRazorpay);
api.put(`${B}/settings/apple`, p("billing.settings.manage"), billingAdmin.saveAppleKeys);
api.put(`${B}/settings/google`, p("billing.settings.manage"), billingAdmin.saveGoogleKey);
api.delete(`${B}/settings/razorpay`, p("billing.settings.manage"), billingAdmin.clearRazorpay);
api.get(`${B}/audit`, p("billing.audit.view"), billingAdmin.audit);
/* Add money to wallet (only gateways an admin switched ON and that are configured). */
api.get("/wallet/gateways", p(), payments.availableGateways);
api.post("/wallet/topups", p(), payments.createTopup);
api.post("/wallet/topups/:id/verify", p(), payments.verifyTopup);
api.post("/wallet/topups/:id/cancel", p(), payments.cancelTopup);
api.get("/admin/payment-gateways", p("settings.manage"), payments.adminGateways);
api.put("/admin/payment-gateways/:provider", p("settings.manage"), payments.adminSaveGateway);
api.get("/admin/wallet-topups", p(), requireAnyPermission("settings.manage", "wallet.adjust"), payments.adminTopups);
api.get("/wallet", p(), referrals.myWallet);
api.get("/wallet/transactions", p(), referrals.myWalletTransactions);
api.post("/wallet/redeem", p(), referrals.redeem);
api.post("/users/:id/kyc", p("users.manage"), referrals.decideKyc);
api.post("/users/:id/kyc/manual-verify", p("kyc.verify_manual"), referrals.manualVerifyKyc);
api.post("/users/:id/kyc/revoke", p("users.manage"), referrals.revokeKyc);
api.post("/users/:id/kyc/restore", p("users.manage"), referrals.restoreKyc);
api.get("/kyc/me", p("profile.manage"), kyc.myKyc);
api.post("/kyc/digilocker/start", p("profile.manage"), kyc.startDigiLocker);
api.post("/kyc/digilocker/complete", p("profile.manage"), kyc.completeDigiLocker);
api.post("/kyc/selfie", p("profile.manage"), uploadSelfie, kyc.uploadSelfie);
api.post("/kyc/identity", p("profile.manage"), identityDocs.uploadIdentityDocument, identityDocs.uploadIdentity);
// Owner verification settings (Super Admin, checked inside): ID types on / off + app guides.
// Owner verification guides for the app: any signed-in user, active only.
api.get("/kyc/tutorials", p(), kycAdmin.myTutorials);
api.get("/admin/kyc-settings", p(), kycAdmin.getKycSettings);
api.put("/admin/kyc-settings", p(), kycAdmin.putKycSettings);
api.post("/admin/kyc-settings/uidai-certificates", p(), kycAdmin.superAdminOnly, kycAdmin.uploadCertificateFile, kycAdmin.addUidaiCertificate);
api.delete("/admin/kyc-settings/uidai-certificates/:id", p(), kycAdmin.deleteUidaiCertificate);
api.get("/admin/kyc-tutorials", p(), kycAdmin.listTutorials);
api.post("/admin/kyc-tutorials", p(), kycAdmin.superAdminOnly, kycAdmin.uploadTutorialFile, kycAdmin.createTutorial);
api.patch("/admin/kyc-tutorials/:id", p(), kycAdmin.superAdminOnly, kycAdmin.uploadTutorialFile, kycAdmin.updateTutorial);
api.delete("/admin/kyc-tutorials/:id", p(), kycAdmin.deleteTutorial);
api.post("/kyc/submit", p("profile.manage"), kyc.submitKyc);
// Any signed-in user (no role / stage needed): the app has shown the "verify as owner" prompt.
api.post("/kyc/prompt-done", p(), kyc.promptDone);
api.get("/kyc/files/:userId/:kind", p(), kyc.kycFile);
api.get("/admin/kyc", p("users.manage"), kyc.kycQueue);
/* App configuration — Admin (app_config.manage) */
api.get("/admin/app-config", p("app_config.manage"), appCfg.adminGetConfig);
api.put("/admin/app-config", p("app_config.manage"), appCfg.adminPutConfig);
api.get("/admin/app-config/history", p("app_config.manage"), appCfg.adminHistory);
api.get("/admin/app-config/history/:id", p("app_config.manage"), appCfg.adminHistoryItem);
api.post("/admin/app-config/rollback/:id", p("app_config.manage"), appCfg.adminRollback);
api.post("/admin/app-config/assets", p("app_config.manage"), appAssets.receiveAppAsset, appAssets.uploadAppAsset);
api.get("/admin/kyc/:userId", p("users.manage"), kyc.kycDetail);
api.get("/admin/referrals/summary", p("referrals.manage"), referrals.adminSummary);
api.get("/admin/referrals", p("referrals.manage"), referrals.adminList);
api.get("/admin/referrals/:id", p("referrals.manage"), referrals.adminGet);
api.post("/admin/referrals/:id/action", p("referrals.manage"), referrals.adminAction);
api.get("/admin/referral-events", p("referrals.manage"), referrals.adminEvents);
api.get("/admin/referral-campaigns", p("referrals.manage"), referrals.adminCampaigns);
api.put("/admin/referral-campaigns/:type", p("settings.manage"), referrals.adminSaveCampaign);
api.get("/admin/wallets", p("wallet.adjust"), referrals.adminWalletUsers);
api.get("/admin/wallets/adjustments", p("wallet.adjust"), referrals.adminWalletAdjustments);
api.get("/admin/wallets/:userId", p("wallet.adjust"), referrals.adminWalletDetail);
api.post("/admin/wallets/adjust", p("wallet.adjust"), referrals.adminWalletAdjust);

/* Two-way rental reviews (party of the lease is checked from the lease itself). */
api.get("/reviews/pending", p(), reviews.pendingReviews);
api.get("/reviews/mine", p(), reviews.myReviews);
api.get("/reviews/users/:userId", p(), reviews.userReviews);
api.put("/reviews/:id/response", p(), reviews.respondToReview);
api.post("/reviews/:id/report", p(), reviews.reportReview);
api.get("/leases/:id/review", p(), reviews.leaseReviewStatus);
api.post("/leases/:id/review", p(), reviews.submitReview);
api.get("/properties/:propertyId/reviews", p(), reviews.propertyReviews);
api.get("/moderation/reviews", p("reviews.moderate"), reviews.moderationListReviews);
api.get("/moderation/reviews/:id", p("reviews.moderate"), reviews.moderationGetReview);
api.post("/moderation/reviews/:id", p("reviews.moderate"), reviews.moderateReview);
api.get("/moderation/review-reports", p("reviews.moderate"), reviews.moderationListReports);
api.post("/moderation/review-reports/:id", p("reviews.moderate"), reviews.resolveReviewReport);
api.get("/leases", p("leases.view"), rentals.listLeases);
/* Mutual lease close: one side asks, the other accepts / declines. */
api.get("/leases/:id/pan", p("leases.view"), pan.leasePan);
api.post("/leases/:id/pan/request", p("leases.view"), pan.requestPan);
api.post("/leases/:id/pan/decide", p("leases.view"), pan.decidePan);
api.post("/leases/:id/pan/revoke", p("leases.view"), pan.revokePan);
api.get("/leases/:id/exit", p("leases.view"), leaseExit.getExit);
api.post("/leases/:id/exit", p("leases.view"), leaseExit.requestExit);
api.post("/leases/:id/exit/accept", p("leases.view"), leaseExit.acceptExit);
api.post("/leases/:id/exit/decline", p("leases.view"), leaseExit.declineExit);
api.post("/leases/:id/exit/cancel", p("leases.view"), leaseExit.cancelExit);
api.post("/leases/:id/exit/undo", p("leases.view"), leaseExit.requestUndo);
api.post("/leases/:id/exit/undo/accept", p("leases.view"), leaseExit.acceptUndo);
api.post("/leases/:id/exit/undo/decline", p("leases.view"), leaseExit.declineUndo);
api.post("/leases/:id/exit/undo/cancel", p("leases.view"), leaseExit.cancelUndo);
api.get("/leases/:id/payments", p("leases.view"), rentDues.leasePayments);
api.post("/leases/:id/deposit", p("leases.view"), rentDues.recordDeposit);
api.post("/leases/:id/deposit-refund", p("leases.view"), rentDues.reportDepositRefund);
api.post("/leases/:id/start-date", p("leases.change_dates"), leaseDates.changeLeaseStartDate);
api.get("/leases/:id/date-changes", p("leases.view"), leaseDates.listLeaseDateChanges);
api.get("/leases/:id", p("leases.view"), rentals.getLease);
api.get("/leases/:id/agreement", p("leases.view"), rentals.leaseAgreement);
api.post("/leases/:id/terminate", p("leases.manage"), rentals.terminateLease);
api.patch("/leases/:id/terms", p("leases.manage"), rentals.updateLeaseTerms);
api.get("/enquiries", p(), requireAnyPermission("enquiries.manage", "enquiries.create"), ops.listEnquiries);
api.patch("/enquiries/:id", p("enquiries.manage"), ops.updateEnquiry);
/* Property visits: availability (owner / manager), booking (tenant), approval & outcome (host side). */
api.get("/visits", p(), visitBooking.listManagedVisits);
api.post("/visits/:id/confirm", p(), write, visitBooking.confirmVisit);
api.post("/visits/:id/reject", p(), write, visitBooking.rejectVisit);
api.post("/visits/:id/cancel", p(), write, visitBooking.cancelManagedVisit);
api.post("/visits/:id/complete", p(), write, visitBooking.completeVisit);
api.post("/visits/:id/no-show", p(), write, visitBooking.noShowVisit);
api.post("/visits/:id/host", p(), write, visitBooking.changeVisitHost);
api.get("/properties/:propertyId/visit-settings", p("properties.manage"), visitBooking.getVisitSettings);
api.put("/properties/:propertyId/visit-settings", p("properties.manage"), write, visitBooking.putVisitSettings);
api.get("/browse/:propertyId/visit-slots", p("properties.browse"), visitBooking.visitSlots);
api.post("/browse/:propertyId/visits", p("properties.browse"), write, visitBooking.bookVisit);
api.get("/my/visits", p(), visitBooking.myVisits);
api.post("/my/visits/:id/cancel", p(), write, visitBooking.cancelMyVisit);
api.post("/my/visits/:id/feedback", p(), write, visitBooking.visitFeedback);
api.post("/visits", p("visits.manage"), ops.scheduleVisit);
api.patch("/visits/:id", p("visits.manage"), ops.updateVisit);

/* ─── Rent & finance (financial permissions only) ─── */
api.get("/rent", p("rent.view"), rent.listRent);
/* Landlord rent screen (Android): month buckets, reminders, receipt PDF. */
api.get("/rent/dues", p("rent.view"), rentDues.listDues);
api.post("/rent/dues/:id/remind", p("rent.view"), rentDues.remindDue);
api.get("/rent/receipts/:id/pdf", p("rent.view"), rentDues.receiptPdf);
api.get("/rent/transactions", p("rent.view"), rentDues.listTransactions);
/* Tenant payment proof → landlord approves / rejects. */
api.post("/rent/dues/:id/payment-requests", p("rent.view"), uploadPaymentProof, payReq.createPaymentRequest);
api.post("/rent/dues/:id/use-deposit", p("rent.view"), payReq.useDepositForDue);
api.get("/rent/payment-requests", p("rent.view"), payReq.listPaymentRequests);
api.post("/rent/payment-requests/:id/approve", p("rent.view"), payReq.approvePaymentRequest);
api.post("/rent/payment-requests/:id/reject", p("rent.view"), payReq.rejectPaymentRequest);
api.get("/files/payment-proofs/:id", p("rent.view"), payReq.getPaymentProof);
api.post("/rent/generate", p("rent.collect"), rent.generateDues);
api.post("/rent/:id/pay", p("rent.pay"), rent.payRent);
api.post("/rent/:id/record", p("rent.collect"), rent.recordRent);
api.post("/rent/:id/waive", p("rent.collect"), rent.waiveRent);
api.get("/rent/:id/receipt", p("rent.view"), rent.rentReceipt);
api.get("/finance/transactions", p("payments.view"), finance.listTransactions);
api.post("/finance/transactions/:id/reconcile", p("payments.manage"), finance.reconcileTransaction);
api.post("/finance/transactions/:id/commission", p("commissions.manage"), finance.settleCommission);
api.get("/finance/invoices", p("invoices.manage"), finance.listInvoices);
api.post("/finance/invoices", p("invoices.manage"), finance.createInvoice);
api.post("/finance/invoices/:id/action", p("invoices.manage"), finance.invoiceAction);
api.get("/finance/refunds", p("refunds.manage"), finance.listRefunds);
api.post("/finance/refunds", p("refunds.manage"), finance.requestRefund);
api.post("/finance/refunds/:id/decision", p("refunds.manage"), finance.decideRefund);
api.get("/finance/commission", p("commissions.manage"), finance.getCommission);
api.put("/finance/commission", p("commissions.manage"), finance.setCommission);
api.get("/finance/reports", p("finance.reports"), finance.financeReport);

/* ─── Maintenance ─── */
api.get("/maintenance", p("maintenance.view"), ops.listMaintenance);
api.post("/maintenance", p("maintenance.create"), uploadMaintenanceMedia(), tenantReq.createRequest);
/* Tenant requests (maintenance / service / complaint): tenant ↔ landlord, with timeline. Aliases under /requests. */
api.get("/maintenance/options", p("maintenance.view"), tenantReq.requestOptions);
api.get("/requests/options", p("maintenance.view"), tenantReq.requestOptions);
/* Tenant "Open to new homes" alert. */
api.get("/me/badges", p(), badges.myBadges);
api.put("/me/location", p(), userArea.putMyLocation);
api.get("/me/home-alert", p(), homeAlerts.getHomeAlert);
api.put("/me/home-alert", p(), homeAlerts.putHomeAlert);
/* Tenant ID documents vault (encrypted) + share with the current landlord. */
api.get("/me/documents", p(), idVault.getVault);
api.post("/me/documents", p(), uploadVaultPages, idVault.uploadDocument);
api.delete("/me/documents/:id", p(), idVault.deleteDocument);
api.post("/me/documents/:id/shares", p(), idVault.shareDocument);
api.delete("/me/documents/:id/shares/:leaseId", p(), idVault.unshareDocument);
api.get("/me/documents/:id/pages/:pageId", p(), idVault.ownPage);
api.get("/leases/:leaseId/documents", p(), idVault.leaseDocuments);
api.get("/leases/:leaseId/documents/:docId/pages/:pageId", p(), idVault.leaseDocumentPage);
/* Landlord announcements → tenants (owner + recipients only). */
api.post("/announcements", p(), requireAccountFeature("announcements"), uploadAnnouncementImage, announcements.createAnnouncement);
api.get("/announcements", p(), announcements.listAnnouncements);
api.get("/announcements/:id", p(), announcements.getAnnouncement);
api.get("/announcements/:id/recipients", p(), announcements.announcementRecipients);
api.post("/announcements/:id/view", p(), announcements.viewAnnouncement);
api.get("/files/announcements/:id", p(), announcements.announcementImage);
api.get("/requests/summary", p("maintenance.view"), tenantReq.requestsSummary);
api.get("/requests", p("maintenance.view"), tenantReq.listRequests);
api.post("/requests", p("maintenance.create"), uploadMaintenanceMedia(), tenantReq.createRequest);
api.get("/requests/:id", p("maintenance.view"), tenantReq.getRequest);
api.post("/requests/:id/update", p("maintenance.manage"), uploadMaintenanceMedia(), tenantReq.landlordUpdate);
api.post("/requests/:id/resolve", p("maintenance.view"), uploadMaintenanceMedia(true), tenantReq.resolveRequest);
api.post("/requests/:id/invoice", p("maintenance.view"), uploadMaintenanceMedia(true), tenantReq.addInvoice);
api.post("/requests/:id/reopen", p("maintenance.view"), uploadMaintenanceMedia(), tenantReq.reopenRequest);
api.post("/requests/:id/remind", p("maintenance.view"), tenantReq.remindRequest);
api.post("/requests/:id/cancel", p("maintenance.view"), tenantReq.cancelRequest);
api.post("/requests/:id/photos", p("maintenance.view"), uploadMaintenanceMedia(), tenantReq.addRequestPhotos);
api.post("/maintenance/:id/assign", p("maintenance.manage"), ops.assignProvider);
api.post("/maintenance/:id/respond", p("maintenance.work"), ops.respondToJob);
api.post("/maintenance/:id/work", p("maintenance.work"), ops.updateJob);
api.post("/maintenance/:id/photos", p("maintenance.work"), uploadImages("maintenance-photos"), ops.uploadJobPhotos);
api.post("/maintenance/:id/close", p("maintenance.view"), ops.closeMaintenance);

/* ─── Support ─── */
api.get("/support/tickets", p(), requireAnyPermission("support.create", "support.manage"), ops.listTickets);
api.post("/support/tickets", p("support.create"), ops.createTicket);
api.get("/support/tickets/:id", p(), requireAnyPermission("support.create", "support.manage"), ops.getTicket);
api.post("/support/tickets/:id/messages", p(), requireAnyPermission("support.create", "support.manage"), ops.addTicketMessage);
api.patch("/support/tickets/:id", p("support.manage"), ops.updateTicket);
api.post("/support/tickets/:id/connect", p("support.manage"), ops.connectToTicket);
// Staff-portal alias of the ticket detail (opening it connects the staff member, see getTicket).
api.get("/admin/support/tickets/:id", p("support.manage"), ops.getTicket);
api.post("/admin/support/tickets/:id/connect", p("support.manage"), ops.connectToTicket);
api.post("/support/presence", p("support.manage"), ops.supportPresence);
api.get("/support/queue", p("support.manage"), ops.supportQueue);

/* ─── Reports, settings, subscriptions, audit ─── */
api.get("/reports/overview", p("reports.view"), insights.overviewReport);
api.get("/reports/properties", p("reports.view"), insights.propertyReport);
api.get("/settings", p("settings.manage"), insights.getSettings);
api.put("/settings", p("settings.manage"), insights.updateSettings);
api.get("/subscriptions/plans", p("subscriptions.manage"), insights.listPlans);
api.post("/subscriptions/plans", p("subscriptions.manage"), insights.createPlan);
api.patch("/subscriptions/plans/:id", p("subscriptions.manage"), insights.updatePlan);
api.get("/audit/security", p("audit_logs.view"), insights.securityLogs);
api.get("/audit/activity", p("audit_logs.view"), insights.activityLogs);
