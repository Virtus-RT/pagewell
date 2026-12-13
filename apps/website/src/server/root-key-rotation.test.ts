import { symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";
const BASE_SECRET = "base-commit-root-secret-0123456789";
const NEXT_SECRET = "next-root-secret-abcdefghijklmnopqrstuvwxyz";
process.env.BETTER_AUTH_SECRET = BASE_SECRET;

/**
 * Made by the base commit's own code (8a7e849 `lib/token.ts`, `routes/hooks.ts`,
 * `lib/email-unsubscribe.ts` and `lib/app-pass.ts`) with BASE_SECRET.
 */
const BASE = {
  webhook: "v1.6m5NZE_z50LhSmc4.C3_zdgC3JsoYOW0M-4q4Tw.dwDGg3IDBhR5POGhUW4QEGcLbRqpB5ogoQ",
  webhookPlaintext: "whk_base_commit_plaintext",
  signingKey: "v1.xsaYJZfI6btjpM2f.F3Lr9pismmeRXJVibUuWFA.7wV0jmSYhVi9zbIg",
  responseToken: "_bxlgEuWp9OTW_VGWgz5tr1nL2uFegNib0u8RYgcBh0",
  unsubscribe: "Dcv7WRJNGcN5THvW24V_uxZgp4XoHydN",
  subject: "hk_eqZxVTd836bOLG4cuKlp8LZ9h0cS2",
};
const APP_ORIGIN = "https://app.example";

let env: typeof import("./env")["env"];
let db: typeof import("./db")["db"];
let schema: typeof import("./db/schema");
let token: typeof import("./lib/token");
let hooks: typeof import("./routes/hooks");
let unsubscribe: typeof import("./lib/email-unsubscribe");
let pass: typeof import("./lib/app-pass");
let rotation: typeof import("./lib/root-key-rotation");
let apple: typeof import("./lib/apple");

function useSecrets(current: string, fallbacks: string[] = []) {
  env.BETTER_AUTH_SECRET = current;
  env.BETTER_AUTH_SECRET_FALLBACKS = fallbacks.join(",");
  pass.resetAppPassKeyCache();
}

async function storedValue(id: string) {
  const [row] = await db
    .select({ token: schema.service.tokenCiphertext })
    .from(schema.service)
    .where(eq(schema.service.id, id));
  return row?.token ?? "";
}

async function storedAppleRefresh() {
  const [row] = await db
    .select({ refreshToken: schema.account.refreshToken })
    .from(schema.account)
    .where(eq(schema.account.id, "acct_apple"));
  return row?.refreshToken ?? "";
}

beforeAll(async () => {
  ({ env } = await import("./env"));
  ({ db } = await import("./db"));
  schema = await import("./db/schema");
  const { runMigrations } = await import("./db/migrate");
  runMigrations();
  token = await import("./lib/token");
  hooks = await import("./routes/hooks");
  unsubscribe = await import("./lib/email-unsubscribe");
  pass = await import("./lib/app-pass");
  rotation = await import("./lib/root-key-rotation");
  apple = await import("./lib/apple");

  const now = new Date();
  await db.insert(schema.user).values({
    id: "user_base",
    name: "Base",
    email: "base@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.service).values([
    {
      id: "svc_base",
      userId: "user_base",
      title: "Base",
      tokenHash: "hash_base",
      tokenCiphertext: BASE.webhook,
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await db.insert(schema.account).values({
    id: "acct_apple",
    accountId: "apple-sub",
    providerId: "apple",
    userId: "user_base",
    refreshToken: await symmetricEncrypt({ key: BASE_SECRET, data: "apple-refresh-plaintext" }),
    createdAt: now,
    updatedAt: now,
  });
});

const issue = () =>
  pass.issueAppPass({
    user: { id: "user_base", name: "Base", email: "base@example.com" },
    app: { id: "app_1", origin: APP_ORIGIN, shareName: false, shareEmail: false },
  });

describe("root secret rotation", () => {
  it("reads what the base commit wrote and signed", async () => {
    useSecrets(BASE_SECRET);
    expect(token.decryptWebhookToken(BASE.webhook)).toBe(BASE.webhookPlaintext);
    expect(token.decryptAppSigningKey(BASE.signingKey)).toBe('{"kty":"EC"}');
    expect(
      hooks.verifyInteractionDeviceResponseToken(BASE.responseToken, "int_base", "dev_base"),
    ).toBe(true);
    expect(unsubscribe.verifyUnsubscribeToken("user_base", BASE.unsubscribe)).toBe(true);
    expect(await pass.pairwiseSubject("user_base", APP_ORIGIN)).toBe(BASE.subject);
    expect(token.encryptWebhookToken("x").startsWith("v1.")).toBe(true);
  });

  it("moves every stored value to a new current secret and fails closed once the old one is removed", async () => {
    useSecrets(BASE_SECRET);
    const passBefore = await issue();
    const newOnBase = hooks.interactionDeviceResponseToken("int_new", "dev_new");

    useSecrets(NEXT_SECRET, [BASE_SECRET]);
    expect(token.decryptWebhookToken(await storedValue("svc_base"))).toBe(BASE.webhookPlaintext);
    expect(await apple.decryptBetterAuthOAuthToken(await storedAppleRefresh())).toBe(
      "apple-refresh-plaintext",
    );

    const first = await rotation.reencryptStoredSecrets();
    expect(first.unreadable).toEqual([]);
    expect(first.rewritten).toBeGreaterThanOrEqual(4);
    expect((await rotation.reencryptStoredSecrets()).rewritten).toBe(0);

    const written = token.encryptWebhookToken("written-after");
    const signed = hooks.interactionDeviceResponseToken("int_after", "dev_after");
    for (const [value, plaintext] of [
      [BASE.webhook, BASE.webhookPlaintext],
      [await storedValue("svc_base"), BASE.webhookPlaintext],
      [written, "written-after"],
    ] as const) {
      expect(token.decryptWebhookToken(value)).toBe(plaintext);
    }
    expect(
      hooks.verifyInteractionDeviceResponseToken(BASE.responseToken, "int_base", "dev_base"),
    ).toBe(true);
    expect(hooks.verifyInteractionDeviceResponseToken(newOnBase, "int_new", "dev_new")).toBe(true);
    expect(hooks.verifyInteractionDeviceResponseToken(signed, "int_after", "dev_after")).toBe(true);
    expect(await pass.verifyAppPass(passBefore.token, APP_ORIGIN)).not.toBeNull();

    useSecrets(NEXT_SECRET);
    expect(token.decryptWebhookToken(await storedValue("svc_base"))).toBe(BASE.webhookPlaintext);
    expect(token.decryptWebhookToken(written)).toBe("written-after");
    expect(await apple.decryptBetterAuthOAuthToken(await storedAppleRefresh())).toBe(
      "apple-refresh-plaintext",
    );
    expect(hooks.verifyInteractionDeviceResponseToken(signed, "int_after", "dev_after")).toBe(true);
    const passAfter = await issue();
    expect(await pass.verifyAppPass(passAfter.token, APP_ORIGIN)).toEqual({
      sub: BASE.subject,
      appId: "app_1",
    });

    expect(() => token.decryptWebhookToken(BASE.webhook)).toThrow("Invalid encrypted token");
    expect(() => token.decryptAppSigningKey(BASE.signingKey)).toThrow("Invalid encrypted token");
    expect(
      hooks.verifyInteractionDeviceResponseToken(BASE.responseToken, "int_base", "dev_base"),
    ).toBe(false);
    expect(hooks.verifyInteractionDeviceResponseToken(newOnBase, "int_new", "dev_new")).toBe(false);
    expect(unsubscribe.verifyUnsubscribeToken("user_base", BASE.unsubscribe)).toBe(false);
    const neverMoved = await symmetricEncrypt({ key: BASE_SECRET, data: "stale" });
    await expect(apple.decryptBetterAuthOAuthToken(neverMoved)).rejects.toThrow();
  });

  it("fails closed on a keyed value whose secret left the ring", () => {
    useSecrets(BASE_SECRET, [NEXT_SECRET]);
    const keyed = token.encryptWebhookToken("keyed-on-base");
    expect(keyed.startsWith("v2.")).toBe(true);
    useSecrets(NEXT_SECRET, [BASE_SECRET]);
    expect(token.decryptWebhookToken(keyed)).toBe("keyed-on-base");
    useSecrets(NEXT_SECRET);
    expect(() => token.decryptWebhookToken(keyed)).toThrow("Invalid encrypted token");
  });
});

describe("Pagewell pass signing key rotation", () => {
  it("keeps a retired key verifying until its passes expire, then drops it from the JWKS", async () => {
    useSecrets(NEXT_SECRET);
    const before = await issue();
    const oldKid = JSON.parse(
      Buffer.from(before.token.split(".")[0] ?? "", "base64url").toString("utf8"),
    ).kid as string;

    const rotatedAt = new Date();
    const newKid = await pass.rotateAppSigningKey(rotatedAt);
    expect(newKid).not.toBe(oldKid);

    const [retired] = await db
      .select({ retiredAt: schema.appSigningKey.retiredAt })
      .from(schema.appSigningKey)
      .where(eq(schema.appSigningKey.id, oldKid));
    expect(retired?.retiredAt?.getTime()).toBe(rotatedAt.getTime());

    expect(await pass.verifyAppPass(before.token, APP_ORIGIN)).not.toBeNull();
    const after = await issue();
    expect(
      JSON.parse(Buffer.from(after.token.split(".")[0] ?? "", "base64url").toString()).kid,
    ).toBe(newKid);

    const kids = async (at: Date) => (await pass.publicJwks(at)).keys.map((key) => key.kid);
    expect(await kids(rotatedAt)).toEqual([newKid, oldKid]);
    expect(await kids(new Date(rotatedAt.getTime() + pass.RETIRED_KEY_GRACE_MS + 1))).toEqual([
      newKid,
    ]);
  });

  it("rotates on start only when the current key predates a past cutoff", async () => {
    const now = new Date();
    expect(await pass.rotateAppSigningKeyIfOlderThan(new Date(now.getTime() + 60_000), now)).toBe(
      false,
    );
    expect(
      await pass.rotateAppSigningKeyIfOlderThan(new Date(now.getTime() - 3_600_000), now),
    ).toBe(false);
    const later = new Date(now.getTime() + 1000);
    expect(await pass.rotateAppSigningKeyIfOlderThan(later, new Date(later.getTime() + 1))).toBe(
      true,
    );
    expect(await pass.rotateAppSigningKeyIfOlderThan(later, new Date(later.getTime() + 2))).toBe(
      false,
    );
  });
});
