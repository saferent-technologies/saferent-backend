import { createSign } from "node:crypto";
import type { JsonWebKey } from "node:crypto";
import type { PlaySubscription } from "./billing/google";

/*
 * Google Android Publisher API client (service account JWT → OAuth access token). Only what billing needs.
 * Never logs tokens, purchase tokens or response bodies.
 */

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export class GooglePlayError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const TIMEOUT_MS = 15_000;
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

let token: { value: string; exp: number; email: string } | null = null;

async function fetchJson(url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal });
    const text = await r.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: r.status, body };
  } catch {
    throw new GooglePlayError(503, "Google Play can't be reached right now.");
  } finally {
    clearTimeout(t);
  }
}

async function accessToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (token && token.email === sa.client_email && token.exp > now + 60) return token.value;
  const aud = sa.token_uri ?? "https://oauth2.googleapis.com/token";
  const unsigned = `${b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64u(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud, iat: now, exp: now + 3600 }))}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(sa.private_key);
  const r = await fetchJson(aud, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64u(sig)}` }).toString(),
  });
  const b = r.body as { access_token?: string; expires_in?: number } | null;
  if (r.status !== 200 || !b?.access_token) throw new GooglePlayError(503, "Google Play sign in failed. Check the service account.");
  token = { value: b.access_token, exp: now + (b.expires_in ?? 3600), email: sa.client_email };
  return token.value;
}

async function call(sa: ServiceAccount, method: "GET" | "POST", url: string, body?: unknown): Promise<unknown> {
  const r = await fetchJson(url, { method, headers: { authorization: `Bearer ${await accessToken(sa)}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status >= 200 && r.status < 300) return r.body;
  throw new GooglePlayError(r.status, r.status === 404 || r.status === 410 ? "This purchase isn't known to Google Play." : r.status === 400 ? "Google Play refused the request." : "Google Play returned an error.");
}

const enc = encodeURIComponent;

export const playApi = (sa: ServiceAccount, packageName: string) => ({
  /** purchases.subscriptionsv2.get */
  subscription: (purchaseToken: string) => call(sa, "GET", `${API}/${enc(packageName)}/purchases/subscriptionsv2/tokens/${enc(purchaseToken)}`) as Promise<PlaySubscription>,
  /** purchases.subscriptions.acknowledge */
  acknowledge: (productId: string, purchaseToken: string) => call(sa, "POST", `${API}/${enc(packageName)}/purchases/subscriptions/${enc(productId)}/tokens/${enc(purchaseToken)}:acknowledge`, {}),
  /** externaltransactions.createexternaltransaction */
  createExternalTransaction: (externalTransactionId: string, body: unknown) => call(sa, "POST", `${API}/${enc(packageName)}/externalTransactions?externalTransactionId=${enc(externalTransactionId)}`, body),
  /** externaltransactions.refundexternaltransaction */
  refundExternalTransaction: (externalTransactionId: string, body: unknown) => call(sa, "POST", `${API}/${enc(packageName)}/externalTransactions/${enc(externalTransactionId)}:refund`, body),
  /** monetization.subscriptions.get (base plan prices for the mismatch badge) */
  subscriptionProduct: (productId: string) => call(sa, "GET", `${API}/${enc(packageName)}/subscriptions/${enc(productId)}`) as Promise<{ basePlans?: Array<{ basePlanId?: string; state?: string; regionalConfigs?: Array<{ regionCode?: string; price?: { currencyCode?: string; units?: string; nanos?: number } }> }> }>,
});

/** Google's public keys for Pub/Sub push tokens (cached 1 hour). */
let jwks: { at: number; keys: Array<JsonWebKey & { kid?: string }> } | null = null;
export async function googleJwks(): Promise<Array<JsonWebKey & { kid?: string }>> {
  if (jwks && Date.now() - jwks.at < 3600_000) return jwks.keys;
  const r = await fetchJson("https://www.googleapis.com/oauth2/v3/certs", { method: "GET" });
  const keys = (r.body as { keys?: Array<JsonWebKey & { kid?: string }> } | null)?.keys ?? [];
  if (!keys.length) throw new GooglePlayError(503, "Google keys can't be loaded.");
  jwks = { at: Date.now(), keys };
  return keys;
}
