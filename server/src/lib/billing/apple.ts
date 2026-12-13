/*
 * Apple In-App Purchase rules (pure). The service loads the order / payment and acts on the decision.
 */

/** JWSTransactionDecodedPayload fields we use (StoreKit 2 / App Store Server API). */
export interface AppleTransaction {
  transactionId: string;
  originalTransactionId?: string;
  bundleId: string;
  productId: string;
  environment: string;
  appAccountToken?: string;
  purchaseDate?: number;
  signedDate?: number;
  /** Price in milliunits of the currency (₹1,999 → 1999000). */
  price?: number;
  currency?: string;
  revocationDate?: number;
  revocationReason?: number;
  type?: string;
}

/** Suggested App Store product id: com.saferenttechnologies.ios.<plancode>.<months>m (lower case). */
export const suggestedProductId = (prefix: string, planCode: string, months: number) => `${prefix}.${planCode.toLowerCase()}.${months}m`;

/** App Store product ids: letters, numbers, dots and underscores. */
export const PRODUCT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._]{2,149}$/;

/** What Apple charged, in paise (INR) or the currency's minor units, from milliunits. */
export function appleAmount(tx: Pick<AppleTransaction, "price" | "currency">): { amountMinor: number | null; currency: string | null } {
  if (typeof tx.price !== "number" || !Number.isFinite(tx.price) || tx.price < 0) return { amountMinor: null, currency: tx.currency ?? null };
  return { amountMinor: Math.round(tx.price / 10), currency: tx.currency ?? null };
}

export const appleFee = (amountMinor: number, feePercent: number) => Math.round((amountMinor * feePercent) / 100);

/**
 * Apple's price includes GST: split it back into taxable value and GST (CGST + SGST inside the company's
 * state, else IGST) so invoices and reports match what the customer paid.
 */
export function splitInclusive(totalPaise: number, gstPercent: number, intraState: boolean) {
  const taxable = Math.round((totalPaise * 100) / (100 + gstPercent));
  const gst = totalPaise - taxable;
  const cgst = intraState ? Math.floor(gst / 2) : 0;
  const sgst = intraState ? gst - cgst : 0;
  return { taxablePaise: taxable, gstPaise: gst, cgstPaise: cgst, sgstPaise: sgst, igstPaise: intraState ? 0 : gst };
}

export interface OrderView {
  id: string;
  userId: string;
  status: string;
  storeProductId: string | null;
}

export type VerifyDecision =
  | { action: "ALREADY_DONE"; orderId: string }
  | { action: "FULFIL"; orderId: string }
  | { action: "ERROR"; status: 400 | 404 | 409; code: "REVOKED" | "ORDER_NOT_FOUND" | "ORDER_MISMATCH" | "PRODUCT_MISMATCH" | "ORDER_ALREADY_PAID" | "TRANSACTION_USED"; message: string };

/**
 * POST /billing/apple/verify. The order is found by the transaction's appAccountToken (the app may not
 * send orderId when an older or Ask to Buy purchase is delivered on launch). Idempotent on transactionId.
 */
export function decideAppleVerify(i: { userId: string; orderIdFromApp?: string | null; tx: AppleTransaction; order: OrderView | null; existingPayment: { orderId: string; orderUserId: string } | null }): VerifyDecision {
  if (i.existingPayment) {
    if (i.existingPayment.orderUserId === i.userId) return { action: "ALREADY_DONE", orderId: i.existingPayment.orderId };
    return { action: "ERROR", status: 409, code: "TRANSACTION_USED", message: "This purchase belongs to another account." };
  }
  if (i.tx.revocationDate) return { action: "ERROR", status: 409, code: "REVOKED", message: "Apple refunded or cancelled this purchase." };
  if (!i.order || i.order.userId !== i.userId) return { action: "ERROR", status: 404, code: "ORDER_NOT_FOUND", message: "We couldn't find the order for this purchase. Contact support if money was taken." };
  if (i.orderIdFromApp && i.orderIdFromApp !== i.order.id) return { action: "ERROR", status: 409, code: "ORDER_MISMATCH", message: "This purchase is for a different order." };
  if (!i.order.storeProductId || i.order.storeProductId !== i.tx.productId) return { action: "ERROR", status: 409, code: "PRODUCT_MISMATCH", message: "This purchase is for a different plan or period." };
  if (i.order.status === "PAID") return { action: "ERROR", status: 409, code: "ORDER_ALREADY_PAID", message: "This order is already paid." };
  return { action: "FULFIL", orderId: i.order.id };
}
