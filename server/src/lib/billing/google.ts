import { createHash, createHmac, createPublicKey, verify as verifySignature, type JsonWebKey } from "node:crypto";

/*
 * Google Play Billing rules (pure): purchase checks, RTDN parsing, Pub/Sub push JWT checks and the
 * external transaction (user choice billing) request bodies. The service does the I/O.
 * Never log purchase tokens, external transaction tokens, order ids or amounts.
 */

/** obfuscatedAccountId for BillingFlowParams: HMAC of the user id (hex, 64 chars, no personal data). */
export function playAccountIdFor(userId: string, secret: string): string {
  return createHmac("sha256", secret).update(`play:${userId}`).digest("hex");
}

/** Purchase tokens are stored, but looked up by their SHA-256. */
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export interface Money {
  currencyCode?: string;
  units?: string | number;
  nanos?: number;
}

/** purchases.subscriptionsv2.get (the fields we use). */
export interface PlaySubscription {
  subscriptionState?: string;
  acknowledgementState?: string;
  startTime?: string;
  regionCode?: string;
  testPurchase?: Record<string, never>;
  linkedPurchaseToken?: string;
  latestOrderId?: string;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string; obfuscatedExternalProfileId?: string };
  lineItems?: Array<{
    productId?: string;
    expiryTime?: string;
    latestSuccessfulOrderId?: string;
    offerDetails?: { basePlanId?: string; offerId?: string };
    autoRenewingPlan?: { recurringPrice?: Money };
    prepaidPlan?: { allowExtendAfterTime?: string };
  }>;
}

/** Money → paise (minor units). */
export function moneyToMinor(m: Money | undefined): number | null {
  if (!m || m.units == null) return null;
  const units = Number(m.units);
  if (!Number.isFinite(units)) return null;
  return Math.round(units * 100 + (m.nanos ?? 0) / 10_000_000);
}

export type GoogleDecision =
  | { action: "ALREADY_DONE"; orderId: string }
  | { action: "PENDING" }
  | { action: "FULFIL"; orderId: string; googleOrderId: string | null; acknowledged: boolean; basePlanId: string | null }
  | { action: "ERROR"; status: 400 | 404 | 409; code: "PRODUCT_MISMATCH" | "USER_MISMATCH" | "NOT_ACTIVE" | "ORDER_NOT_FOUND" | "ORDER_MISMATCH" | "TOKEN_USED"; message: string };

export interface GoogleOrderView {
  id: string;
  userId: string;
  status: string;
  gateway: string;
  storeProductId: string | null;
  storeBasePlanId: string | null;
  createdAt: Date;
}

/**
 * POST /billing/google/verify (also RTDN SUBSCRIPTION_PURCHASED). Idempotent on the purchase token.
 * `orders`: this user's CREATED Google orders (newest first); the app's orderId is used when given.
 */
export function decideGoogleVerify(i: {
  userId: string;
  playAccountId: string | null;
  productId: string;
  orderIdFromApp?: string | null;
  purchase: PlaySubscription;
  orders: GoogleOrderView[];
  existingPayment: { orderId: string; orderUserId: string } | null;
}): GoogleDecision {
  if (i.existingPayment) {
    if (i.existingPayment.orderUserId === i.userId) return { action: "ALREADY_DONE", orderId: i.existingPayment.orderId };
    return { action: "ERROR", status: 409, code: "TOKEN_USED", message: "This purchase belongs to another account." };
  }
  const line = i.purchase.lineItems?.find((l) => l.productId === i.productId);
  if (!line) return { action: "ERROR", status: 409, code: "PRODUCT_MISMATCH", message: "This purchase is for a different plan." };
  const owner = i.purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  if (!i.playAccountId || owner !== i.playAccountId) return { action: "ERROR", status: 409, code: "USER_MISMATCH", message: "This purchase was made from another SafeRent account." };
  const state = i.purchase.subscriptionState;
  if (state === "SUBSCRIPTION_STATE_PENDING") return { action: "PENDING" };
  if (state !== "SUBSCRIPTION_STATE_ACTIVE" && state !== "SUBSCRIPTION_STATE_IN_GRACE_PERIOD") return { action: "ERROR", status: 409, code: "NOT_ACTIVE", message: "This purchase isn't active." };
  const basePlanId = line.offerDetails?.basePlanId ?? null;
  const fits = (o: GoogleOrderView) => o.userId === i.userId && o.gateway === "GOOGLE_PLAY" && o.storeProductId === i.productId && (!basePlanId || !o.storeBasePlanId || o.storeBasePlanId === basePlanId);
  let order: GoogleOrderView | undefined;
  if (i.orderIdFromApp) {
    order = i.orders.find((o) => o.id === i.orderIdFromApp);
    if (!order) return { action: "ERROR", status: 404, code: "ORDER_NOT_FOUND", message: "We couldn't find the order for this purchase. Contact support if money was taken." };
    if (!fits(order)) return { action: "ERROR", status: 409, code: "ORDER_MISMATCH", message: "This purchase is for a different order." };
  } else {
    order = [...i.orders].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).find((o) => o.status === "CREATED" && fits(o));
    if (!order) return { action: "ERROR", status: 404, code: "ORDER_NOT_FOUND", message: "We couldn't find the order for this purchase. Contact support if money was taken." };
  }
  return { action: "FULFIL", orderId: order.id, googleOrderId: line.latestSuccessfulOrderId ?? i.purchase.latestOrderId ?? null, acknowledged: i.purchase.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED", basePlanId };
}

/* ───────────── Real time developer notifications (Pub/Sub push) ───────────── */

export const SUB_TYPES: Record<number, string> = {
  1: "SUBSCRIPTION_RECOVERED",
  2: "SUBSCRIPTION_RENEWED",
  3: "SUBSCRIPTION_CANCELED",
  4: "SUBSCRIPTION_PURCHASED",
  5: "SUBSCRIPTION_ON_HOLD",
  6: "SUBSCRIPTION_IN_GRACE_PERIOD",
  7: "SUBSCRIPTION_RESTARTED",
  8: "SUBSCRIPTION_PRICE_CHANGE_CONFIRMED",
  9: "SUBSCRIPTION_DEFERRED",
  10: "SUBSCRIPTION_PAUSED",
  11: "SUBSCRIPTION_PAUSE_SCHEDULE_CHANGED",
  12: "SUBSCRIPTION_REVOKED",
  13: "SUBSCRIPTION_EXPIRED",
  20: "SUBSCRIPTION_PENDING_PURCHASE_CANCELED",
};

export interface Rtdn {
  messageId: string;
  packageName: string | null;
  kind: "SUBSCRIPTION" | "VOIDED" | "TEST" | "OTHER";
  type: string;
  purchaseToken: string | null;
  productId: string | null;
}

/** Pub/Sub push body → notification. null when it isn't a Pub/Sub message. */
export function parseRtdn(body: unknown): Rtdn | null {
  const msg = (body as { message?: { data?: unknown; messageId?: unknown; message_id?: unknown } } | null)?.message;
  const messageId = String(msg?.messageId ?? msg?.message_id ?? "").slice(0, 80);
  if (!messageId || typeof msg?.data !== "string") return null;
  let d: {
    packageName?: string;
    subscriptionNotification?: { notificationType?: number; purchaseToken?: string; subscriptionId?: string };
    voidedPurchaseNotification?: { purchaseToken?: string };
    testNotification?: unknown;
  };
  try {
    d = JSON.parse(Buffer.from(msg.data, "base64").toString("utf8"));
  } catch {
    return null;
  }
  const base = { messageId, packageName: d.packageName ?? null };
  if (d.subscriptionNotification) {
    const n = d.subscriptionNotification;
    return { ...base, kind: "SUBSCRIPTION", type: SUB_TYPES[Number(n.notificationType)] ?? `SUBSCRIPTION_${n.notificationType}`, purchaseToken: n.purchaseToken ?? null, productId: n.subscriptionId ?? null };
  }
  if (d.voidedPurchaseNotification) return { ...base, kind: "VOIDED", type: "VOIDED_PURCHASE", purchaseToken: d.voidedPurchaseNotification.purchaseToken ?? null, productId: null };
  if (d.testNotification) return { ...base, kind: "TEST", type: "TEST", purchaseToken: null, productId: null };
  return { ...base, kind: "OTHER", type: "OTHER", purchaseToken: null, productId: null };
}

export class PubSubAuthError extends Error {}

const b64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/**
 * Pub/Sub push OIDC token (Authorization: Bearer <jwt>): RS256 signed by Google, issuer Google, audience
 * our endpoint, email = the push service account (verified), not expired.
 */
export function verifyPubSubJwt(token: string, opts: { jwks: Array<JsonWebKey & { kid?: string }>; audience: string; email: string; now?: Date }): { email: string } {
  const parts = token.split(".");
  if (parts.length !== 3) throw new PubSubAuthError("malformed");
  let header: { alg?: string; kid?: string };
  let claims: { iss?: string; aud?: string; email?: string; email_verified?: boolean; exp?: number; iat?: number };
  try {
    header = JSON.parse(b64url(parts[0]!).toString("utf8"));
    claims = JSON.parse(b64url(parts[1]!).toString("utf8"));
  } catch {
    throw new PubSubAuthError("malformed");
  }
  if (header.alg !== "RS256") throw new PubSubAuthError("alg");
  const jwk = opts.jwks.find((k) => k.kid === header.kid);
  if (!jwk) throw new PubSubAuthError("kid");
  const ok = verifySignature("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk, format: "jwk" }), b64url(parts[2]!));
  if (!ok) throw new PubSubAuthError("signature");
  const now = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") throw new PubSubAuthError("issuer");
  if (claims.aud !== opts.audience) throw new PubSubAuthError("audience");
  if (!claims.email || claims.email !== opts.email || claims.email_verified !== true) throw new PubSubAuthError("email");
  if (typeof claims.exp !== "number" || claims.exp < now - 60) throw new PubSubAuthError("expired");
  return { email: claims.email };
}

/* ───────────── User choice billing: external transactions ───────────── */

const micros = (paise: number) => String(BigInt(Math.round(paise)) * 10_000n);

/** externalTransactionId: our order id without dashes (unique per transaction). */
export const externalTransactionId = (orderId: string) => orderId.replace(/-/g, "").slice(0, 63);

/** Body of externaltransactions.createexternaltransaction for a Razorpay payment picked on the choice screen. */
export function externalTransactionBody(i: { externalTransactionToken: string; preTaxPaise: number; taxPaise: number; transactionTime: Date }) {
  return {
    originalPreTaxAmount: { priceMicros: micros(i.preTaxPaise), currency: "INR" },
    originalTaxAmount: { priceMicros: micros(i.taxPaise), currency: "INR" },
    transactionTime: i.transactionTime.toISOString(),
    // Prepaid plan: one payment for a fixed period.
    recurringTransaction: { externalTransactionToken: i.externalTransactionToken, externalSubscription: { subscriptionType: "PREPAID" } },
    userTaxAddress: { regionCode: "IN" },
  };
}

/** Body of externaltransactions.refundexternaltransaction. */
export function externalRefundBody(i: { refundTime: Date; full: boolean; refundId: string; preTaxPaise: number }) {
  return i.full
    ? { refundTime: i.refundTime.toISOString(), fullRefund: {} }
    : { refundTime: i.refundTime.toISOString(), partialRefund: { refundId: i.refundId.replace(/-/g, "").slice(0, 63), refundPreTaxAmount: { priceMicros: micros(i.preTaxPaise), currency: "INR" } } };
}

/** Google's service fee on a Razorpay payment picked on the choice screen: Play fee minus 4 points. */
export const alternativeFeePercent = (playFeePercent: number) => Math.max(0, playFeePercent - 4);
