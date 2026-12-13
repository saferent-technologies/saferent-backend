import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { decryptText } from "../../controllers/identityDocs.controller";
import { env } from "../../config/env";
import { alternativeFeePercent, decideGoogleVerify, externalRefundBody, externalTransactionBody, externalTransactionId, moneyToMinor, parseRtdn, playAccountIdFor, PubSubAuthError, tokenHash, verifyPubSubJwt } from "../../lib/billing/google";
import { GooglePlayError, googleJwks, playApi, type ServiceAccount } from "../../lib/googlePlay";
import { prisma } from "../../lib/prisma";
import { billingMe } from "./account";
import { billingGateway } from "./gateway";
import { reserveRedemption } from "./couponService";
import { checkoutView, fulfillOrder, orderItems } from "./orders";
import { quoteFor } from "./quote";
import { onRefundUpdate } from "./refunds";
import { billingSettings } from "./settings";
import { num, planWithVersion } from "./state";
import { inAppSalesOn, offeredPeriods } from "./storeProducts";

/*
 * Android: Google Play Billing with user choice billing (India).
 *   intent → Play billing flow (obfuscatedAccountId) → verify (or RTDN) → plan activated like a Razorpay
 *   payment → acknowledged on the server (job retries; unacknowledged purchases are refunded by Google).
 *   Choice screen → Razorpay: alternative → Razorpay checkout → existing verify → reported to Google as an
 *   external transaction within 24 hours (job); refunds reported too.
 * Logs: internal user ids, event names, outcomes. Never tokens, order / payment ids or amounts.
 */

export class GoogleError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409 | 503,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Service account key: portal (encrypted) first, then GOOGLE_PLAY_SERVICE_ACCOUNT_FILE. */
export async function playServiceAccount(): Promise<ServiceAccount | null> {
  const row = await prisma.billingSetting.findUnique({ where: { key: "google_service_account_enc" } });
  let raw = decryptText((row?.value as string | undefined) ?? null);
  if (!raw && env.GOOGLE_PLAY_SERVICE_ACCOUNT_FILE) {
    try {
      raw = readFileSync(env.GOOGLE_PLAY_SERVICE_ACCOUNT_FILE, "utf8");
    } catch {
      raw = null;
    }
  }
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as ServiceAccount;
    return j.client_email && j.private_key ? j : null;
  } catch {
    return null;
  }
}

async function api() {
  const sa = await playServiceAccount();
  if (!sa) throw new GoogleError(503, "GOOGLE_NOT_CONFIGURED", "Google Play purchases can't be checked right now. Please try again later.");
  return playApi(sa, (await billingSettings()).google_package_name);
}

const secret = () => env.PLAY_ACCOUNT_SECRET || env.OTP_PEPPER;

/** obfuscatedAccountId of a user, created on first use. */
export async function playAccountIdOf(userId: string): Promise<string> {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { playAccountId: true } });
  if (u.playAccountId) return u.playAccountId;
  const id = playAccountIdFor(userId, secret());
  await prisma.user.update({ where: { id: userId }, data: { playAccountId: id } });
  return id;
}

/** POST /billing/google/intent { planCode, periodMonths } → { orderId, obfuscatedAccountId, productId, basePlanId } */
export async function createGoogleIntent(userId: string, input: { planCode: string; periodMonths: number }) {
  if (!(await inAppSalesOn("ANDROID"))) throw new GoogleError(503, "IN_APP_OFF", "Plans can't be bought in the app right now.");
  const pv = await planWithVersion(input.planCode);
  const offered = pv ? (await offeredPeriods(pv.version, "ANDROID")).find((p) => p.months === input.periodMonths) : null;
  if (!pv || !offered?.store) throw new GoogleError(409, "PRODUCT_MISMATCH", "This plan period isn't sold on Google Play.");
  const q = await quoteFor(userId, { kind: "PLAN", planCode: input.planCode, periodMonths: input.periodMonths, platform: "android" });
  const s = await billingSettings();
  const order = await prisma.billingOrder.create({
    data: {
      userId,
      purpose: q.purpose,
      family: q.family,
      items: { ...orderItems(q), store: "GOOGLE_PLAY" } as unknown as Prisma.InputJsonValue,
      subtotalPaise: BigInt(q.breakup.subtotalPaise),
      discountPaise: BigInt(0),
      taxablePaise: BigInt(q.breakup.taxablePaise),
      gstPaise: BigInt(q.breakup.gstPaise),
      totalPaise: BigInt(q.breakup.totalPaise),
      gateway: "GOOGLE_PLAY",
      channel: "ANDROID",
      status: "CREATED",
      // Pending payments (cash, some UPI) can take days.
      expiresAt: new Date(Date.now() + Math.max(s.order_expiry_minutes, 7 * 24 * 60) * 60_000),
      storeProductId: offered.store.productId,
      storeBasePlanId: offered.store.basePlanId,
    },
  });
  console.info("[billing] google intent created", { userId });
  return { orderId: order.id, obfuscatedAccountId: await playAccountIdOf(userId), productId: offered.store.productId, basePlanId: offered.store.basePlanId };
}

async function fetchPurchase(purchaseToken: string) {
  try {
    return await (await api()).subscription(purchaseToken);
  } catch (e) {
    if (e instanceof GooglePlayError && (e.status === 400 || e.status === 404 || e.status === 410)) throw new GoogleError(400, "GOOGLE_TOKEN_INVALID", "This Google Play purchase isn't valid.");
    if (e instanceof GooglePlayError) throw new GoogleError(503, "GOOGLE_UNAVAILABLE", "Google Play can't be reached right now. Please try again.");
    throw e;
  }
}

/** Checks a purchase and activates the plan. "PENDING" while Google waits for the payment. */
async function processPurchase(userId: string, purchaseToken: string, productId: string, orderIdFromApp: string | null): Promise<"PENDING" | "DONE"> {
  const hash = tokenHash(purchaseToken);
  const existing = await prisma.billingPayment.findUnique({ where: { purchaseTokenHash: hash }, include: { order: { select: { id: true, userId: true } } } });
  if (existing) {
    if (existing.order.userId !== userId) throw new GoogleError(409, "TOKEN_USED", "This purchase belongs to another account.");
    return "DONE";
  }
  const purchase = await fetchPurchase(purchaseToken);
  const [user, orders] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { playAccountId: true } }),
    prisma.billingOrder.findMany({ where: { userId, gateway: "GOOGLE_PLAY", ...(orderIdFromApp ? {} : { status: "CREATED" }) }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, userId: true, status: true, gateway: true, storeProductId: true, storeBasePlanId: true, createdAt: true } }),
  ]);
  const d = decideGoogleVerify({ userId, playAccountId: user.playAccountId, productId, orderIdFromApp, purchase, orders, existingPayment: null });
  if (d.action === "ERROR") throw new GoogleError(d.status, d.code, d.message);
  if (d.action === "PENDING") return "PENDING";
  if (d.action === "ALREADY_DONE") return "DONE";
  const s = await billingSettings();
  const order = await prisma.billingOrder.findUniqueOrThrow({ where: { id: d.orderId } });
  const line = purchase.lineItems?.find((l) => l.productId === productId);
  const charged = moneyToMinor(line?.autoRenewingPlan?.recurringPrice);
  const amount = charged ?? num(order.totalPaise);
  await fulfillOrder(order.id, {
    gatewayPaymentId: d.googleOrderId ? d.googleOrderId.slice(0, 64) : null,
    method: "GOOGLE_PLAY",
    amountPaise: amount,
    source: "GOOGLE_PLAY",
    capturedAt: new Date(),
    rawStatus: (purchase.subscriptionState ?? "ACTIVE").replace("SUBSCRIPTION_STATE_", "").slice(0, 30),
    store: { currency: line?.autoRenewingPlan?.recurringPrice?.currencyCode ?? "INR", environment: purchase.testPurchase ? "Test" : "Production", feePaise: Math.round((amount * s.google_fee_percent) / 100), purchaseToken, purchaseTokenHash: hash },
  });
  if (d.acknowledged) await prisma.billingPayment.updateMany({ where: { purchaseTokenHash: hash }, data: { acknowledgedAt: new Date() } });
  else await acknowledgeOne(hash).catch(() => undefined);
  return "DONE";
}

/** POST /billing/google/verify → 200 me | 202 { pending: true } */
export async function verifyGooglePurchase(userId: string, input: { purchaseToken: string; productId: string; orderId?: string | null }) {
  const r = await processPurchase(userId, input.purchaseToken, input.productId, input.orderId ?? null);
  if (r === "PENDING") return { pending: true as const };
  return billingMe(userId);
}

/** Acknowledge one Play purchase on the server. */
async function acknowledgeOne(hash: string): Promise<boolean> {
  const pay = await prisma.billingPayment.findUnique({ where: { purchaseTokenHash: hash }, include: { order: { select: { storeProductId: true } } } });
  if (!pay?.purchaseToken || pay.acknowledgedAt || !pay.order.storeProductId) return !!pay?.acknowledgedAt;
  try {
    await (await api()).acknowledge(pay.order.storeProductId, pay.purchaseToken);
    await prisma.billingPayment.update({ where: { id: pay.id }, data: { acknowledgedAt: new Date(), ackAttempts: { increment: 1 } } });
    return true;
  } catch (e) {
    // Already acknowledged (400) counts as done when Google says so on the next read.
    await prisma.billingPayment.update({ where: { id: pay.id }, data: { ackAttempts: { increment: 1 } } });
    if (e instanceof GooglePlayError && e.status === 400) {
      const p = await (await api()).subscription(pay.purchaseToken).catch(() => null);
      if (p?.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED") {
        await prisma.billingPayment.update({ where: { id: pay.id }, data: { acknowledgedAt: new Date() } });
        return true;
      }
    }
    return false;
  }
}

/** Job: acknowledge Play purchases that are not acknowledged yet (Google refunds them after 3 days). */
export async function acknowledgePending(): Promise<number> {
  const rows = await prisma.billingPayment.findMany({ where: { source: "GOOGLE_PLAY", acknowledgedAt: null, purchaseTokenHash: { not: null }, status: { not: "REFUNDED" }, ackAttempts: { lt: 50 } }, select: { purchaseTokenHash: true }, take: 100 });
  let ok = 0;
  for (const r of rows) if (await acknowledgeOne(r.purchaseTokenHash!)) ok++;
  if (rows.length) console.info("[billing] google acknowledge run", { tried: rows.length, ok });
  return ok;
}

/**
 * POST /billing/google/alternative { orderId, externalTransactionToken, couponCode? }: the user picked
 * Razorpay on Google's choice screen. Same Android price (a coupon may apply here); returns the same data
 * as POST /billing/checkout.
 */
export async function googleAlternative(userId: string, input: { orderId: string; externalTransactionToken: string; couponCode?: string }) {
  if (!(await inAppSalesOn("ANDROID"))) throw new GoogleError(503, "IN_APP_OFF", "Plans can't be bought in the app right now.");
  const order = await prisma.billingOrder.findFirst({ where: { id: input.orderId, userId } });
  if (!order) throw new GoogleError(404, "ORDER_NOT_FOUND", "Order not found.");
  if (order.status !== "CREATED" || order.gateway !== "GOOGLE_PLAY" || order.channel !== "ANDROID") throw new GoogleError(409, "ORDER_MISMATCH", "This order can't be paid this way.");
  const items = order.items as { planCode?: string; periodMonths?: number };
  const q = await quoteFor(userId, { kind: "PLAN", planCode: items.planCode!, periodMonths: items.periodMonths!, platform: "android", ...(input.couponCode ? { couponCode: input.couponCode } : {}) }, { strictCoupon: true });
  const gateway = await billingGateway();
  if (!gateway) throw new GoogleError(503, "GATEWAY_NOT_CONFIGURED", "Online payment isn't available right now. Please try again later.");
  const total = q.breakup.totalPaise;
  const s = await billingSettings();
  const updated = await prisma.$transaction(async (tx) => {
    const o = await tx.billingOrder.update({
      where: { id: order.id },
      data: {
        gateway: "RAZORPAY",
        externalTransactionToken: input.externalTransactionToken,
        items: { ...orderItems(q), store: "GOOGLE_USER_CHOICE" } as unknown as Prisma.InputJsonValue,
        subtotalPaise: BigInt(q.breakup.subtotalPaise),
        discountPaise: BigInt(q.breakup.discountPaise),
        taxablePaise: BigInt(q.breakup.taxablePaise),
        gstPaise: BigInt(q.breakup.gstPaise),
        totalPaise: BigInt(total),
        couponId: q.coupon?.id ?? null,
        expiresAt: new Date(Date.now() + s.order_expiry_minutes * 60_000),
      },
    });
    if (q.coupon) await reserveRedemption(tx, q.coupon.id, userId, o.id, q.breakup.discountPaise);
    return o;
  });
  if (total === 0) {
    await fulfillOrder(updated.id, { gatewayPaymentId: null, method: null, amountPaise: 0, source: "MANUAL", capturedAt: new Date(), rawStatus: "free" });
    return checkoutView(await prisma.billingOrder.findUniqueOrThrow({ where: { id: updated.id } }), null);
  }
  try {
    const g = await gateway.createOrder({ amountPaise: total, receipt: updated.id.slice(0, 40), notes: { billingOrderId: updated.id } });
    const withGateway = await prisma.billingOrder.update({ where: { id: updated.id }, data: { gatewayOrderId: g.id } });
    console.info("[billing] google user choice: razorpay", { userId });
    return checkoutView(withGateway, gateway.publicKeyId);
  } catch {
    console.error("[billing] gateway order failed", { userId });
    throw new GoogleError(503, "GATEWAY_ERROR", "We couldn't start the payment. Please try again.");
  }
}

/** Job: report Razorpay payments picked on the choice screen to Google (within 24 hours). */
export async function reportExternalTransactions(): Promise<number> {
  const s = await billingSettings();
  const orders = await prisma.billingOrder.findMany({
    where: { status: "PAID", externalTransactionToken: { not: null }, externalReportedAt: null, externalReportAttempts: { lt: 30 } },
    include: { payments: { where: { status: { not: "FAILED" } }, orderBy: { createdAt: "asc" }, take: 1 } },
    take: 100,
  });
  let ok = 0;
  for (const o of orders) {
    const pay = o.payments[0];
    if (!pay) continue;
    try {
      const body = externalTransactionBody({ externalTransactionToken: o.externalTransactionToken!, preTaxPaise: num(o.taxablePaise), taxPaise: num(o.gstPaise), transactionTime: pay.capturedAt ?? o.paidAt ?? new Date() });
      await (await api()).createExternalTransaction(externalTransactionId(o.id), body).catch((e) => {
        // 409: already reported (a retry after a lost response).
        if (!(e instanceof GooglePlayError && e.status === 409)) throw e;
      });
      await prisma.$transaction([
        prisma.billingOrder.update({ where: { id: o.id }, data: { externalReportedAt: new Date(), externalReportAttempts: { increment: 1 } } }),
        // Google's service fee (Play fee minus 4 points) for revenue reports.
        prisma.billingPayment.update({ where: { id: pay.id }, data: { feePaise: BigInt(Math.round((num(pay.amountPaise) * alternativeFeePercent(s.google_fee_percent)) / 100)) } }),
      ]);
      ok++;
    } catch {
      await prisma.billingOrder.update({ where: { id: o.id }, data: { externalReportAttempts: { increment: 1 } } });
      console.error("[billing] external transaction report failed", { userId: o.userId });
    }
  }
  return ok;
}

/** Job: report refunds of those Razorpay payments to Google. */
export async function reportExternalRefunds(): Promise<number> {
  const refunds = await prisma.billingRefund.findMany({
    where: { status: "PROCESSED", externalReportedAt: null, externalReportAttempts: { lt: 30 }, payment: { source: "RAZORPAY", order: { externalTransactionToken: { not: null }, externalReportedAt: { not: null } } } },
    include: { payment: { include: { order: true } } },
    take: 100,
  });
  let ok = 0;
  for (const r of refunds) {
    const o = r.payment.order;
    const full = num(r.amountPaise) >= num(r.payment.amountPaise);
    const preTax = Math.round((num(r.amountPaise) * num(o.taxablePaise)) / Math.max(1, num(o.totalPaise)));
    try {
      await (await api()).refundExternalTransaction(externalTransactionId(o.id), externalRefundBody({ refundTime: r.processedAt ?? new Date(), full, refundId: r.id, preTaxPaise: preTax }));
      await prisma.billingRefund.update({ where: { id: r.id }, data: { externalReportedAt: new Date(), externalReportAttempts: { increment: 1 } } });
      ok++;
    } catch {
      await prisma.billingRefund.update({ where: { id: r.id }, data: { externalReportAttempts: { increment: 1 } } });
      console.error("[billing] external refund report failed", { userId: o.userId });
    }
  }
  return ok;
}

/** Google voided a Play purchase (refund / chargeback): full refund record, the plan period ends. */
async function googleVoided(purchaseToken: string, messageId: string): Promise<boolean> {
  const pay = await prisma.billingPayment.findUnique({ where: { purchaseTokenHash: tokenHash(purchaseToken) }, include: { refunds: true } });
  if (!pay) return false;
  const left = num(pay.amountPaise) - num(pay.refundedPaise) - pay.refunds.filter((r) => r.status === "PENDING").reduce((a, r) => a + num(r.amountPaise), 0);
  if (left <= 0) return false;
  const refund = await prisma.billingRefund.create({ data: { paymentId: pay.id, amountPaise: BigInt(left), reason: "Refunded by Google Play", gatewayRefundId: `google:${messageId}`.slice(0, 64), status: "PENDING" } });
  await onRefundUpdate(refund.id, "PROCESSED", true, { notifyType: "REFUND_DONE", body: "Google Play refunded your purchase. The plan period it paid for has ended." });
  return true;
}

/**
 * POST /billing/google/rtdn (Pub/Sub push). Returns the HTTP status for Pub/Sub (non 2xx → retried).
 * SUBSCRIPTION_PURCHASED activates a purchase the app never verified (or one that was pending);
 * CANCELED / EXPIRED: prepaid plans just end; VOIDED_PURCHASE: refund. Idempotent on messageId.
 */
export async function googleRtdn(authorization: string | undefined, body: unknown): Promise<200 | 400 | 401 | 500> {
  const s = await billingSettings();
  try {
    const jwt = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!s.google_rtdn_audience || !s.google_rtdn_email) throw new PubSubAuthError("not configured");
    verifyPubSubJwt(jwt, { jwks: await googleJwks(), audience: s.google_rtdn_audience, email: s.google_rtdn_email });
  } catch {
    console.warn("[billing] google rtdn rejected");
    return 401;
  }
  const n = parseRtdn(body);
  if (!n) return 400;
  if (n.packageName && n.packageName !== s.google_package_name) return 200; // another app: acknowledge, ignore
  const existing = await prisma.billingWebhookEvent.findUnique({ where: { gateway_eventId: { gateway: "GOOGLE", eventId: n.messageId } } });
  if (existing && (existing.status === "PROCESSED" || existing.status === "IGNORED")) return 200;
  const row = existing
    ? await prisma.billingWebhookEvent.update({ where: { id: existing.id }, data: { attempts: { increment: 1 }, status: "RECEIVED" } })
    : await prisma.billingWebhookEvent.create({ data: { gateway: "GOOGLE", eventId: n.messageId, type: n.type.slice(0, 40), signatureOk: true, status: "RECEIVED", payload: { kind: n.kind, type: n.type, productId: n.productId } } });
  try {
    let outcome: "PROCESSED" | "IGNORED" = "IGNORED";
    if (n.kind === "SUBSCRIPTION" && n.type === "SUBSCRIPTION_PURCHASED" && n.purchaseToken && n.productId) {
      const purchase = await fetchPurchase(n.purchaseToken);
      const owner = purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId;
      const user = owner ? await prisma.user.findUnique({ where: { playAccountId: owner }, select: { id: true } }) : null;
      if (user) outcome = (await processPurchase(user.id, n.purchaseToken, n.productId, null)) === "DONE" ? "PROCESSED" : "IGNORED";
    } else if (n.kind === "VOIDED" && n.purchaseToken) {
      outcome = (await googleVoided(n.purchaseToken, n.messageId)) ? "PROCESSED" : "IGNORED";
    } else if (n.kind === "SUBSCRIPTION" && (n.type === "SUBSCRIPTION_CANCELED" || n.type === "SUBSCRIPTION_EXPIRED")) {
      outcome = "PROCESSED"; // prepaid plans just end at their end date
    }
    await prisma.billingWebhookEvent.update({ where: { id: row.id }, data: { status: outcome, processedAt: new Date(), error: null } });
    console.info("[billing] google rtdn", { webhookEventId: row.id, type: n.type, outcome });
    return 200;
  } catch (e) {
    const name = e instanceof GoogleError ? e.code : e instanceof Error ? e.name : "Error";
    await prisma.billingWebhookEvent.update({ where: { id: row.id }, data: { status: "FAILED", error: name.slice(0, 300) } });
    console.error("[billing] google rtdn failed", { webhookEventId: row.id, type: n.type, error: name });
    // A purchase for an order we can't match won't get better with retries.
    return e instanceof GoogleError && e.status !== 503 ? 200 : 500;
  }
}

/** Portal: Play base plan prices (IN) next to our Android price + GST, to spot a mismatch. */
export async function googlePriceCheck() {
  const s = await billingSettings();
  const products = await prisma.planPeriodStoreProduct.findMany({ where: { platform: "GOOGLE" } });
  const sa = await playServiceAccount();
  if (!sa) return { configured: false, items: [] as Array<{ planCode: string; months: number; productId: string; basePlanId: string; playPaise: number | null; state: string | null }> };
  const client = playApi(sa, s.google_package_name);
  const byProduct = new Map<string, Awaited<ReturnType<typeof client.subscriptionProduct>> | null>();
  for (const id of [...new Set(products.map((p) => p.productId))]) byProduct.set(id, await client.subscriptionProduct(id).catch(() => null));
  return {
    configured: true,
    items: products.map((p) => {
      const bp = byProduct.get(p.productId)?.basePlans?.find((b) => b.basePlanId === p.basePlanId);
      const price = bp?.regionalConfigs?.find((r) => r.regionCode === "IN")?.price;
      return { planCode: p.planCode, months: p.periodMonths, productId: p.productId, basePlanId: p.basePlanId, playPaise: moneyToMinor(price), state: bp?.state ?? null };
    }),
  };
}
