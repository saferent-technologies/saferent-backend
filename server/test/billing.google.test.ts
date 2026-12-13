import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  alternativeFeePercent,
  decideGoogleVerify,
  externalRefundBody,
  externalTransactionBody,
  externalTransactionId,
  moneyToMinor,
  parseRtdn,
  playAccountIdFor,
  PubSubAuthError,
  tokenHash,
  verifyPubSubJwt,
  type GoogleOrderView,
  type PlaySubscription,
} from "../src/lib/billing/google";

const ACC = playAccountIdFor("u1", "test-secret-test-secret-test-secret");
const purchase = (o: Partial<PlaySubscription> = {}): PlaySubscription => ({
  subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
  acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
  externalAccountIdentifiers: { obfuscatedExternalAccountId: ACC },
  lineItems: [{ productId: "starter", latestSuccessfulOrderId: "GPA.1234-5678-9012-34567", offerDetails: { basePlanId: "prepaid-12m" }, prepaidPlan: {} }],
  ...o,
});
const order = (o: Partial<GoogleOrderView> = {}): GoogleOrderView => ({ id: "o1", userId: "u1", status: "CREATED", gateway: "GOOGLE_PLAY", storeProductId: "starter", storeBasePlanId: "prepaid-12m", createdAt: new Date("2026-12-08T10:00:00Z"), ...o });
const base = { userId: "u1", playAccountId: ACC, productId: "starter", existingPayment: null };

describe("obfuscated account id", () => {
  it("is a 64 char hash of the user id, stable, with no personal data", () => {
    expect(ACC).toMatch(/^[0-9a-f]{64}$/);
    expect(playAccountIdFor("u1", "test-secret-test-secret-test-secret")).toBe(ACC);
    expect(playAccountIdFor("u2", "test-secret-test-secret-test-secret")).not.toBe(ACC);
    expect(tokenHash("tok")).toHaveLength(64);
  });
});

describe("google verify", () => {
  it("fulfils the app's order", () => {
    expect(decideGoogleVerify({ ...base, orderIdFromApp: "o1", purchase: purchase(), orders: [order()] })).toEqual({ action: "FULFIL", orderId: "o1", googleOrderId: "GPA.1234-5678-9012-34567", acknowledged: false, basePlanId: "prepaid-12m" });
  });
  it("is idempotent on the purchase token", () => {
    expect(decideGoogleVerify({ ...base, purchase: purchase(), orders: [], existingPayment: { orderId: "o1", orderUserId: "u1" } })).toEqual({ action: "ALREADY_DONE", orderId: "o1" });
    expect(decideGoogleVerify({ ...base, userId: "u2", purchase: purchase(), orders: [], existingPayment: { orderId: "o1", orderUserId: "u1" } })).toMatchObject({ status: 409, code: "TOKEN_USED" });
  });
  it("refuses a purchase made from another account (obfuscated id mismatch)", () => {
    expect(decideGoogleVerify({ ...base, purchase: purchase({ externalAccountIdentifiers: { obfuscatedExternalAccountId: playAccountIdFor("u9", "x".repeat(32)) } }), orders: [order()] })).toMatchObject({ status: 409, code: "USER_MISMATCH" });
    expect(decideGoogleVerify({ ...base, playAccountId: null, purchase: purchase(), orders: [order()] })).toMatchObject({ code: "USER_MISMATCH" });
  });
  it("refuses another product and an order for another base plan", () => {
    expect(decideGoogleVerify({ ...base, productId: "pro", purchase: purchase(), orders: [order()] })).toMatchObject({ status: 409, code: "PRODUCT_MISMATCH" });
    expect(decideGoogleVerify({ ...base, orderIdFromApp: "o1", purchase: purchase(), orders: [order({ storeBasePlanId: "prepaid-1m" })] })).toMatchObject({ status: 409, code: "ORDER_MISMATCH" });
  });
  it("pending → 202, later the RTDN (no orderId) finds the newest created order", () => {
    expect(decideGoogleVerify({ ...base, orderIdFromApp: "o1", purchase: purchase({ subscriptionState: "SUBSCRIPTION_STATE_PENDING" }), orders: [order()] })).toEqual({ action: "PENDING" });
    const older = order({ id: "o0", createdAt: new Date("2026-12-01T10:00:00Z") });
    expect(decideGoogleVerify({ ...base, orderIdFromApp: null, purchase: purchase(), orders: [older, order()] })).toMatchObject({ action: "FULFIL", orderId: "o1" });
  });
  it("no matching order → 404; an ended purchase → 409", () => {
    expect(decideGoogleVerify({ ...base, purchase: purchase(), orders: [] })).toMatchObject({ status: 404, code: "ORDER_NOT_FOUND" });
    expect(decideGoogleVerify({ ...base, purchase: purchase({ subscriptionState: "SUBSCRIPTION_STATE_EXPIRED" }), orders: [order()] })).toMatchObject({ status: 409, code: "NOT_ACTIVE" });
  });
  it("money from Google", () => {
    expect(moneyToMinor({ currencyCode: "INR", units: "2712", nanos: 820000000 })).toBe(271282);
    expect(moneyToMinor(undefined)).toBeNull();
  });
});

const push = (data: unknown, messageId = "m1") => ({ message: { data: Buffer.from(JSON.stringify(data)).toString("base64"), messageId }, subscription: "projects/x/subscriptions/y" });

describe("RTDN", () => {
  it("reads purchased, canceled, expired, voided and test notifications", () => {
    expect(parseRtdn(push({ packageName: "com.saferent.app", subscriptionNotification: { notificationType: 4, purchaseToken: "tok", subscriptionId: "starter" } }))).toMatchObject({ messageId: "m1", kind: "SUBSCRIPTION", type: "SUBSCRIPTION_PURCHASED", purchaseToken: "tok", productId: "starter" });
    expect(parseRtdn(push({ subscriptionNotification: { notificationType: 3 } }))?.type).toBe("SUBSCRIPTION_CANCELED");
    expect(parseRtdn(push({ subscriptionNotification: { notificationType: 13 } }))?.type).toBe("SUBSCRIPTION_EXPIRED");
    expect(parseRtdn(push({ voidedPurchaseNotification: { purchaseToken: "tok", orderId: "GPA.1", productType: 1 } }))).toMatchObject({ kind: "VOIDED", type: "VOIDED_PURCHASE", purchaseToken: "tok" });
    expect(parseRtdn(push({ testNotification: { version: "1.0" } }))?.kind).toBe("TEST");
    expect(parseRtdn({ nothing: true })).toBeNull();
  });
});

describe("Pub/Sub push token", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: "jwk" }) as object), kid: "k1" };
  const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const now = new Date("2026-12-08T10:00:00Z");
  const jwt = (claims: Record<string, unknown>, kid = "k1") => {
    const h = b64u(JSON.stringify({ alg: "RS256", kid }));
    const p = b64u(JSON.stringify({ iss: "https://accounts.google.com", aud: "https://api.example.com/api/v1/billing/google/rtdn", email: "rtdn@proj.iam.gserviceaccount.com", email_verified: true, exp: Math.floor(now.getTime() / 1000) + 600, ...claims }));
    return `${h}.${p}.${b64u(sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey))}`;
  };
  const opts = { jwks: [jwk], audience: "https://api.example.com/api/v1/billing/google/rtdn", email: "rtdn@proj.iam.gserviceaccount.com", now };
  it("accepts a good token", () => {
    expect(verifyPubSubJwt(jwt({}), opts).email).toBe("rtdn@proj.iam.gserviceaccount.com");
  });
  it("refuses wrong audience, email, issuer, expired, unknown key and bad signature", () => {
    expect(() => verifyPubSubJwt(jwt({ aud: "https://evil.example.com" }), opts)).toThrow(PubSubAuthError);
    expect(() => verifyPubSubJwt(jwt({ email: "someone@else.com" }), opts)).toThrow(PubSubAuthError);
    expect(() => verifyPubSubJwt(jwt({ iss: "https://evil.example.com" }), opts)).toThrow(PubSubAuthError);
    expect(() => verifyPubSubJwt(jwt({ exp: 1 }), opts)).toThrow(PubSubAuthError);
    expect(() => verifyPubSubJwt(jwt({}, "k2"), opts)).toThrow(PubSubAuthError);
    const [h, p] = jwt({}).split(".");
    expect(() => verifyPubSubJwt(`${h}.${p}.${b64u("bad")}`, opts)).toThrow(PubSubAuthError);
  });
});

describe("user choice billing reports", () => {
  it("external transaction body", () => {
    const b = externalTransactionBody({ externalTransactionToken: "ext-tok", preTaxPaise: 229900, taxPaise: 41382, transactionTime: new Date("2026-12-08T10:00:00Z") });
    expect(b).toEqual({
      originalPreTaxAmount: { priceMicros: "2299000000", currency: "INR" },
      originalTaxAmount: { priceMicros: "413820000", currency: "INR" },
      transactionTime: "2026-12-08T10:00:00.000Z",
      recurringTransaction: { externalTransactionToken: "ext-tok", externalSubscription: { subscriptionType: "PREPAID" } },
      userTaxAddress: { regionCode: "IN" },
    });
    expect(externalTransactionId("1f0c2b9e-aaaa-bbbb-cccc-111122223333")).toBe("1f0c2b9eaaaabbbbcccc111122223333");
  });
  it("refund report: full and partial", () => {
    expect(externalRefundBody({ refundTime: new Date("2026-12-09T00:00:00Z"), full: true, refundId: "r-1", preTaxPaise: 0 })).toEqual({ refundTime: "2026-12-09T00:00:00.000Z", fullRefund: {} });
    expect(externalRefundBody({ refundTime: new Date("2026-12-09T00:00:00Z"), full: false, refundId: "r-1", preTaxPaise: 10000 })).toEqual({ refundTime: "2026-12-09T00:00:00.000Z", partialRefund: { refundId: "r1", refundPreTaxAmount: { priceMicros: "100000000", currency: "INR" } } });
  });
  it("Google's service fee is 4 points lower than Play", () => {
    expect(alternativeFeePercent(15)).toBe(11);
  });
});
