import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  APP_PASS_ALGORITHM,
  APP_PASS_JWT_TYPE,
  APP_PASS_TTL_SECONDS,
  type AppPassClaims,
  type TeamRole,
} from "@pagewell/contracts";
import { desc, eq, gt, isNull, or } from "drizzle-orm";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  importJWK,
  type JWK,
  jwtVerify,
  SignJWT,
} from "jose";
import { db } from "../db";
import { appSigningKey, serverSecret } from "../db/schema";
import { env } from "../env";
import { rootKeyRing } from "./root-keys";
import {
  decryptAppSigningKey,
  decryptServerSecret,
  encryptAppSigningKey,
  encryptServerSecret,
} from "./token";

/** A retired key stays published until every pass it signed has expired. */
export const RETIRED_KEY_GRACE_MS = APP_PASS_TTL_SECONDS * 1000;

/** Public signing key as published in the JWKS. */
export interface AppPassPublicJwk {
  kty: string;
  crv: string;
  x: string;
  y: string;
  kid: string;
  alg: typeof APP_PASS_ALGORITHM;
  use: "sig";
}

interface ActiveSigningKey {
  kid: string;
  privateKey: CryptoKey | Uint8Array;
}

/**
 * Pass issuer, without a trailing slash. Web apps pin it, so production
 * keeps the original origin (APP_PASS_ISSUER) even after APP_URL moved.
 */
export function appPassIssuer(): string {
  return new URL(env.APP_PASS_ISSUER ?? env.APP_URL).origin;
}

function toPublicJwk(kid: string, jwk: JWK): AppPassPublicJwk {
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    throw new Error("Invalid Pagewell pass signing key");
  }
  return {
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
    kid,
    alg: APP_PASS_ALGORITHM,
    use: "sig",
  };
}

async function newSigningKey(now: Date) {
  const { privateKey, publicKey } = await generateKeyPair(APP_PASS_ALGORITHM, {
    extractable: true,
  });
  const kid = randomBytes(12).toString("base64url");
  const privateJwk = await exportJWK(privateKey);
  const publicJwk = toPublicJwk(kid, await exportJWK(publicKey));
  return {
    active: { kid, privateKey } satisfies ActiveSigningKey,
    row: {
      id: kid,
      algorithm: APP_PASS_ALGORITHM,
      publicJwk: JSON.stringify(publicJwk),
      privateJwkCiphertext: encryptAppSigningKey(JSON.stringify(privateJwk)),
      createdAt: now,
    },
  };
}

async function loadActiveKey(): Promise<ActiveSigningKey> {
  const [existing] = await db
    .select()
    .from(appSigningKey)
    .where(isNull(appSigningKey.retiredAt))
    .orderBy(desc(appSigningKey.createdAt))
    .limit(1);
  if (existing) {
    const privateJwk = JSON.parse(decryptAppSigningKey(existing.privateJwkCiphertext)) as JWK;
    return { kid: existing.id, privateKey: await importJWK(privateJwk, APP_PASS_ALGORITHM) };
  }
  const { active, row } = await newSigningKey(new Date());
  await db.insert(appSigningKey).values(row);
  return active;
}

// One in-flight promise so concurrent first requests never mint two keys.
let activeKey: Promise<ActiveSigningKey> | undefined;
function getActiveKey(): Promise<ActiveSigningKey> {
  if (!activeKey) {
    activeKey = loadActiveKey().catch((error: unknown) => {
      activeKey = undefined;
      throw error;
    });
  }
  return activeKey;
}

/**
 * Makes a new signing key current and retires the others. The retired ones
 * stay in the JWKS for {@link RETIRED_KEY_GRACE_MS}, so passes they signed
 * keep verifying until they expire.
 */
export async function rotateAppSigningKey(now = new Date()): Promise<string> {
  const { active, row } = await newSigningKey(now);
  db.transaction((tx) => {
    tx.update(appSigningKey).set({ retiredAt: now }).where(isNull(appSigningKey.retiredAt)).run();
    tx.insert(appSigningKey).values(row).run();
  });
  activeKey = Promise.resolve(active);
  return active.kid;
}

/** Rotates when the current key was created before `cutoff`, a time already past. */
export async function rotateAppSigningKeyIfOlderThan(cutoff: Date, now = new Date()) {
  if (cutoff > now) return false;
  const [current] = await db
    .select({ createdAt: appSigningKey.createdAt })
    .from(appSigningKey)
    .where(isNull(appSigningKey.retiredAt))
    .orderBy(desc(appSigningKey.createdAt))
    .limit(1);
  if (!current || current.createdAt >= cutoff) return false;
  await rotateAppSigningKey(now);
  return true;
}

/**
 * The current key and keys retired within the grace period. Creates the
 * first key so the JWKS is never empty.
 */
export async function publicJwks(now = new Date()): Promise<{ keys: AppPassPublicJwk[] }> {
  await getActiveKey();
  const rows = await db
    .select({ publicJwk: appSigningKey.publicJwk })
    .from(appSigningKey)
    .where(
      or(
        isNull(appSigningKey.retiredAt),
        gt(appSigningKey.retiredAt, new Date(now.getTime() - RETIRED_KEY_GRACE_MS)),
      ),
    )
    .orderBy(desc(appSigningKey.createdAt));
  return { keys: rows.map((row) => JSON.parse(row.publicJwk) as AppPassPublicJwk) };
}

const SUBJECT_KEY_NAME = "app-pass-subject";

/**
 * Pairwise subjects must never change, so the key is recorded once, derived
 * from the root secret in use at the time, and re-encrypted on rotation.
 */
async function loadSubjectKey(): Promise<Buffer> {
  const read = async () =>
    (
      await db
        .select({ ciphertext: serverSecret.ciphertext })
        .from(serverSecret)
        .where(eq(serverSecret.name, SUBJECT_KEY_NAME))
        .limit(1)
    )[0];
  let row = await read();
  if (!row) {
    if (rootKeyRing().fallbacks.length > 0) {
      throw new Error(
        "The Pagewell pass subject key was never recorded. Start once without BETTER_AUTH_SECRET_FALLBACKS so it is derived from the original secret.",
      );
    }
    const derived = createHash("sha256")
      .update("pagewell:app-pass-subject:v1\0", "utf8")
      .update(env.BETTER_AUTH_SECRET, "utf8")
      .digest();
    await db
      .insert(serverSecret)
      .values({
        name: SUBJECT_KEY_NAME,
        ciphertext: encryptServerSecret(derived.toString("base64url")),
        createdAt: new Date(),
      })
      .onConflictDoNothing();
    console.log("[keys] Recorded the Pagewell pass subject key");
    row = await read();
  }
  if (!row) throw new Error("Pagewell pass subject key is missing");
  return Buffer.from(decryptServerSecret(row.ciphertext), "base64url");
}

let subjectKey: Promise<Buffer> | undefined;
export function getSubjectKey(): Promise<Buffer> {
  if (!subjectKey) {
    subjectKey = loadSubjectKey().catch((error: unknown) => {
      subjectKey = undefined;
      throw error;
    });
  }
  return subjectKey;
}

/** Forgets cached keys, as a restart would. */
export function resetAppPassKeyCache(): void {
  activeKey = undefined;
  subjectKey = undefined;
}

/**
 * Pairwise subject: stable for one user at one origin, unlinkable across
 * origins, and never derived from the user's raw account ID alone.
 */
export async function pairwiseSubject(userId: string, origin: string): Promise<string> {
  const mac = createHmac("sha256", await getSubjectKey())
    .update(`${userId}\0${origin}`, "utf8")
    .digest("base64url");
  return `hk_${mac}`.slice(0, 32);
}

export interface IssueAppPassInput {
  user: { id: string; name: string; email: string };
  app: { id: string; origin: string; shareName: boolean; shareEmail: boolean };
  /** For team apps: the team and the viewer's current role in it. */
  team?: { id: string; role: TeamRole };
}

export async function issueAppPass(
  input: IssueAppPassInput,
): Promise<{ token: string; expiresAt: Date; claims: AppPassClaims }> {
  const { kid, privateKey } = await getActiveKey();
  const iat = Math.floor(Date.now() / 1000);
  const claims: AppPassClaims = {
    iss: appPassIssuer(),
    aud: input.app.origin,
    sub: await pairwiseSubject(input.user.id, input.app.origin),
    iat,
    exp: iat + APP_PASS_TTL_SECONDS,
    jti: randomBytes(16).toString("base64url"),
    app_id: input.app.id,
    ...(input.app.shareName && input.user.name ? { name: input.user.name } : {}),
    ...(input.app.shareEmail && input.user.email ? { email: input.user.email } : {}),
    ...(input.team ? { team_id: input.team.id, team_role: input.team.role } : {}),
  };
  const token = await new SignJWT({ ...claims })
    .setProtectedHeader({ alg: APP_PASS_ALGORITHM, kid, typ: APP_PASS_JWT_TYPE })
    .sign(privateKey);
  return { token, expiresAt: new Date(claims.exp * 1000), claims };
}

/** Verify a Pagewell Pass JWT issued for `origin` and return its pairwise `sub` and `app_id`. */
export async function verifyAppPass(
  token: string,
  origin: string,
): Promise<{ sub: string; appId: string } | null> {
  try {
    const jwks = await publicJwks();
    const { payload } = await jwtVerify(token, createLocalJWKSet(jwks), {
      issuer: appPassIssuer(),
      audience: origin,
      algorithms: [APP_PASS_ALGORITHM],
    });
    if (typeof payload.sub !== "string" || typeof payload.app_id !== "string") return null;
    return { sub: payload.sub, appId: payload.app_id };
  } catch {
    return null;
  }
}
