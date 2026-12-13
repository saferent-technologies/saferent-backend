import { createHash, verify as verifySignature, X509Certificate } from "node:crypto";

/*
 * Verifies App Store signed data (JWS from StoreKit 2 transactions and App Store Server Notifications V2)
 * the way Apple's App Store Server Library does, with Node's crypto only:
 *   1. header alg ES256 with an x5c chain of 3 certificates (leaf, intermediate, root)
 *   2. the root is one of our trusted Apple roots (byte for byte)
 *   3. leaf signed by the intermediate, intermediate by the root, all valid at the signed date
 *   4. the leaf / intermediate carry Apple's marker extensions (App Store receipt signing)
 *   5. the ES256 signature over "<header>.<payload>" checks out with the leaf key
 * Bundle id and environment are checked by the caller (checkAppleContext). Pure: no I/O, no logging.
 */

/** SHA-256 fingerprint of "Apple Root CA - G3" (published by Apple). Root files must match it. */
export const APPLE_ROOT_FINGERPRINTS = ["63343ABFB89A6A03EBB57E9B3F5FA7BE7C4F5C756F3017B3A8C488C3653E9179"];

// DER of OID 1.2.840.113635.100.6.11.1 (leaf) and 1.2.840.113635.100.6.2.1 (intermediate).
const LEAF_OID = Buffer.from("060a2a864886f76364060b01", "hex");
const INTERMEDIATE_OID = Buffer.from("060a2a864886f76364060201", "hex");

export class AppleJwsError extends Error {
  constructor(
    public readonly code: "MALFORMED" | "CHAIN" | "SIGNATURE" | "BUNDLE" | "ENVIRONMENT" | "NO_ROOTS",
    message: string,
  ) {
    super(message);
  }
}

const b64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

export function fingerprint(cert: X509Certificate): string {
  return createHash("sha256").update(cert.raw).digest("hex").toUpperCase();
}

/** Trusted roots from DER / PEM files: only those whose fingerprint is pinned (Apple's real roots). */
export function pinnedRoots(files: Buffer[], allowed = APPLE_ROOT_FINGERPRINTS): X509Certificate[] {
  const out: X509Certificate[] = [];
  for (const f of files) {
    try {
      const c = new X509Certificate(f);
      if (allowed.includes(fingerprint(c))) out.push(c);
    } catch {
      // not a certificate: ignored
    }
  }
  return out;
}

function validAt(c: X509Certificate, at: Date): boolean {
  return new Date(c.validFrom) <= at && at <= new Date(c.validTo);
}

export interface VerifyOptions {
  roots: X509Certificate[];
  /** Check Apple's marker extensions on leaf / intermediate (true in production; test chains may skip). */
  requireAppleOids?: boolean;
  now?: Date;
}

export function verifyAppleJws<T extends Record<string, unknown>>(jws: string, opts: VerifyOptions): T {
  if (!opts.roots.length) throw new AppleJwsError("NO_ROOTS", "Apple root certificates aren't installed on the server.");
  const parts = typeof jws === "string" ? jws.split(".") : [];
  if (parts.length !== 3 || parts.some((p) => !p)) throw new AppleJwsError("MALFORMED", "This isn't a signed App Store transaction.");
  let header: { alg?: string; x5c?: string[] };
  let payload: T;
  try {
    header = JSON.parse(b64url(parts[0]!).toString("utf8"));
    payload = JSON.parse(b64url(parts[1]!).toString("utf8"));
  } catch {
    throw new AppleJwsError("MALFORMED", "This isn't a signed App Store transaction.");
  }
  if (header.alg !== "ES256" || !Array.isArray(header.x5c) || header.x5c.length !== 3) throw new AppleJwsError("MALFORMED", "This isn't a signed App Store transaction.");
  let leaf: X509Certificate, intermediate: X509Certificate, root: X509Certificate;
  try {
    [leaf, intermediate, root] = header.x5c.map((c) => new X509Certificate(Buffer.from(c, "base64"))) as [X509Certificate, X509Certificate, X509Certificate];
  } catch {
    throw new AppleJwsError("MALFORMED", "The App Store certificate chain can't be read.");
  }
  // Certificates must have been valid when Apple signed it (old Ask to Buy / refund data stays valid).
  const signed = typeof payload.signedDate === "number" ? new Date(payload.signedDate) : (opts.now ?? new Date());
  const trusted = opts.roots.some((r) => r.raw.equals(root.raw));
  if (!trusted) throw new AppleJwsError("CHAIN", "The transaction isn't signed by Apple.");
  if (!intermediate.checkIssued(root) || !intermediate.verify(root.publicKey) || !leaf.checkIssued(intermediate) || !leaf.verify(intermediate.publicKey)) {
    throw new AppleJwsError("CHAIN", "The transaction isn't signed by Apple.");
  }
  if (!intermediate.ca || !validAt(leaf, signed) || !validAt(intermediate, signed) || !validAt(root, signed)) throw new AppleJwsError("CHAIN", "The App Store certificate isn't valid.");
  if ((opts.requireAppleOids ?? true) && (leaf.raw.indexOf(LEAF_OID) < 0 || intermediate.raw.indexOf(INTERMEDIATE_OID) < 0)) throw new AppleJwsError("CHAIN", "The transaction isn't signed by the App Store.");
  const ok = verifySignature("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), { key: leaf.publicKey, dsaEncoding: "ieee-p1363" }, b64url(parts[2]!));
  if (!ok) throw new AppleJwsError("SIGNATURE", "The transaction signature is wrong.");
  return payload;
}

/** Bundle id and environment of a decoded transaction / notification data. */
export function checkAppleContext(data: { bundleId?: unknown; environment?: unknown }, cfg: { bundleId: string; environments: string[] }): void {
  if (data.bundleId !== cfg.bundleId) throw new AppleJwsError("BUNDLE", "This purchase is for another app.");
  if (typeof data.environment !== "string" || !cfg.environments.includes(data.environment)) throw new AppleJwsError("ENVIRONMENT", "Purchases from this App Store environment aren't accepted.");
}
