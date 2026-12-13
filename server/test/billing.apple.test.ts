import { readFileSync } from "node:fs";
import path from "node:path";
import { createPrivateKey, sign, X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { appleAmount, appleFee, decideAppleVerify, PRODUCT_ID_PATTERN, splitInclusive, suggestedProductId, type AppleTransaction } from "../src/lib/billing/apple";
import { AppleJwsError, checkAppleContext, fingerprint, pinnedRoots, verifyAppleJws } from "../src/lib/billing/appleJws";
import { purchasePeriod } from "../src/lib/billing/dates";

// TEST ONLY chain generated with openssl (see test/fixtures/apple/README.md). Never used by the server.
const dir = path.resolve(process.cwd(), "test/fixtures/apple");
const pem = (f: string) => readFileSync(path.join(dir, f), "utf8");
const cert = (f: string) => new X509Certificate(pem(f));
const b64u = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function jws(payload: Record<string, unknown>, chain: "good" | "evil" = "good", opts: { keyChain?: "good" | "evil"; alg?: string } = {}) {
  const x5c = [`${chain}-leaf.pem`, `${chain}-inter.pem`, `${chain}-root.pem`].map((f) => cert(f).raw.toString("base64"));
  const head = b64u(Buffer.from(JSON.stringify({ alg: opts.alg ?? "ES256", x5c })));
  const body = b64u(Buffer.from(JSON.stringify(payload)));
  const key = createPrivateKey(pem(`${opts.keyChain ?? chain}-leaf.p8.pem`));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64u(sig)}`;
}

const goodRoot = cert("good-root.pem");
const roots = [goodRoot];
const now = new Date();
const tx = (over: Partial<AppleTransaction> = {}): AppleTransaction => ({
  transactionId: "2000000111",
  originalTransactionId: "2000000111",
  bundleId: "com.saferenttechnologies.ios",
  productId: "com.saferenttechnologies.ios.pro.12m",
  environment: "Sandbox",
  appAccountToken: "6f1d6a0e-3d6c-4b8a-9d38-111111111111",
  purchaseDate: now.getTime(),
  signedDate: now.getTime(),
  price: 1999000,
  currency: "INR",
  ...over,
});
const cfg = { bundleId: "com.saferenttechnologies.ios", environments: ["Production", "Sandbox"] };

describe("Apple JWS verification", () => {
  it("accepts a good chain and returns the payload", () => {
    const out = verifyAppleJws<Record<string, unknown>>(jws({ ...tx() }), { roots });
    expect(out.transactionId).toBe("2000000111");
    expect(() => checkAppleContext(out, cfg)).not.toThrow();
  });
  it("refuses a chain that ends in an untrusted root", () => {
    expect(() => verifyAppleJws(jws({ ...tx() }, "evil"), { roots })).toThrow(AppleJwsError);
    let code = "";
    try { verifyAppleJws(jws({ ...tx() }, "evil"), { roots }); } catch (e) { code = (e as AppleJwsError).code; }
    expect(code).toBe("CHAIN");
  });
  it("refuses a signature made with another key", () => {
    let code = "";
    try { verifyAppleJws(jws({ ...tx() }, "good", { keyChain: "evil" }), { roots }); } catch (e) { code = (e as AppleJwsError).code; }
    expect(code).toBe("SIGNATURE");
  });
  it("refuses a tampered payload", () => {
    const [h, , s] = jws({ ...tx() }).split(".");
    const forged = `${h}.${b64u(Buffer.from(JSON.stringify({ ...tx(), price: 1000 })))}.${s}`;
    expect(() => verifyAppleJws(forged, { roots })).toThrow("signature");
  });
  it("refuses garbage, other algorithms and no roots", () => {
    expect(() => verifyAppleJws("abc", { roots })).toThrow(AppleJwsError);
    expect(() => verifyAppleJws(jws({ ...tx() }, "good", { alg: "HS256" }), { roots })).toThrow(AppleJwsError);
    expect(() => verifyAppleJws(jws({ ...tx() }), { roots: [] })).toThrow("root certificates");
  });
  it("refuses another app's bundle id and a disallowed environment", () => {
    const other = verifyAppleJws<Record<string, unknown>>(jws({ ...tx({ bundleId: "com.someone.else" }) }), { roots });
    expect(() => checkAppleContext(other, cfg)).toThrow("another app");
    const sandbox = verifyAppleJws<Record<string, unknown>>(jws({ ...tx() }), { roots });
    expect(() => checkAppleContext(sandbox, { ...cfg, environments: ["Production"] })).toThrow("environment");
  });
  it("needs Apple's marker extensions on the chain", () => {
    expect(() => verifyAppleJws(jws({ ...tx() }), { roots, requireAppleOids: true })).not.toThrow();
  });
  it("only pins roots with Apple's fingerprint", () => {
    expect(pinnedRoots([goodRoot.raw])).toHaveLength(0);
    expect(pinnedRoots([goodRoot.raw, Buffer.from("not a cert")], [fingerprint(goodRoot)])).toHaveLength(1);
  });
});

describe("decideAppleVerify", () => {
  const order = { id: "o1", userId: "u1", status: "CREATED", storeProductId: "com.saferenttechnologies.ios.pro.12m" };
  it("fulfils a matching order", () => {
    expect(decideAppleVerify({ userId: "u1", orderIdFromApp: "o1", tx: tx(), order, existingPayment: null })).toEqual({ action: "FULFIL", orderId: "o1" });
  });
  it("is idempotent on transactionId", () => {
    expect(decideAppleVerify({ userId: "u1", tx: tx(), order: { ...order, status: "PAID" }, existingPayment: { orderId: "o1", orderUserId: "u1" } })).toEqual({ action: "ALREADY_DONE", orderId: "o1" });
    expect(decideAppleVerify({ userId: "u2", tx: tx(), order, existingPayment: { orderId: "o1", orderUserId: "u1" } })).toMatchObject({ status: 409, code: "TRANSACTION_USED" });
  });
  it("Ask to Buy delivered later: no orderId from the app, found by appAccountToken", () => {
    expect(decideAppleVerify({ userId: "u1", orderIdFromApp: null, tx: tx(), order, existingPayment: null })).toEqual({ action: "FULFIL", orderId: "o1" });
  });
  it("order and product mismatches are 409, missing order 404", () => {
    expect(decideAppleVerify({ userId: "u1", orderIdFromApp: "o9", tx: tx(), order, existingPayment: null })).toMatchObject({ status: 409, code: "ORDER_MISMATCH" });
    expect(decideAppleVerify({ userId: "u1", tx: tx({ productId: "com.saferenttechnologies.ios.pro.1m" }), order, existingPayment: null })).toMatchObject({ status: 409, code: "PRODUCT_MISMATCH" });
    expect(decideAppleVerify({ userId: "u1", tx: tx(), order: null, existingPayment: null })).toMatchObject({ status: 404, code: "ORDER_NOT_FOUND" });
    expect(decideAppleVerify({ userId: "u2", tx: tx(), order, existingPayment: null })).toMatchObject({ status: 404, code: "ORDER_NOT_FOUND" });
  });
  it("refuses a revoked transaction", () => {
    expect(decideAppleVerify({ userId: "u1", tx: tx({ revocationDate: Date.now() }), order, existingPayment: null })).toMatchObject({ status: 409, code: "REVOKED" });
  });
});

describe("Apple amounts", () => {
  it("converts milliunits, splits GST out of the price and computes the fee", () => {
    expect(appleAmount({ price: 1999000, currency: "INR" })).toEqual({ amountMinor: 199900, currency: "INR" });
    const s = splitInclusive(118000, 18, true);
    expect(s).toMatchObject({ taxablePaise: 100000, gstPaise: 18000, cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0 });
    expect(splitInclusive(118000, 18, false)).toMatchObject({ igstPaise: 18000, cgstPaise: 0 });
    expect(appleFee(199900, 15)).toBe(29985);
  });
  it("suggests product ids in the agreed format", () => {
    expect(suggestedProductId("com.saferenttechnologies.ios", "PRO", 12)).toBe("com.saferenttechnologies.ios.pro.12m");
    expect(PRODUCT_ID_PATTERN.test("com.saferenttechnologies.ios.pg_starter.1m")).toBe(true);
    expect(PRODUCT_ID_PATTERN.test("bad id")).toBe(false);
  });
});

describe("renewing early on iOS", () => {
  it("adds the new period after the current end date", () => {
    const n = new Date("2026-12-06T06:00:00Z");
    const sub = { status: "ACTIVE", endsAt: new Date("2026-12-20T18:29:59.999Z") };
    const p = purchasePeriod(sub, "RENEW", 1, 0, n);
    expect(p.early).toBe(true);
    expect(p.startsAt > sub.endsAt).toBe(true);
    expect(purchasePeriod(null, "NEW", 1, 0, n).startsAt).toEqual(n);
  });
});
