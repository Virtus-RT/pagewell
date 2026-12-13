import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

const DEV_SECRET = "pagewell-insecure-dev-secret-change-me";

/** Compose passes absent optional values as empty strings. */
const optionalSetting = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8787),
  /** SQLite file path. Production containers should point this at /data/pagewell.sqlite. */
  DATABASE_URL: z.string().min(1).default("./data/pagewell.sqlite"),
  /** Public origin the browser uses. In dev this is the Vite server, which proxies /api. */
  APP_URL: z.url().default("http://localhost:5173"),
  /**
   * Earlier public origins (comma-separated) that keep serving the API,
   * webhooks, MCP and discovery documents. Browser page loads on them
   * redirect to APP_URL. Production: https://pagewell.xyz.
   */
  LEGACY_APP_URLS: z.string().trim().optional(),
  /**
   * `iss` of Pagewell passes. Web apps verify it, so it stays fixed when APP_URL
   * moves. Defaults to APP_URL's origin. Production: https://pagewell.xyz.
   */
  APP_PASS_ISSUER: z.url().optional(),
  /**
   * A past ISO timestamp: at start, a pass signing key created before it is
   * retired and a new one made current. Unset, the key never rotates.
   */
  APP_PASS_KEY_ROTATE_BEFORE: z.iso.datetime({ offset: true }).optional(),
  BETTER_AUTH_SECRET: z.string().min(16).default(DEV_SECRET),
  /**
   * Comma-separated earlier (or staged next) values of BETTER_AUTH_SECRET that
   * still decrypt and verify but never write. Kept next to BETTER_AUTH_SECRET in
   * the production secret store; see infra/README.md "Rotate the root secret".
   */
  BETTER_AUTH_SECRET_FALLBACKS: z.string().trim().optional(),
  /** Workspace SSO provider identifier (used in callback URLs and client sign-in). */
  SSO_PROVIDER_ID: z.string().trim().min(1).default("workspace"),
  /** Workspace email domain bound to the SSO provider (e.g. company domain). */
  SSO_DOMAIN: optionalSetting(z.string().trim().min(1)),
  /** SAML 2.0 IdP Entity ID (e.g. Google Workspace Custom SAML App Entity ID). */
  SSO_SAML_ISSUER: optionalSetting(z.string().trim().min(1)),
  /** SAML 2.0 IdP SSO redirect URL. */
  SSO_SAML_ENTRY_POINT: optionalSetting(z.url()),
  /** SAML 2.0 IdP X.509 signing certificate (PEM with \n or base64-encoded PEM). */
  SSO_SAML_CERT: optionalSetting(z.string().trim().min(1)),
  /** Optional OIDC SSO issuer URL (alternative to SAML 2.0). */
  SSO_OIDC_ISSUER: optionalSetting(z.url()),
  /** Optional OIDC discovery endpoint (defaults to <SSO_OIDC_ISSUER>/.well-known/openid-configuration). */
  SSO_OIDC_DISCOVERY_ENDPOINT: optionalSetting(z.url()),
  /** Optional OIDC client ID. */
  SSO_OIDC_CLIENT_ID: optionalSetting(z.string().trim().min(1)),
  /** Optional OIDC client secret. */
  SSO_OIDC_CLIENT_SECRET: optionalSetting(z.string().trim().min(1)),
  /** Comma-separated emails explicitly allowed to sign in with Apple. */
  AUTH_ALLOWED_EMAILS: optionalSetting(z.string()),
  /** Comma-separated emails explicitly allowed to create/sign in with Apple. */
  APPLE_ALLOWED_EMAILS: optionalSetting(z.string()),
  /** When "1"/"true", Apple sign-ins are limited to existing users + allowlisted emails. */
  APPLE_REQUIRE_ALLOWLIST: optionalSetting(z.string()),
  /** Dedicated pre-provisioned App Store Review test account (email/password). */
  REVIEW_ACCOUNT_EMAIL: optionalSetting(z.email()),
  REVIEW_ACCOUNT_PASSWORD: optionalSetting(z.string().min(12)),
  /** Sign in with Apple Services ID used by the web OAuth flow. */
  APPLE_SIGN_IN_SERVICE_ID: z.string().optional(),
  /** Native App ID / bundle identifier. This is also the native token audience. */
  APPLE_SIGN_IN_BUNDLE_ID: z.string().min(1).default("xyz.pagewell.app"),
  /** Earlier native App IDs / bundle identifiers (comma-separated) accepted during migration. */
  LEGACY_APPLE_SIGN_IN_BUNDLE_IDS: z.string().trim().optional(),
  APPLE_SIGN_IN_KEY_ID: z.string().optional(),
  /** Sign in with Apple .p8 key. Accepts PEM text (with \n) or base64-encoded PEM. */
  APPLE_SIGN_IN_PRIVATE_KEY: z.string().optional(),
  /** Optional. Enables authenticated requests to the Expo Push Service. */
  EXPO_ACCESS_TOKEN: z.string().optional(),
  /** Optional direct APNs credentials for Live Activity start/update/end delivery. */
  APNS_KEY_ID: z.string().optional(),
  APPLE_TEAM_ID: z.string().optional(),
  APNS_PRIVATE_KEY: z.string().optional(),
  APNS_BUNDLE_ID: z.string().min(1).default("xyz.pagewell.app"),
  /** Earlier iOS bundle identifiers (comma-separated) kept active for APNs topics and AASA. */
  LEGACY_APNS_BUNDLE_IDS: z.string().trim().optional(),
  APNS_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
  /**
   * Optional Pagewell webhook URL (a service on the operator's account) that gets
   * server errors and agent feedback (lib/ops.ts). Unset sends nothing.
   */
  OPS_WEBHOOK_URL: z.preprocess((value) => (value === "" ? undefined : value), z.url().optional()),
  /**
   * Header carrying the real client IP, set (and overwritten) by a trusted edge.
   * Leave unset when the edge does not provide one: client-supplied forwarded
   * headers are spoofable and would let a caller reset its own rate-limit bucket.
   */
  /** Empty means unset, matching how compose passes absent optional values. */
  TRUSTED_CLIENT_IP_HEADER: z.string().trim().optional(),
  /** Per-minute notification limits, the same for every account. */
  SERVICE_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  ACCOUNT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(1500),
  // Attachment settings are read leniently: a wrong or missing one turns
  // uploads off with an error in the log, never stops the server (below).
  /**
   * Where ask attachments live: disk (development, tests, Studio lanes), s3
   * (production, once the bucket and key exist) or off (uploads answer 503).
   * Default: disk outside production, off in production.
   */
  ATTACHMENTS_DRIVER: optionalSetting(z.string()),
  /** disk only. Default: <dirname(DATABASE_URL)>/attachments. */
  ATTACHMENTS_DIR: optionalSetting(z.string()),
  /** s3 only. */
  ATTACHMENTS_BUCKET: optionalSetting(z.string()),
  ATTACHMENTS_REGION: optionalSetting(z.string()),
  /** s3 only: optional S3-compatible endpoint URL (e.g. https://s3.us-east-1.storage.sh). */
  ATTACHMENTS_ENDPOINT: optionalSetting(z.string()),
  /** s3 only: the pagewell-attachments IAM user's key (SSM SecureStrings). */
  ATTACHMENTS_ACCESS_KEY_ID: optionalSetting(z.string()),
  ATTACHMENTS_SECRET_ACCESS_KEY: optionalSetting(z.string()),
  /**
   * "1" lets attachment bytes arrive without Content-Length (chunked), still
   * streamed and capped at the declared size. Only for an edge that drops
   * Content-Length on the way in; off by default (411 instead).
   */
  ATTACHMENTS_ALLOW_CHUNKED: optionalSetting(z.string()),
  // Page fallback channels (lib/fallback-channels.ts). Each is off until its
  // sender is set. Credentials: the default AWS chain, or the key pair below
  // (the app container cannot reach the instance role; infra/README.md).
  /** SES sender, a verified address or an address on a verified domain. Unset: no fallback email. */
  FALLBACK_EMAIL_FROM: optionalSetting(z.string().trim().min(3)),
  /** End User Messaging phone number, pool or sender ID (id or ARN) for fallback SMS. Unset: no SMS. */
  FALLBACK_SMS_ORIGINATION_IDENTITY: optionalSetting(z.string().trim().min(1)),
  /** Voice-capable phone number or pool for fallback calls. Unset: no calls. */
  FALLBACK_VOICE_ORIGINATION_IDENTITY: optionalSetting(z.string().trim().min(1)),
  /** Region of SES and End User Messaging. */
  FALLBACK_AWS_REGION: optionalSetting(z.string().trim().min(1)),
  FALLBACK_AWS_ACCESS_KEY_ID: optionalSetting(z.string().trim().min(1)),
  FALLBACK_AWS_SECRET_ACCESS_KEY: optionalSetting(z.string().trim().min(1)),
  /** Most fallback SMS and calls one person, and one team, can receive in 24 hours. */
  FALLBACK_DAILY_CAP_PER_USER: optionalSetting(z.coerce.number().int().positive()),
  FALLBACK_DAILY_CAP_PER_TEAM: optionalSetting(z.coerce.number().int().positive()),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:");
  console.error(z.prettifyError(parsed.error));
  process.exit(1);
}

function defaultAttachmentsDir(databaseUrl: string): string {
  // An in-memory database (tests) has no folder to sit next to.
  if (databaseUrl === ":memory:") return join(tmpdir(), `pagewell-attachments-${process.pid}`);
  return join(dirname(resolve(databaseUrl)), "attachments");
}

export type AttachmentsDriver = "disk" | "s3" | "off";

/**
 * The attachment driver to run with, and why it is off when it was asked for
 * but cannot run. Never throws: uploads are optional, prompts and pages are not.
 */
function resolveAttachments(settings: z.infer<typeof envSchema>): {
  driver: AttachmentsDriver;
  problem: string | null;
} {
  const production = settings.NODE_ENV === "production";
  const requested = settings.ATTACHMENTS_DRIVER?.trim().toLowerCase();
  if (requested === undefined) return { driver: production ? "off" : "disk", problem: null };
  if (requested !== "disk" && requested !== "s3" && requested !== "off") {
    return {
      driver: "off",
      problem: `ATTACHMENTS_DRIVER must be disk, s3 or off (got "${settings.ATTACHMENTS_DRIVER}")`,
    };
  }
  if (requested === "disk" && production) {
    // The production root volume is 20 GiB and holds the database.
    return { driver: "off", problem: "ATTACHMENTS_DRIVER=disk is not allowed in production" };
  }
  if (requested === "s3") {
    const missing = (
      ["ATTACHMENTS_BUCKET", "ATTACHMENTS_ACCESS_KEY_ID", "ATTACHMENTS_SECRET_ACCESS_KEY"] as const
    ).filter((key) => !settings[key]?.trim());
    if (missing.length > 0) {
      return { driver: "off", problem: `ATTACHMENTS_DRIVER=s3 needs ${missing.join(", ")}` };
    }
    const rawEndpoint = settings.ATTACHMENTS_ENDPOINT?.trim();
    if (rawEndpoint) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawEndpoint);
      } catch {
        return {
          driver: "off",
          problem: "ATTACHMENTS_ENDPOINT must be a valid URL",
        };
      }
      const allowed = production
        ? parsedUrl.protocol === "https:"
        : parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:";
      if (!allowed) {
        return {
          driver: "off",
          problem: production
            ? "ATTACHMENTS_ENDPOINT must use https in production"
            : "ATTACHMENTS_ENDPOINT must use http or https",
        };
      }
    }
  }
  return { driver: requested, problem: null };
}

const attachments = resolveAttachments(parsed.data);
/** Why attachments are off although a driver was configured; logged once at start. */
export const attachmentsProblem = attachments.problem;

export const env = {
  ...parsed.data,
  /** The driver actually in use ("off" when the configured one cannot run). */
  ATTACHMENTS_DRIVER: attachments.driver,
  ATTACHMENTS_DIR:
    parsed.data.ATTACHMENTS_DIR?.trim() || defaultAttachmentsDir(parsed.data.DATABASE_URL),
  ATTACHMENTS_BUCKET: parsed.data.ATTACHMENTS_BUCKET?.trim() || undefined,
  ATTACHMENTS_REGION: parsed.data.ATTACHMENTS_REGION?.trim() || "us-east-1",
  ATTACHMENTS_ENDPOINT: parsed.data.ATTACHMENTS_ENDPOINT?.trim() || undefined,
  ATTACHMENTS_ACCESS_KEY_ID: parsed.data.ATTACHMENTS_ACCESS_KEY_ID?.trim() || undefined,
  ATTACHMENTS_SECRET_ACCESS_KEY: parsed.data.ATTACHMENTS_SECRET_ACCESS_KEY?.trim() || undefined,
  FALLBACK_AWS_REGION: parsed.data.FALLBACK_AWS_REGION ?? "us-east-1",
  FALLBACK_DAILY_CAP_PER_USER: parsed.data.FALLBACK_DAILY_CAP_PER_USER ?? 10,
  FALLBACK_DAILY_CAP_PER_TEAM: parsed.data.FALLBACK_DAILY_CAP_PER_TEAM ?? 50,
  ATTACHMENTS_ALLOW_CHUNKED: ["1", "true", "yes"].includes(
    parsed.data.ATTACHMENTS_ALLOW_CHUNKED?.trim().toLowerCase() ?? "",
  ),
  APPLE_REQUIRE_ALLOWLIST: ["1", "true", "yes"].includes(
    parsed.data.APPLE_REQUIRE_ALLOWLIST?.trim().toLowerCase() ?? "",
  ),
};

/** Startup checks that warn (dev) or fail (production) without real credentials. */
export function assertRuntimeEnv(): void {
  const problems: string[] = [];
  const hasSaml = Boolean(
    env.SSO_DOMAIN && env.SSO_SAML_ISSUER && env.SSO_SAML_ENTRY_POINT && env.SSO_SAML_CERT,
  );
  const hasOidc = Boolean(
    env.SSO_DOMAIN && env.SSO_OIDC_ISSUER && env.SSO_OIDC_CLIENT_ID && env.SSO_OIDC_CLIENT_SECRET,
  );
  if (!hasSaml && !hasOidc) {
    problems.push(
      "Workspace SSO is not configured (set SSO_DOMAIN + SSO_SAML_* or SSO_OIDC_*) — SSO sign-in will fail until configured.",
    );
  }
  if (
    !env.APPLE_SIGN_IN_SERVICE_ID ||
    !env.APPLE_TEAM_ID ||
    !env.APPLE_SIGN_IN_KEY_ID ||
    !env.APPLE_SIGN_IN_PRIVATE_KEY
  ) {
    problems.push(
      "APPLE_SIGN_IN_SERVICE_ID / APPLE_SIGN_IN_BUNDLE_ID / APPLE_TEAM_ID / APPLE_SIGN_IN_KEY_ID / APPLE_SIGN_IN_PRIVATE_KEY are not all set — Sign in with Apple will fail until configured.",
    );
  }
  if (env.BETTER_AUTH_SECRET === DEV_SECRET) {
    problems.push("BETTER_AUTH_SECRET is using the insecure development default.");
  }
  if (!env.EXPO_ACCESS_TOKEN) {
    problems.push("EXPO_ACCESS_TOKEN is not set — push requests to Expo will be unauthenticated.");
  }
  if (!env.APNS_KEY_ID || !env.APPLE_TEAM_ID || !env.APNS_PRIVATE_KEY) {
    problems.push(
      "APNS_KEY_ID / APPLE_TEAM_ID / APNS_PRIVATE_KEY are not all set — Live Activity delivery will be unavailable.",
    );
  }
  if (env.NODE_ENV === "production" && !env.TRUSTED_CLIENT_IP_HEADER) {
    problems.push(
      "TRUSTED_CLIENT_IP_HEADER is not set — rate limits fall back to one shared bucket per endpoint. Set it to the client-IP header the edge overwrites.",
    );
  }
  if (env.NODE_ENV === "production" && new URL(env.APP_URL).protocol !== "https:") {
    problems.push("APP_URL is not https — production must be served over TLS.");
  }

  if (attachmentsProblem) {
    // Loud, but not fatal: everything except attachments keeps working.
    console.error(
      `[env] ${attachmentsProblem}. Ask attachments are OFF (uploads answer 503 uploads_unavailable) until this is fixed.`,
    );
  } else if (env.NODE_ENV === "production" && env.ATTACHMENTS_DRIVER === "off") {
    problems.push(
      "ATTACHMENTS_DRIVER is off — agents can't attach files to asks until the attachments bucket and key are configured (ATTACHMENTS_DRIVER=s3).",
    );
  }

  if (env.NODE_ENV === "production" && env.BETTER_AUTH_SECRET === DEV_SECRET) {
    console.error("Refusing to start in production with the default BETTER_AUTH_SECRET.");
    process.exit(1);
  }

  for (const p of problems) {
    console.warn(`[env] ${p}`);
  }
}
