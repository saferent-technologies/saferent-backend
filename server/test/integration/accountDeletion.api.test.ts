/**
 * Plans bought on the website + account deletion, against a REAL MySQL test database:
 *   TEST_DATABASE_URL in server/.env → npm --prefix server run test:migrate → npm --prefix server run test:integration
 * Firebase and Razorpay are faked. Skipped when TEST_DATABASE_URL is not set.
 */
import type { Server } from "node:http";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import type { Express } from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const RAW_TEST_DB = process.env.TEST_DATABASE_URL;
const TEST_DB = RAW_TEST_DB && /test/i.test(new URL(RAW_TEST_DB).pathname) ? RAW_TEST_DB : undefined;

const tokens = new Map<string, { uid: string; auth_time: number; firebase: { sign_in_provider: string }; phone_number?: string }>();
const deletedFirebaseUsers: string[] = [];
vi.mock("../../src/lib/firebaseAdmin", () => ({
  messaging: { sendEachForMulticast: async () => ({ responses: [], successCount: 0, failureCount: 0 }), send: async () => "x" },
  adminAuth: {
    verifyIdToken: async (token: string) => {
      const decoded = tokens.get(token);
      if (!decoded) throw Object.assign(new Error("bad token"), { code: "auth/argument-error" });
      return decoded;
    },
    setCustomUserClaims: async () => undefined,
    deleteUser: async (uid: string) => {
      deletedFirebaseUsers.push(uid);
    },
  },
  appCheck: { verifyToken: async () => ({}) },
}));
vi.mock("../../src/services/billing/gateway", () => ({
  razorpayCreds: async () => null,
  billingGateway: async () => ({ publicKeyId: "rzp_test_x", createOrder: async () => ({ id: "order_test_1" }) }),
}));

type Json = { success: boolean; message: string; data: any; errorCode?: string; reason?: string; details?: any };

describe.skipIf(!TEST_DB)("website plans and account deletion (MySQL integration)", () => {
  let server: Server;
  let base = "";
  let prisma: PrismaClient;
  let fulfillOrder: (id: string, p: unknown) => Promise<unknown>;
  const ids: Record<string, string> = {};

  async function call(who: string, method: string, url: string, body?: unknown): Promise<{ status: number; json: Json; headers: Headers }> {
    const headers: Record<string, string> = { "X-Client-Platform": "ANDROID", "User-Agent": "SafeRent-Android/1.0 (test)" };
    if (who) headers.Authorization = `Bearer t-${who}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${base}/api/v1${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json, headers: res.headers };
  }

  async function person(key: string, role: "LANDLORD" | "TENANT", phone: string) {
    const u = await prisma.user.create({ data: { firebaseUid: `uid-${key}`, fullName: `Person ${key}`, role, phoneNumber: phone, email: `${key}@example.com`, city: "Hyderabad" } });
    await prisma.authSession.create({ data: { userId: u.id, authTime: 1_700_000_000, method: "PHONE_OTP", expiresAt: new Date(Date.now() + 3600_000) } });
    tokens.set(`t-${key}`, { uid: `uid-${key}`, auth_time: 1_700_000_000, firebase: { sign_in_provider: "phone" }, phone_number: phone });
    ids[key] = u.id;
    return u;
  }

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: TEST_DB,
      FIREBASE_PROJECT_ID: "saferent-test",
      GOOGLE_APPLICATION_CREDENTIALS: "./not-used.json",
      OTP_PEPPER: "test-pepper-test-pepper-test-pepper-test-pepper",
      APP_CHECK_ENFORCE: "false",
    });
    const load = (file: string) => import(path.resolve(__dirname, "../../src", file));
    prisma = (await load("lib/prisma.ts")).prisma as PrismaClient;
    const { syncRbacCatalog } = (await load("rbac/service.ts")) as { syncRbacCatalog: () => Promise<void> };
    const { syncBillingCatalog } = (await load("services/billing/seed.ts")) as { syncBillingCatalog: () => Promise<void> };
    fulfillOrder = (await load("services/billing/orders.ts")).fulfillOrder;
    const { app } = (await load("app.ts")) as { app: Express };
    await prisma.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
    for (const t of ["leases", "properties", "billing_invoices", "billing_payments", "billing_subscription_events", "billing_subscriptions", "billing_orders", "billing_free_slots", "account_deletion_requests", "user_devices", "app_config_versions", "rate_limits", "auth_sessions", "user_roles", "user_permissions", "tenant_profiles", "landlord_profiles", "notifications", "security_audit_logs", "admin_activity_logs", "users"]) {
      await prisma.$executeRawUnsafe(`DELETE FROM \`${t}\``).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
    await syncRbacCatalog();
    await syncBillingCatalog();
    await person("owner", "LANDLORD", "+919000000201");
    await person("renter", "TENANT", "+919000000202");
    await person("leaver", "LANDLORD", "+919000000203");
    await prisma.userDevice.create({ data: { userUid: "uid-leaver", fcmToken: "fcm-leaver-token-1234567890abcdefghijklmnop", platform: "ANDROID" } });
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  }, 60_000);

  afterAll(async () => {
    server?.close();
    await prisma?.$disconnect();
  });

  it("app config: in app plans are on by default (kill switch)", async () => {
    const r = await call("", "GET", "/app/config");
    expect(r.json.data.payments.inAppPlans).toEqual({ android: true, ios: true });
  });

  it("plans?platform=android lists only periods with a Play product, at the Android price", async () => {
    await prisma.planPeriodStoreProduct.create({ data: { planCode: "STARTER", periodMonths: 12, platform: "GOOGLE", productId: "starter", basePlanId: "prepaid-12m" } });
    await prisma.planPeriodPrice.create({ data: { planCode: "STARTER", periodMonths: 12, channel: "ANDROID", pricePaise: 229900, effectiveFrom: new Date(Date.now() - 60_000) } });
    const { clearChannelCache } = await import(path.resolve(__dirname, "../../src/services/billing/storeProducts.ts"));
    clearChannelCache();
    const a = await call("owner", "GET", "/billing/plans?platform=android");
    const starter = a.json.data.plans.find((p: { code: string }) => p.code === "STARTER");
    expect(starter.periods).toEqual([expect.objectContaining({ months: 12, pricePaise: 229900, googleProductId: "starter", googleBasePlanId: "prepaid-12m" })]);
    const w = await call("owner", "GET", "/billing/plans");
    expect(w.json.data.plans.find((p: { code: string }) => p.code === "STARTER").periods.length > 1).toBe(true);
    const q = await call("owner", "POST", "/billing/quote", { kind: "PLAN", planCode: "STARTER", periodMonths: 12, platform: "android" });
    expect(q.json.data.breakup.listPaise).toBe(229900);
    expect(q.json.data.channel).toBe("ANDROID");
  });

  it("/billing/me is never cached", async () => {
    const r = await call("owner", "GET", "/billing/me");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("no-store");
  });

  it("a plan paid on the website shows in /billing/me right after verify / webhook", async () => {
    const c = await call("owner", "POST", "/billing/checkout", { kind: "PLAN", planCode: "STARTER", periodMonths: 1 });
    expect(c.status).toBe(201);
    // What /checkout/:id/verify and the webhook both run after Razorpay confirms the payment.
    await fulfillOrder(c.json.data.orderId, { gatewayPaymentId: "pay_test_1", method: "upi", amountPaise: c.json.data.amount, source: "RAZORPAY", capturedAt: new Date(), rawStatus: "captured" });
    const me = await call("owner", "GET", "/billing/me");
    expect(me.json.data.plans).toEqual(expect.arrayContaining([expect.objectContaining({ plan: expect.objectContaining({ code: "STARTER" }), status: "ACTIVE", live: true })]));
    const push = await prisma.notification.findFirst({ where: { userId: ids.owner, title: "Payment successful" } });
    expect(push).not.toBeNull();
  });

  it("an ended plan gives nothing: features off, PLAN reports 0, ADDON kept, 402 on tenant report", async () => {
    const settings = await import(path.resolve(__dirname, "../../src/services/billing/settings.ts"));
    await prisma.billingSetting.upsert({ where: { key: "enforce" }, create: { key: "enforce", value: true }, update: { value: true } });
    settings.clearBillingSettingsCache();
    const past = new Date(Date.now() - 2 * 86_400_000);
    await prisma.billingSubscription.updateMany({ where: { userId: ids.owner! }, data: { endsAt: past, graceEndsAt: past } }); // job not run yet
    let me = await call("owner", "GET", "/billing/me");
    expect(me.json.data.plans.every((p: { live: boolean; daysLeft: number }) => !p.live && p.daysLeft === 0)).toBe(true);
    expect(Object.values(me.json.data.features).every((v) => v === false)).toBe(true);
    expect(me.json.data.balances).toEqual(expect.arrayContaining([{ addonCode: "TENANT_REPORT", quantity: 0, source: "PLAN" }]));
    const r402 = await call("owner", "GET", "/tenants/report?phone=9000000202");
    expect(r402.status).toBe(402);
    expect(r402.json.message).toBe("This feature isn't included in your current plan.");
    // A report bought separately stays and is used.
    await prisma.billingAddonBalance.create({ data: { userId: ids.owner!, addonCode: "TENANT_REPORT", quantity: 2, source: "PURCHASE" } });
    me = await call("owner", "GET", "/billing/me");
    expect(me.json.data.balances).toEqual(expect.arrayContaining([{ addonCode: "TENANT_REPORT", quantity: 2, source: "ADDON" }]));
    const ok = await call("owner", "GET", "/tenants/report?phone=9000000202");
    expect(ok.status).toBe(200);
    expect(ok.json.data.billing).toEqual({ charged: true, source: "ADDON" });
    await prisma.billingSetting.update({ where: { key: "enforce" }, data: { value: false } });
    settings.clearBillingSettingsCache();
  });

  it("DELETE /me refuses while a lease is active", async () => {
    const prop = await prisma.property.create({ data: { code: "PRDEL0001", ownerId: ids.leaver!, createdById: ids.leaver!, category: "RESIDENTIAL", propertyTypeKey: "APARTMENT" } });
    const lease = await prisma.lease.create({ data: { propertyId: prop.id, landlordId: ids.leaver!, tenantId: ids.renter!, startDate: new Date("2026-01-01"), endDate: new Date("2027-01-01"), monthlyRent: 10000, securityDeposit: 20000, status: "ACTIVE" } as never });
    const r = await call("leaver", "DELETE", "/me");
    expect(r.status).toBe(409);
    expect(r.json.reason ?? r.json.errorCode).toBe("ACCOUNT_DELETION_BLOCKED");
    expect(r.json.message).toBe("You have an active lease. End it before deleting your account.");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids.leaver! } })).accountStatus).toBe("ACTIVE");
    await prisma.lease.update({ where: { id: lease.id }, data: { status: "ENDED" } });
  });

  it("DELETE /me works otherwise: data anonymised, Firebase user and FCM tokens gone, listings archived", async () => {
    const r = await call("leaver", "DELETE", "/me");
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({ deleted: true });
    const u = await prisma.user.findUniqueOrThrow({ where: { id: ids.leaver! } });
    expect(u).toMatchObject({ accountStatus: "DELETED", fullName: "Deleted user", phoneNumber: null, email: null, city: null, firebaseUid: `deleted:${ids.leaver}` });
    expect(deletedFirebaseUsers).toContain("uid-leaver");
    expect(await prisma.userDevice.count({ where: { userUid: "uid-leaver" } })).toBe(0);
    expect(await prisma.property.count({ where: { ownerId: ids.leaver!, activeStatus: { not: "ARCHIVED" } } })).toBe(0);
    // Signed leases stay (law), linked by id only.
    expect(await prisma.lease.count({ where: { landlordId: ids.leaver! } })).toBe(1);
    // The old token no longer works.
    expect((await call("leaver", "GET", "/billing/me")).status).not.toBe(200);
  });

  it("public deletion request form", async () => {
    const r = await fetch(`${base}/api/v1/public/account-deletion-requests`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: "9000000202", reason: "Not using it" }) });
    expect(r.status).toBe(201);
    const row = await prisma.accountDeletionRequest.findFirst({ where: { phone: "+919000000202" } });
    expect(row).toMatchObject({ status: "PENDING", userId: ids.renter });
  });
});
