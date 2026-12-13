import { createHash, timingSafeEqual } from "node:crypto";
import { symmetricDecrypt } from "better-auth/crypto";
import { env } from "../env";

/**
 * Root secrets. `BETTER_AUTH_SECRET` is the current one: it writes every new
 * ciphertext and signature. `BETTER_AUTH_SECRET_FALLBACKS` lists others that
 * still decrypt and verify, so a rotation never strands stored values.
 */
export interface RootKey {
  /** Short public id derived from the secret, stored next to values it encrypts. */
  id: string;
  secret: string;
}

export interface RootKeyRing {
  current: RootKey;
  fallbacks: RootKey[];
}

export function rootKeyId(secret: string): string {
  return createHash("sha256")
    .update("pagewell:root-key-id:v1\0", "utf8")
    .update(secret, "utf8")
    .digest("base64url")
    .slice(0, 8);
}

function rootKey(secret: string): RootKey {
  return { id: rootKeyId(secret), secret };
}

export function parseFallbackSecrets(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function rootKeyRing(): RootKeyRing {
  const current = rootKey(env.BETTER_AUTH_SECRET);
  const fallbacks = parseFallbackSecrets(env.BETTER_AUTH_SECRET_FALLBACKS)
    .filter((secret) => secret !== current.secret)
    .map(rootKey);
  return { current, fallbacks };
}

/** Current first, then fallbacks: every secret that may read. */
export function readableRootKeys(ring = rootKeyRing()): RootKey[] {
  return [ring.current, ...ring.fallbacks];
}

/**
 * Whether `supplied` equals the signature any readable root secret makes.
 * Signatures carry no key id: they are short-lived or already embedded in
 * apps and sent emails, and trying each readable secret fails closed once a
 * secret leaves the ring.
 */
export function matchesAnyRootSignature(
  supplied: string,
  sign: (secret: string) => string,
): boolean {
  const suppliedBytes = Buffer.from(supplied, "utf8");
  let matched = false;
  for (const key of readableRootKeys()) {
    const expected = Buffer.from(sign(key.secret), "utf8");
    if (expected.length === suppliedBytes.length && timingSafeEqual(expected, suppliedBytes)) {
      matched = true;
    }
  }
  return matched;
}

/** Better Auth's encrypted OAuth tokens and client secrets: bare hex, no key id. */
export function isBetterAuthCiphertext(value: string): boolean {
  return value.length % 2 === 0 && /^[0-9a-f]+$/i.test(value);
}

/** Opens a Better Auth ciphertext with whichever readable root secret wrote it. */
export async function openBetterAuthCiphertext(
  data: string,
): Promise<{ plaintext: string; key: RootKey }> {
  for (const key of readableRootKeys()) {
    try {
      return { plaintext: await symmetricDecrypt({ key: key.secret, data }), key };
    } catch {
      // Not this secret; the AEAD tag rejects every other one.
    }
  }
  throw new Error("No readable root secret opens this value");
}
