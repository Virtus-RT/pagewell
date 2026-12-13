import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { type RootKey, readableRootKeys, rootKeyRing } from "./root-keys";

/** `v1.<iv>.<tag>.<ciphertext>`: no key id, written before rotation existed. */
const UNKEYED_VERSION = "v1";
/** `v2.<keyId>.<iv>.<tag>.<ciphertext>`. */
const KEYED_VERSION = "v2";

export type EncryptionPurpose =
  | "webhook-token"
  | "live-activity-token"
  | "callback-token"
  | "apple-refresh-token"
  | "app-signing-key"
  | "server-secret";

function encryptionKey(purpose: EncryptionPurpose, secret: string): Buffer {
  return createHash("sha256")
    .update(`pagewell:${purpose}:v1\0`, "utf8")
    .update(secret, "utf8")
    .digest();
}

function seal(token: string, purpose: EncryptionPurpose, key: RootKey): string[] {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(purpose, key.secret), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ];
}

function open(parts: string[], purpose: EncryptionPurpose, key: RootKey): string {
  const [iv = "", tag = "", ciphertext = ""] = parts;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(purpose, key.secret),
    Buffer.from(iv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

function encryptToken(token: string, purpose: EncryptionPurpose): string {
  const ring = rootKeyRing();
  // With a single secret, keep the unkeyed format so an image from before key
  // ids can still read what this one writes after a rollback.
  if (ring.fallbacks.length === 0) {
    return [UNKEYED_VERSION, ...seal(token, purpose, ring.current)].join(".");
  }
  return [KEYED_VERSION, ring.current.id, ...seal(token, purpose, ring.current)].join(".");
}

function decryptToken(value: string, purpose: EncryptionPurpose): string {
  const parts = value.split(".");
  if (parts[0] === KEYED_VERSION && parts.length === 5 && parts.every(Boolean)) {
    const key = readableRootKeys().find((candidate) => candidate.id === parts[1]);
    if (key) return open(parts.slice(2), purpose, key);
  } else if (parts[0] === UNKEYED_VERSION && parts.length === 4 && parts.every(Boolean)) {
    for (const key of readableRootKeys()) {
      try {
        return open(parts.slice(1), purpose, key);
      } catch {
        // Not this secret; GCM authentication rejects every other one.
      }
    }
  }
  throw new Error("Invalid encrypted token");
}

/**
 * The value re-encrypted under the current root secret, or null when it
 * already is (or no fallback is configured, so there is nothing to move off).
 * Throws when no readable secret opens it.
 */
export function reencryptToken(value: string, purpose: EncryptionPurpose): string | null {
  const ring = rootKeyRing();
  if (ring.fallbacks.length === 0) return null;
  if (value.startsWith(`${KEYED_VERSION}.${ring.current.id}.`)) return null;
  return encryptToken(decryptToken(value, purpose), purpose);
}

/**
 * Generates a webhook token with 192 bits of entropy. Its hash is the lookup
 * key; an encrypted copy allows the owner to recover the URL later.
 */
export function generateWebhookToken(): string {
  return `whk_${randomBytes(24).toString("base64url")}`;
}

/** Deterministic SHA-256 digest used as the stored lookup key for a token. */
export function hashWebhookToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Generates a non-recoverable agent token with 256 bits of entropy. */
export function generateApiToken(): string {
  return `pagewell_${randomBytes(32).toString("base64url")}`;
}

export function apiTokenPrefix(token: string): string {
  return token.slice(0, 13);
}

export function hashApiToken(token: string): string {
  return createHash("sha256").update("pagewell:api-token:v1\0", "utf8").update(token).digest("hex");
}

export const MAX_ACTIVE_API_TOKENS = 25;

/** Generates a 256-bit secret used only by a polling authorization client. */
export function generateDeviceCode(): string {
  return randomBytes(32).toString("base64url");
}

export function hashDeviceCode(code: string): string {
  return createHash("sha256")
    .update("pagewell:device-authorization:v1\0", "utf8")
    .update(code, "utf8")
    .digest("hex");
}

/** Eight unambiguous base32 characters provide 40 bits for the short-lived human code. */
export function generateUserCode(): string {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = randomBytes(5);
  let bits = 0;
  let value = 0;
  let code = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      code += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return `${code.slice(0, 4)}-${code.slice(4, 8)}`;
}

/** Encrypts a token for owner-only recovery while keeping the hash as the lookup key. */
export function encryptWebhookToken(token: string): string {
  return encryptToken(token, "webhook-token");
}

/** Decrypts and authenticates a stored token. Throws if the value was modified. */
export function decryptWebhookToken(value: string): string {
  return decryptToken(value, "webhook-token");
}

/** Encrypts ActivityKit tokens separately from recoverable webhook secrets. */
export function encryptLiveActivityToken(token: string): string {
  return encryptToken(token, "live-activity-token");
}

export function decryptLiveActivityToken(value: string): string {
  return decryptToken(value, "live-activity-token");
}

export function encryptCallbackToken(token: string): string {
  return encryptToken(token, "callback-token");
}

export function decryptCallbackToken(value: string): string {
  return decryptToken(value, "callback-token");
}

export function encryptAppleRefreshToken(token: string): string {
  return encryptToken(token, "apple-refresh-token");
}

export function decryptAppleRefreshToken(value: string): string {
  return decryptToken(value, "apple-refresh-token");
}

/** Encrypts a Pagewell pass signing key (private JWK JSON) at rest. */
export function encryptAppSigningKey(privateJwk: string): string {
  return encryptToken(privateJwk, "app-signing-key");
}

export function decryptAppSigningKey(value: string): string {
  return decryptToken(value, "app-signing-key");
}

/** Encrypts a `server_secret` row: a key that must outlive any root secret. */
export function encryptServerSecret(key: string): string {
  return encryptToken(key, "server-secret");
}

export function decryptServerSecret(value: string): string {
  return decryptToken(value, "server-secret");
}

export function hashAppleAuthorizationCode(code: string): string {
  return createHash("sha256")
    .update("pagewell:apple-authorization-code:v1\0", "utf8")
    .update(code, "utf8")
    .digest("hex");
}

export function generateInteractionResponseToken(): string {
  return randomBytes(32).toString("base64url");
}

/** 144-bit team join code; short enough for a link, too long to guess. */
export function generateTeamInviteCode(): string {
  return randomBytes(18).toString("base64url");
}

export function hashTeamInviteCode(code: string): string {
  return createHash("sha256")
    .update("pagewell:team-invite:v1\0", "utf8")
    .update(code, "utf8")
    .digest("hex");
}

/** One-shot lock-screen credential for acknowledging an on-call page. */
export function generatePageResponseToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashPageResponseToken(token: string): string {
  return createHash("sha256")
    .update("pagewell:page-response:v1\0", "utf8")
    .update(token, "utf8")
    .digest("hex");
}

export function hashInteractionResponseToken(token: string): string {
  return createHash("sha256")
    .update("pagewell:interaction-response:v1\0", "utf8")
    .update(token, "utf8")
    .digest("hex");
}
