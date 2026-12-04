import { decryptText } from "../../controllers/identityDocs.controller";
import { env } from "../../config/env";
import type { PaymentGateway } from "../../lib/billing/gateway";
import { prisma } from "../../lib/prisma";
import { createOrder, fetchOrderPayments, fetchPayment, fetchRefund, refundPayment, verifyPaymentSignature, verifyWebhookSignature, type RazorpayCreds } from "../../lib/razorpay";

/**
 * Razorpay credentials: keys saved in the portal (billing settings, secrets encrypted with the vault
 * key) win; otherwise server/.env. Secrets are never returned to any client.
 */
export async function razorpayCreds(): Promise<(RazorpayCreds & { webhookSecret: string }) | null> {
  const rows = await prisma.billingSetting.findMany({ where: { key: { in: ["razorpay_key_id", "razorpay_key_secret_enc", "razorpay_webhook_secret_enc"] } } });
  const get = (k: string) => (rows.find((r) => r.key === k)?.value as string | undefined) ?? undefined;
  const keyId = get("razorpay_key_id") || env.RAZORPAY_KEY_ID;
  const keySecret = decryptText(get("razorpay_key_secret_enc")) || env.RAZORPAY_KEY_SECRET;
  const webhookSecret = decryptText(get("razorpay_webhook_secret_enc")) || env.RAZORPAY_WEBHOOK_SECRET || "";
  if (!keyId || !keySecret) return null;
  return { keyId, keySecret, webhookSecret };
}

export async function billingGateway(): Promise<PaymentGateway | null> {
  const c = await razorpayCreds();
  if (!c) return null;
  const map = (p: { id: string; status: string; order_id: string | null; amount: number; currency: string; method: string | null; error_description?: string | null }) => ({ id: p.id, status: p.status, orderId: p.order_id, amountPaise: p.amount, currency: p.currency, method: p.method, errorDescription: p.error_description ?? null });
  return {
    name: "RAZORPAY",
    publicKeyId: c.keyId,
    createOrder: async (p) => ({ id: (await createOrder(c, p)).id }),
    fetchPayment: async (id) => map(await fetchPayment(c, id)),
    orderPayments: async (id) => (await fetchOrderPayments(c, id)).items.map(map),
    refund: async (id, amount, notes) => {
      const r = await refundPayment(c, id, amount, notes);
      return { id: r.id, status: r.status };
    },
    fetchRefund: async (paymentId, refundId) => {
      const r = await fetchRefund(c, paymentId, refundId);
      return { id: r.id, status: r.status };
    },
    verifyCheckout: (orderId, paymentId, signature) => verifyPaymentSignature(orderId, paymentId, signature, c.keySecret),
    verifyWebhook: (raw, sig) => verifyWebhookSignature(raw, sig, c.webhookSecret),
  };
}
