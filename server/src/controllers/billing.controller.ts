import type { Request, Response } from "express";
import { z } from "zod";
import { RATE_LIMITS, REASONS } from "../config/constants";
import { FAMILIES } from "../lib/billing/catalog";
import { fail } from "../lib/errors";
import { idParam, paged, pagination } from "../lib/http";
import { sendStoredFile } from "../lib/uploads";
import { prisma } from "../lib/prisma";
import { consumeRateLimit } from "../lib/rateLimit";
import { parseInput } from "../lib/validation";
import { me } from "../middleware/auth";
import { AccountError, applyReferral, billingMe, history, myReferral, plansCatalog, redeemCoupon, scheduleDowngrade, setBillingGstin, setCancelAtPeriodEnd } from "../services/billing/account";
import { CouponFailure } from "../services/billing/couponService";
import { renewFreeListing } from "../services/billing/hooks";
import { renderInvoicePdf } from "../services/billing/invoices";
import { channelOf } from "../lib/billing/channels";
import { AppleError, appleNotification, createAppleIntent, verifyApplePurchase } from "../services/billing/apple";
import { createGoogleIntent, GoogleError, googleAlternative, googleRtdn, verifyGooglePurchase } from "../services/billing/google";
import { CheckoutError, createCheckout, presentOrder, verifyCheckout } from "../services/billing/orders";
import { QuoteError, quoteFor, quoteSchema } from "../services/billing/quote";

/*
 * Landlord billing: quote → checkout → verify. Prices always come from the server.
 * Error codes (errorCode): QUOTE_INVALID, COUPON_INVALID (details.code = coupon reason),
 * PAYMENTS_NOT_CONFIGURED, PAYMENT_NOT_VERIFIED, PAYMENT_PENDING, PAYMENT_FAILED.
 */

function landlord(req: Request) {
  const u = me(req);
  if (![u.role, ...u.roles].includes("LANDLORD")) fail("permission-denied", REASONS.PERMISSION_DENIED, "Plans are for landlord accounts.");
  return u;
}

function billingFail(e: unknown): never {
  if (e instanceof QuoteError) fail("invalid-argument", REASONS.QUOTE_INVALID, e.message, { code: e.code });
  if (e instanceof CouponFailure) fail("invalid-argument", REASONS.COUPON_INVALID, e.message, { code: e.code });
  if (e instanceof AccountError) {
    if (e.code === "NO_PLAN") fail("failed-precondition", REASONS.INVALID_STATE, e.message, { code: e.code });
    fail("invalid-argument", REASONS.INVALID_INPUT, e.message, { code: e.code });
  }
  if (e instanceof CheckoutError) {
    switch (e.code) {
      case "GATEWAY_NOT_CONFIGURED":
      case "GATEWAY_ERROR":
        fail("unavailable", REASONS.PAYMENTS_NOT_CONFIGURED, e.message);
      case "ORDER_NOT_FOUND":
        fail("not-found", REASONS.NOT_FOUND, e.message);
      case "SIGNATURE_INVALID":
        fail("invalid-argument", REASONS.PAYMENT_NOT_VERIFIED, e.message);
      case "PAYMENT_PENDING":
        fail("failed-precondition", REASONS.PAYMENT_PENDING, e.message);
      default:
        fail("unprocessable", REASONS.PAYMENT_FAILED, e.message);
    }
  }
  throw e;
}

/** POST /api/v1/billing/quote — price breakup. A bad coupon doesn't fail: it comes back in couponError. */
export async function quote(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  await consumeRateLimit(`billing-quote:${u.id}`, RATE_LIMITS.BILLING_QUOTE.limit, RATE_LIMITS.BILLING_QUOTE.windowMs);
  const input = parseInput(quoteSchema, req.body);
  try {
    res.json(await quoteFor(u.id, input));
  } catch (e) {
    billingFail(e);
  }
}

/** POST /api/v1/billing/checkout — header Idempotency-Key (recommended). Total 0 → status PAID at once. */
export async function checkout(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  await consumeRateLimit(`billing-checkout:${u.id}`, RATE_LIMITS.BILLING_CHECKOUT.limit, RATE_LIMITS.BILLING_CHECKOUT.windowMs);
  const input = parseInput(quoteSchema, req.body);
  // Website checkout only: apps buy through Google Play / the App Store (Android Razorpay only via /google/alternative).
  if (input.platform && input.platform !== "web") fail("invalid-argument", REASONS.QUOTE_INVALID, "Use the store purchase in the app.", { code: "STORE_CHANNEL" });
  const key = req.get("idempotency-key")?.trim().slice(0, 64) || null;
  try {
    const out = await createCheckout(u.id, input, key);
    res.locals.message = out.status === "PAID" ? "Activated" : "Checkout started";
    res.status(201).json(out);
  } catch (e) {
    billingFail(e);
  }
}

const verifySchema = z.object({ razorpayPaymentId: z.string().trim().min(5).max(64), razorpayOrderId: z.string().trim().min(5).max(64), razorpaySignature: z.string().trim().min(10).max(200) }).strict();

/** POST /api/v1/billing/checkout/:id/verify — after the Razorpay success callback. */
export async function verify(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const id = idParam(req);
  const input = parseInput(verifySchema, req.body);
  try {
    const order = await verifyCheckout(u.id, id, { paymentId: input.razorpayPaymentId, gatewayOrderId: input.razorpayOrderId, signature: input.razorpaySignature });
    res.locals.message = "Payment successful";
    res.json({ order: presentOrder(order) });
  } catch (e) {
    billingFail(e);
  }
}

/** GET /api/v1/billing/orders/:id — poll after a pending payment. */
export async function orderStatus(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const o = await prisma.billingOrder.findFirst({ where: { id: idParam(req), userId: u.id } });
  if (!o) fail("not-found", REASONS.NOT_FOUND, "Order not found.");
  res.json({ order: presentOrder(o) });
}

const familySchema = z.enum(FAMILIES);
const run = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    billingFail(e);
  }
};

/** GET /api/v1/billing/me — plans per family, free property, features, credits, banner. */
export async function getMe(req: Request, res: Response): Promise<void> {
  const data = await billingMe(landlord(req).id);
  // Apps call this when they come back to the foreground: a plan bought on the website must show at once.
  noStore(res);
  res.json(data);
}

/** Never cached by the app, a proxy or a CDN. */
export function noStore(res: Response): void {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
}

/** GET /api/v1/billing/plans — plans and add-ons with prices (paise). */
export async function getPlans(req: Request, res: Response): Promise<void> {
  landlord(req);
  res.json(await plansCatalog(channelOf(req.query.platform)));
}

/** GET /api/v1/billing/history?page=&pageSize= */
export async function getHistory(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const p = pagination(req);
  const h = await history(u.id, p.skip, p.take);
  res.json(paged(h.items, h.total, p));
}

/** GET /api/v1/billing/invoices/:id/pdf */
export async function invoicePdf(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const inv = await prisma.billingInvoice.findFirst({ where: { id: idParam(req), userId: u.id } });
  if (!inv) fail("not-found", REASONS.NOT_FOUND, "Invoice not found.");
  const rel = inv.pdfPath ?? (await renderInvoicePdf(inv.id));
  sendStoredFile(res, rel, "application/pdf", `${inv.number.replace(/\//g, "-")}.pdf`);
}

const codeSchema = z.object({ code: z.string().trim().min(4).max(40) }).strict();

/** POST /api/v1/billing/redeem — free plan / free add-on / extra days coupons. */
export async function redeem(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const { code } = parseInput(codeSchema, req.body);
  const out = await run(() => redeemCoupon(u.id, code));
  res.locals.message = "Coupon applied";
  res.json(out);
}

/** GET /api/v1/billing/referral */
export async function getReferral(req: Request, res: Response): Promise<void> {
  res.json(await myReferral(landlord(req).id));
}

/** POST /api/v1/billing/referral/apply */
export async function postReferral(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const { code } = parseInput(codeSchema, req.body);
  const out = await run(() => applyReferral(u.id, code));
  res.locals.message = "Referral code added";
  res.json(out);
}

/** POST /api/v1/billing/subscriptions/:family/cancel | /resume — at the end of the period. */
export async function cancelPlan(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const family = parseInput(familySchema, req.params.family);
  await run(() => setCancelAtPeriodEnd(u.id, family, true));
  res.locals.message = "Your plan will end on its end date";
  res.json(await billingMe(u.id));
}
export async function resumePlan(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const family = parseInput(familySchema, req.params.family);
  await run(() => setCancelAtPeriodEnd(u.id, family, false));
  res.locals.message = "Your plan will continue";
  res.json(await billingMe(u.id));
}

/** PUT /api/v1/billing/subscriptions/:family/auto-renew — needs a UPI / card mandate (not available yet). */
export async function putAutoRenew(req: Request, res: Response): Promise<void> {
  landlord(req);
  parseInput(z.object({ autoRenew: z.boolean() }).strict(), req.body);
  fail("failed-precondition", REASONS.FEATURE_DISABLED, "Automatic renewal isn't available yet. We'll remind you before your plan ends.", { feature: "auto_renew" });
}

/** PUT /api/v1/billing/subscriptions/:family/scheduled-change  { planCode | null } */
export async function putScheduledChange(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const family = parseInput(familySchema, req.params.family);
  const { planCode } = parseInput(z.object({ planCode: z.string().trim().min(2).max(30).nullable() }).strict(), req.body);
  await run(() => scheduleDowngrade(u.id, family, planCode));
  res.locals.message = planCode ? "Plan change scheduled" : "Scheduled change removed";
  res.json(await billingMe(u.id));
}

/** POST /api/v1/billing/free-listing/renew — the one free renewal of the free listing. */
export async function renewFree(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  try {
    await renewFreeListing(u.id);
  } catch {
    fail("payment-required", REASONS.PLAN_REQUIRED, "Your free listing can't be renewed again. Choose a plan to keep it live.", { feature: "listing", suggestedPlan: "STARTER", reason: "FREE_USED_UP" });
  }
  res.locals.message = "Free listing renewed";
  res.json(await billingMe(u.id));
}

/** PUT /api/v1/billing/gstin  { gstin | null } — printed on future invoices. */
export async function putGstin(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const { gstin } = parseInput(z.object({ gstin: z.string().trim().max(15).nullable() }).strict(), req.body);
  const out = await run(() => setBillingGstin(u.id, gstin));
  res.locals.message = "GSTIN saved";
  res.json(out);
}

/* Apple In-App Purchase (iOS). Errors: 400 bad transaction, 404 order not found, 409 mismatch; never 403 / 412. */
function appleFail(e: unknown): never {
  if (e instanceof AppleError) {
    if (e.status === 404) fail("not-found", REASONS.NOT_FOUND, e.message, { code: e.code });
    if (e.status === 409) fail("already-exists", REASONS.CONFLICT, e.message, { code: e.code });
    if (e.status === 503) fail("unavailable", REASONS.PAYMENTS_NOT_CONFIGURED, e.message, { code: e.code });
    fail("invalid-argument", REASONS.APPLE_TRANSACTION_INVALID, e.message, { code: e.code });
  }
  if (e instanceof QuoteError) fail("invalid-argument", REASONS.QUOTE_INVALID, e.message, { code: e.code });
  throw e;
}

const appleIntentSchema = z.object({ planCode: z.string().trim().min(2).max(30), periodMonths: z.coerce.number().int().min(1).max(60), productId: z.string().trim().min(3).max(150) }).strict();

/** POST /api/v1/billing/apple/intent → { orderId, appAccountToken } */
export async function appleIntent(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  await consumeRateLimit(`billing-checkout:${u.id}`, RATE_LIMITS.BILLING_CHECKOUT.limit, RATE_LIMITS.BILLING_CHECKOUT.windowMs);
  const input = parseInput(appleIntentSchema, req.body);
  try {
    res.status(201).json(await createAppleIntent(u.id, input));
  } catch (e) {
    appleFail(e);
  }
}

const appleVerifySchema = z.object({ signedTransaction: z.string().min(20).max(20_000), orderId: z.string().uuid().nullable().optional() }).strict();

/** POST /api/v1/billing/apple/verify → same data as GET /billing/me */
export async function appleVerify(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const input = parseInput(appleVerifySchema, req.body);
  try {
    const me = await verifyApplePurchase(u.id, input);
    res.locals.message = "Payment successful";
    res.json(me);
  } catch (e) {
    appleFail(e);
  }
}

/** POST /api/v1/billing/apple/notifications (public, signed by Apple). */
export async function appleNotifications(req: Request, res: Response): Promise<void> {
  const status = await appleNotification(req.body);
  res.status(status).json({ ok: status === 200 });
}

/* Google Play Billing (Android, user choice billing). Errors: 400 invalid token, 404 order, 409 mismatch. */
function googleFail(e: unknown): never {
  if (e instanceof GoogleError) {
    if (e.status === 404) fail("not-found", REASONS.NOT_FOUND, e.message, { code: e.code });
    if (e.status === 409) fail("already-exists", REASONS.CONFLICT, e.message, { code: e.code });
    if (e.status === 503) fail("unavailable", REASONS.PAYMENTS_NOT_CONFIGURED, e.message, { code: e.code });
    fail("invalid-argument", REASONS.GOOGLE_PURCHASE_INVALID, e.message, { code: e.code });
  }
  if (e instanceof QuoteError || e instanceof CouponFailure || e instanceof CheckoutError) billingFail(e);
  throw e;
}

const googleIntentSchema = z.object({ planCode: z.string().trim().min(2).max(30), periodMonths: z.coerce.number().int().min(1).max(60) }).strict();

/** POST /api/v1/billing/google/intent → { orderId, obfuscatedAccountId, productId, basePlanId } */
export async function googleIntent(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  await consumeRateLimit(`billing-checkout:${u.id}`, RATE_LIMITS.BILLING_CHECKOUT.limit, RATE_LIMITS.BILLING_CHECKOUT.windowMs);
  const input = parseInput(googleIntentSchema, req.body);
  try {
    res.status(201).json(await createGoogleIntent(u.id, input));
  } catch (e) {
    googleFail(e);
  }
}

const googleVerifySchema = z.object({ purchaseToken: z.string().trim().min(10).max(4000), productId: z.string().trim().min(1).max(150), orderId: z.string().uuid().nullable().optional() }).strict();

/** POST /api/v1/billing/google/verify → 200 me, or 202 { pending: true } */
export async function googleVerify(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  const input = parseInput(googleVerifySchema, req.body);
  try {
    const out = await verifyGooglePurchase(u.id, input);
    noStore(res);
    if ("pending" in out) {
      res.locals.message = "Payment pending";
      res.status(202).json(out);
      return;
    }
    res.locals.message = "Payment successful";
    res.json(out);
  } catch (e) {
    googleFail(e);
  }
}

const googleAltSchema = z.object({ orderId: z.string().uuid(), externalTransactionToken: z.string().trim().min(10).max(4000), couponCode: z.string().trim().max(40).optional() }).strict();

/** POST /api/v1/billing/google/alternative → same data as POST /billing/checkout (Razorpay). */
export async function googleAlt(req: Request, res: Response): Promise<void> {
  const u = landlord(req);
  await consumeRateLimit(`billing-checkout:${u.id}`, RATE_LIMITS.BILLING_CHECKOUT.limit, RATE_LIMITS.BILLING_CHECKOUT.windowMs);
  const input = parseInput(googleAltSchema, req.body);
  try {
    const out = await googleAlternative(u.id, input);
    res.locals.message = out.status === "PAID" ? "Activated" : "Checkout started";
    res.status(201).json(out);
  } catch (e) {
    googleFail(e);
  }
}

/** POST /api/v1/billing/google/rtdn (Pub/Sub push, OIDC token in Authorization). */
export async function googleRtdnHook(req: Request, res: Response): Promise<void> {
  const status = await googleRtdn(req.get("authorization"), req.body);
  res.status(status).json({ ok: status === 200 });
}
