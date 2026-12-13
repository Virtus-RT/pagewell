import { symmetricEncrypt } from "better-auth/crypto";
import { getTableName } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { sqlite } from "../db";
import {
  account,
  appleNativeGrant,
  appSigningKey,
  device,
  interaction,
  liveActivityDelivery,
  notificationFeedbackTarget,
  oauthClient,
  serverSecret,
  service,
} from "../db/schema";
import { env } from "../env";
import { getSubjectKey, rotateAppSigningKeyIfOlderThan } from "./app-pass";
import { isBetterAuthCiphertext, openBetterAuthCiphertext, rootKeyRing } from "./root-keys";
import { type EncryptionPurpose, reencryptToken } from "./token";

interface StoredCiphertext {
  table: SQLiteTable;
  id: SQLiteColumn;
  value: SQLiteColumn;
  /** A Pagewell purpose, or `better-auth` for values Better Auth encrypted. */
  format: EncryptionPurpose | "better-auth";
}

/** Every column that holds a value encrypted under a root secret. */
export const STORED_CIPHERTEXTS: StoredCiphertext[] = [
  { table: service, id: service.id, value: service.tokenCiphertext, format: "webhook-token" },
  {
    table: device,
    id: device.id,
    value: device.liveActivityPushToStartTokenCiphertext,
    format: "live-activity-token",
  },
  {
    table: liveActivityDelivery,
    id: liveActivityDelivery.id,
    value: liveActivityDelivery.updateTokenCiphertext,
    format: "live-activity-token",
  },
  {
    table: interaction,
    id: interaction.id,
    value: interaction.callbackTokenCiphertext,
    format: "callback-token",
  },
  {
    table: service,
    id: service.id,
    value: service.feedbackCallbackTokenCiphertext,
    format: "callback-token",
  },
  {
    table: notificationFeedbackTarget,
    id: notificationFeedbackTarget.notificationId,
    value: notificationFeedbackTarget.tokenCiphertext,
    format: "callback-token",
  },
  {
    table: appleNativeGrant,
    id: appleNativeGrant.id,
    value: appleNativeGrant.refreshTokenCiphertext,
    format: "apple-refresh-token",
  },
  {
    table: appSigningKey,
    id: appSigningKey.id,
    value: appSigningKey.privateJwkCiphertext,
    format: "app-signing-key",
  },
  {
    table: serverSecret,
    id: serverSecret.name,
    value: serverSecret.ciphertext,
    format: "server-secret",
  },
  { table: account, id: account.id, value: account.accessToken, format: "better-auth" },
  { table: account, id: account.id, value: account.refreshToken, format: "better-auth" },
  { table: account, id: account.id, value: account.idToken, format: "better-auth" },
  {
    table: oauthClient,
    id: oauthClient.id,
    value: oauthClient.clientSecret,
    format: "better-auth",
  },
];

export interface ReencryptionReport {
  rewritten: number;
  /** Values no readable root secret opens: left as they are, and they fail closed. */
  unreadable: string[];
}

async function reencrypt(value: string, format: StoredCiphertext["format"]) {
  if (format !== "better-auth") return reencryptToken(value, format);
  if (!isBetterAuthCiphertext(value)) return null;
  const { plaintext, key } = await openBetterAuthCiphertext(value);
  const { current } = rootKeyRing();
  return key.id === current.id ? null : symmetricEncrypt({ key: current.secret, data: plaintext });
}

/**
 * Rewrites every stored ciphertext that a fallback root secret wrote under
 * the current one. Each row commits on its own and only if it still holds
 * the value read, so a rerun after an interruption or a concurrent write
 * converges instead of clobbering.
 */
export async function reencryptStoredSecrets(): Promise<ReencryptionReport> {
  const report: ReencryptionReport = { rewritten: 0, unreadable: [] };
  if (rootKeyRing().fallbacks.length === 0) return report;
  for (const stored of STORED_CIPHERTEXTS) {
    const table = getTableName(stored.table);
    const rows = sqlite
      .prepare(
        `select "${stored.id.name}" as id, "${stored.value.name}" as value from "${table}" where "${stored.value.name}" is not null`,
      )
      .all() as { id: string; value: string }[];
    const update = sqlite.prepare(
      `update "${table}" set "${stored.value.name}" = ? where "${stored.id.name}" = ? and "${stored.value.name}" = ?`,
    );
    for (const row of rows) {
      let next: string | null;
      try {
        next = await reencrypt(row.value, stored.format);
      } catch {
        report.unreadable.push(`${table}.${stored.value.name}:${row.id}`);
        continue;
      }
      if (next !== null && update.run(next, row.id, row.value).changes === 1) report.rewritten += 1;
    }
  }
  return report;
}

/**
 * Runs at every start: records the pass subject key, rotates the pass
 * signing key when configured, and moves ciphertext off fallback secrets.
 */
export async function runRootKeyMaintenance(): Promise<void> {
  await getSubjectKey();
  if (
    env.APP_PASS_KEY_ROTATE_BEFORE &&
    (await rotateAppSigningKeyIfOlderThan(new Date(env.APP_PASS_KEY_ROTATE_BEFORE)))
  ) {
    console.log("[keys] Rotated the Pagewell pass signing key");
  }
  const report = await reencryptStoredSecrets();
  if (rootKeyRing().fallbacks.length > 0) {
    console.log(
      `[keys] Re-encrypted ${report.rewritten} values under the current root secret; ${report.unreadable.length} unreadable${report.unreadable.length ? `: ${report.unreadable.join(", ")}` : ""}`,
    );
  }
}
