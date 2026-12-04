/**
 * Payment gateway interface for billing. Razorpay today; Play Billing / App Store / manual later
 * (payments keep a `source`). Implementations never log ids, amounts or payloads.
 */
export interface GatewayPayment {
  id: string;
  status: string;
  orderId: string | null;
  amountPaise: number;
  currency: string;
  method: string | null;
  errorDescription?: string | null;
}

export interface PaymentGateway {
  readonly name: "RAZORPAY";
  /** Public key the checkout needs (never the secret). */
  readonly publicKeyId: string;
  createOrder(p: { amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<{ id: string }>;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  orderPayments(gatewayOrderId: string): Promise<GatewayPayment[]>;
  refund(paymentId: string, amountPaise: number, notes: Record<string, string>): Promise<{ id: string; status: string }>;
  fetchRefund(paymentId: string, refundId: string): Promise<{ id: string; status: string }>;
  verifyCheckout(gatewayOrderId: string, paymentId: string, signature: string): boolean;
  verifyWebhook(rawBody: Buffer, signature: string | undefined): boolean;
}

/** Card / UPI / … in our words. */
export function methodOf(m: string | null | undefined): "UPI" | "CARD" | "NETBANKING" | "WALLET" | "OTHER" {
  switch (m) {
    case "upi":
      return "UPI";
    case "card":
      return "CARD";
    case "netbanking":
      return "NETBANKING";
    case "wallet":
      return "WALLET";
    default:
      return "OTHER";
  }
}
