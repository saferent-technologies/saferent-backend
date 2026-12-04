import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { billingGateway } from "./gateway";
import { CheckoutError, failOrder, settleFromGateway } from "./orders";
import { onRefundUpdate } from "./refunds";

/*
 * Razorpay events for billing orders. The wallet top up webhook shares the same URL, so the main
 * handler asks here first: `handled: false` → not a billing event, the wallet code continues.
 * Each event id is processed once (billing_webhook_events). A processing failure answers 500 so
 * Razorpay retries; the stored row keeps the attempt count and the error class (no payload secrets).
 */

interface RzpPaymentEntity { id: string; order_id: string | null; amount: number; currency: string; status: string; method: string | null; error_description?: string | null }
interface RzpRefundEntity { id: string; payment_id: string; amount: number; status: string }
interface RzpBody { event?: string; payload?: { payment?: { entity?: RzpPaymentEntity }; refund?: { entity?: RzpRefundEntity }; order?: { entity?: { id: string } } } }

export type BillingWebhookResult = { handled: false } | { handled: true; status: 200 | 400 | 500 };

async function isBillingEvent(body: RzpBody): Promise<boolean> {
  const orderId = body.payload?.payment?.entity?.order_id ?? body.payload?.order?.entity?.id ?? null;
  if (orderId && (await prisma.billingOrder.findUnique({ where: { gatewayOrderId: orderId }, select: { id: true } }))) return true;
  const refund = body.payload?.refund?.entity;
  if (refund && (await prisma.billingPayment.findUnique({ where: { gatewayPaymentId: refund.payment_id }, select: { id: true } }))) return true;
  return false;
}

/** Only what we need to reprocess or audit: ids, amount, status. */
function slim(body: RzpBody): Prisma.InputJsonValue {
  const p = body.payload?.payment?.entity;
  const r = body.payload?.refund?.entity;
  return {
    ...(p ? { payment: { id: p.id, orderId: p.order_id, amount: p.amount, status: p.status, method: p.method } } : {}),
    ...(r ? { refund: { id: r.id, paymentId: r.payment_id, amount: r.amount, status: r.status } } : {}),
  };
}

export async function billingWebhook(rawBody: Buffer, signature: string | undefined, eventIdHeader: string | undefined, body: RzpBody): Promise<BillingWebhookResult> {
  if (!(await isBillingEvent(body))) return { handled: false };
  const gateway = await billingGateway();
  const signatureOk = !!gateway && gateway.verifyWebhook(rawBody, signature);
  const type = (body.event ?? "unknown").slice(0, 40);
  const eventId = (eventIdHeader ?? "").slice(0, 80);
  if (!signatureOk) {
    console.warn("[billing] webhook signature invalid", { type });
    return { handled: true, status: 400 };
  }
  if (!eventId) return { handled: true, status: 400 };

  // Dedupe: a processed / ignored event is answered 200 again without work.
  const existing = await prisma.billingWebhookEvent.findUnique({ where: { gateway_eventId: { gateway: "RAZORPAY", eventId } } });
  if (existing && (existing.status === "PROCESSED" || existing.status === "IGNORED")) return { handled: true, status: 200 };
  const row = existing
    ? await prisma.billingWebhookEvent.update({ where: { id: existing.id }, data: { attempts: { increment: 1 }, status: "RECEIVED" } })
    : await prisma.billingWebhookEvent.create({ data: { gateway: "RAZORPAY", eventId, type, signatureOk, status: "RECEIVED", payload: slim(body) } }).catch(async () => prisma.billingWebhookEvent.findUniqueOrThrow({ where: { gateway_eventId: { gateway: "RAZORPAY", eventId } } }));

  try {
    const outcome = await processEvent(type, body);
    await prisma.billingWebhookEvent.update({ where: { id: row.id }, data: { status: outcome, processedAt: new Date(), error: null } });
    return { handled: true, status: 200 };
  } catch (e) {
    const name = e instanceof CheckoutError ? e.code : e instanceof Error ? e.name : "Error";
    await prisma.billingWebhookEvent.update({ where: { id: row.id }, data: { status: "FAILED", error: name.slice(0, 300) } });
    console.error("[billing] webhook processing failed", { webhookEventId: row.id, type, error: name });
    // A payment that doesn't match its order will never succeed on retry: stop retries, staff see it in the log.
    return { handled: true, status: e instanceof CheckoutError && e.code === "PAYMENT_FAILED" ? 200 : 500 };
  }
}

async function processEvent(type: string, body: RzpBody): Promise<"PROCESSED" | "IGNORED"> {
  const p = body.payload?.payment?.entity;
  if ((type === "payment.captured" || type === "order.paid") && p?.order_id) {
    const order = await prisma.billingOrder.findUnique({ where: { gatewayOrderId: p.order_id } });
    if (!order) return "IGNORED";
    if (order.status === "PAID") return "PROCESSED";
    await settleFromGateway(order, { id: p.id, status: "captured", orderId: p.order_id, amountPaise: p.amount, currency: p.currency, method: p.method });
    return "PROCESSED";
  }
  if (type === "payment.failed" && p?.order_id) {
    const order = await prisma.billingOrder.findUnique({ where: { gatewayOrderId: p.order_id } });
    if (!order) return "IGNORED";
    await failOrder(order.id, "PAYMENT_FAILED", { gatewayPaymentId: p.id, method: p.method ?? "OTHER", amountPaise: p.amount, rawStatus: p.status, reason: p.error_description ?? null });
    return "PROCESSED";
  }
  const r = body.payload?.refund?.entity;
  if ((type === "refund.processed" || type === "refund.failed") && r) {
    await onRefundUpdate(r.id, type === "refund.processed" ? "PROCESSED" : "FAILED");
    return "PROCESSED";
  }
  return "IGNORED";
}
