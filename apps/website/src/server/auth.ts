import { expo } from "@better-auth/expo";
import { oauthProvider } from "@better-auth/oauth-provider";
import { sso } from "@better-auth/sso";
import { OAUTH_SCOPES, sanitizeDisplayText, USER_NAME_MAX_CHARS } from "@pagewell/contracts";
import { type BetterAuthPlugin, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import { db } from "./db";
import * as schema from "./db/schema";
import { env } from "./env";
import {
  AppleRevocationError,
  appleAuthConfig,
  generateAppleClientSecret,
  revokeAppleGrantsForUser,
} from "./lib/apple";
import { deleteAccountAskUploads } from "./lib/asks";
import {
  assertAppleProfileAllowed,
  buildAuthAccessPolicy,
  buildDefaultSsoProviders,
} from "./lib/auth-policy";
import { allowedAppleSignInBundleIds } from "./lib/bundle-ids";
import {
  defaultScopePlan,
  hashOAuthToken,
  mcpResourceUrls,
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  OAUTH_CONSENT_PAGE,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_TTL_SECONDS,
  withUntickedScopes,
} from "./lib/oauth";
import { publicOrigins } from "./lib/origins";
import { releaseTeamsOf } from "./lib/teams";

/**
 * Bridges `@better-auth/expo` with `@better-auth/sso` (SAML 2.0):
 * 1. `@better-auth/expo`'s `/expo-authorization-proxy` only checks `?state=` (OAuth),
 *    throwing `400 Unexpected error` for SAML URLs that carry `?RelayState=`.
 * 2. `@better-auth/expo`'s after-hook only appends `?cookie=` on `/callback` and
 *    `/oauth2/callback`, missing `/sso/saml2/callback/*` and `/sso/callback/*`.
 */
const expoSsoBridge = {
  id: "pagewell-expo-sso-bridge",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === "/expo-authorization-proxy",
        handler: createAuthMiddleware(async (ctx) => {
          const authorizationURL =
            typeof ctx.query?.authorizationURL === "string" ? ctx.query.authorizationURL : "";
          if (!authorizationURL || authorizationURL.includes("#")) return;
          let url: URL;
          try {
            url = new URL(authorizationURL);
          } catch {
            return;
          }
          if (url.searchParams.get("state") || ctx.query?.oauthState) return;
          const relayState = url.searchParams.get("RelayState");
          if (!relayState) return;
          if (url.protocol !== "https:" || url.origin === new URL(ctx.context.baseURL).origin) {
            throw new APIError("BAD_REQUEST", { message: "Invalid authorizationURL" });
          }
          const relayCookie = ctx.context.createAuthCookie("relay_state", { maxAge: 300 });
          await ctx.setSignedCookie(
            relayCookie.name,
            relayState,
            ctx.context.secret,
            relayCookie.attributes,
          );
          throw ctx.redirect(authorizationURL);
        }),
      },
    ],
    after: [
      {
        matcher: (ctx) =>
          Boolean(
            ctx.path?.startsWith("/sso/saml2/callback") || ctx.path?.startsWith("/sso/callback"),
          ),
        handler: createAuthMiddleware(async (ctx) => {
          const headers = ctx.context.responseHeaders;
          const location = headers?.get("location");
          if (!location) return;
          let redirectURL: URL;
          try {
            redirectURL = new URL(location);
          } catch {
            return;
          }
          if (redirectURL.protocol === "http:" || redirectURL.protocol === "https:") return;
          if (!ctx.context.isTrustedOrigin(location)) return;
          const cookie = headers?.get("set-cookie");
          if (!cookie) return;
          redirectURL.searchParams.set("cookie", cookie);
          ctx.setHeader("location", redirectURL.toString());
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

/**
 * A default request (no scope, or the scope `/mcp` advertises) asks for every
 * scope except `tokens:manage`, narrowed to what the client registered for,
 * and the consent page starts the opt-in ones unticked.
 */
const oauthDefaultScopes = {
  id: "pagewell-oauth-default-scopes",
  hooks: {
    before: [
      {
        matcher: (ctx) =>
          ctx.path === "/oauth2/authorize" &&
          typeof ctx.query?.client_id === "string" &&
          !(typeof ctx.query.scope === "string" && ctx.query.scope.trim()),
        handler: createAuthMiddleware(async (ctx) => {
          const { scope } = await defaultScopePlan(String(ctx.query?.client_id));
          return scope ? { context: { query: { ...ctx.query, scope } } } : undefined;
        }),
      },
    ],
    after: [
      {
        matcher: (ctx) => ctx.path === "/oauth2/authorize" && Boolean(ctx.request?.url),
        handler: createAuthMiddleware(async (ctx) => {
          const location = ctx.context.responseHeaders?.get("location");
          if (!location || !ctx.request) return;
          const session = await getSessionFromCtx(ctx).catch(() => null);
          const next = await withUntickedScopes(location, ctx.request.url, session?.user.id);
          if (next) ctx.setHeader("location", next);
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

const CLIENT_METADATA_URIS = ["client_uri", "logo_uri", "tos_uri", "policy_uri"] as const;

function isHttpsUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Dynamic registration is unauthenticated and the consent page and dashboard
 * show what a client registers, so bound its name and contacts and keep only
 * https links (a `javascript:` or `http:` URI is dropped rather than stored).
 */
const oauthClientMetadataLimits = {
  id: "pagewell-oauth-client-metadata-limits",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === "/oauth2/register",
        handler: createAuthMiddleware(async (ctx) => {
          const body = ctx.body as Record<string, unknown> | undefined;
          if (!body || typeof body !== "object") return;
          if (typeof body.client_name === "string" && body.client_name.length > 100) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_client_metadata",
              error_description: "client_name must be at most 100 characters",
            });
          }
          if (Array.isArray(body.contacts) && body.contacts.length > 5) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_client_metadata",
              error_description: "contacts must list at most 5 entries",
            });
          }
          // In place: a returned context is merged with defu, which would restore
          // deleted keys from the original body.
          for (const key of CLIENT_METADATA_URIS) {
            if (key in body && !isHttpsUrl(body[key])) delete body[key];
          }
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

const USER_IMAGE_MAX_CHARS = 2048;

/**
 * Names and avatars set through `/update-user` are shown to teammates, in
 * invite previews and push titles: keep names short, single-line and free of
 * invisible or reordering characters, and images https only.
 */
const userProfileLimits = {
  id: "pagewell-user-profile-limits",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === "/update-user",
        handler: createAuthMiddleware(async (ctx) => {
          const body = ctx.body as Record<string, unknown> | undefined;
          if (!body || typeof body !== "object") return;
          if ("name" in body) {
            const name = typeof body.name === "string" ? sanitizeDisplayText(body.name) : "";
            if (name.length < 1 || name.length > USER_NAME_MAX_CHARS) {
              throw new APIError("BAD_REQUEST", {
                message: `name must be 1 to ${USER_NAME_MAX_CHARS} characters`,
              });
            }
            body.name = name;
          }
          if ("image" in body && body.image !== null) {
            if (
              typeof body.image !== "string" ||
              body.image.length > USER_IMAGE_MAX_CHARS ||
              !isHttpsUrl(body.image)
            ) {
              throw new APIError("BAD_REQUEST", {
                message: `image must be an https URL of at most ${USER_IMAGE_MAX_CHARS} characters, or null`,
              });
            }
          }
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

const APPLE_ORIGIN = "https://appleid.apple.com";
const STATIC_TRUSTED_ORIGINS = [...publicOrigins(), "pagewell://", "pagewell://*"];

const authAccessPolicy = buildAuthAccessPolicy({
  ssoDomain: env.SSO_DOMAIN,
  authAllowedEmails: env.AUTH_ALLOWED_EMAILS,
  appleAllowedEmails: env.APPLE_ALLOWED_EMAILS,
  appleRequireAllowlist: env.APPLE_REQUIRE_ALLOWLIST,
});

const defaultSsoProviders = buildDefaultSsoProviders({
  appUrl: env.APP_URL,
  providerId: env.SSO_PROVIDER_ID,
  domain: env.SSO_DOMAIN,
  samlIssuer: env.SSO_SAML_ISSUER,
  samlEntryPoint: env.SSO_SAML_ENTRY_POINT,
  samlCert: env.SSO_SAML_CERT,
  oidcIssuer: env.SSO_OIDC_ISSUER,
  oidcDiscoveryEndpoint: env.SSO_OIDC_DISCOVERY_ENDPOINT,
  oidcClientId: env.SSO_OIDC_CLIENT_ID,
  oidcClientSecret: env.SSO_OIDC_CLIENT_SECRET,
});

const SAML_IDP_ORIGINS = [
  ...new Set(
    [env.SSO_SAML_ENTRY_POINT, env.SSO_SAML_ISSUER]
      .filter((v): v is string => Boolean(v))
      .flatMap((v) => {
        try {
          return [new URL(v).origin];
        } catch {
          return [];
        }
      }),
  ),
];

/** Apple and SAML IdP cross-site form POSTs are trusted only on their own callback paths. */
function trustedOrigins(request?: Request): string[] {
  if (!request) return STATIC_TRUSTED_ORIGINS;
  try {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/api/auth/callback/apple") {
      return [...STATIC_TRUSTED_ORIGINS, APPLE_ORIGIN];
    }
    if (pathname.startsWith("/api/auth/sso/saml2/callback/") && SAML_IDP_ORIGINS.length > 0) {
      return [...STATIC_TRUSTED_ORIGINS, ...SAML_IDP_ORIGINS];
    }
  } catch {}
  return STATIC_TRUSTED_ORIGINS;
}

/**
 * Runs before Better Auth deletes an account: revoke Apple grants first (the
 * step that can fail), then hand over or delete the user's teams.
 */
export async function beforeDeleteUser(userId: string): Promise<void> {
  try {
    await revokeAppleGrantsForUser(userId);
  } catch (error) {
    if (error instanceof AppleRevocationError) {
      throw new APIError("CONFLICT", {
        message: `Your account was not deleted. ${error.message}`,
      });
    }
    throw error;
  }
  await releaseTeamsOf(userId);
  // Ask attachments: the rows cascade with the account, so the stored
  // objects go first (the bucket's lifecycle rule is the backstop).
  await deleteAccountAskUploads(userId);
}

export const auth = betterAuth({
  appName: "Pagewell",
  baseURL: env.APP_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: "sqlite",
    schema,
  }),
  session: {
    // Stay signed in until the user explicitly signs out: 1 year (under the
    // 400-day browser cookie cap), slid forward once a day by /get-session.
    // freshAge: 0 so account deletion (App Store 5.1.1(v)) still works on a
    // long-lived OAuth session without failing with SESSION_EXPIRED after 24h.
    expiresIn: 60 * 60 * 24 * 365,
    updateAge: 60 * 60 * 24,
    freshAge: 0,
  },
  account: {
    encryptOAuthTokens: true,
  },
  user: {
    deleteUser: {
      enabled: true,
      beforeDelete: async (user) => beforeDeleteUser(user.id),
    },
  },
  emailAndPassword: {
    enabled: true,
    // Public self-registration stays off; only the pre-provisioned App Review
    // credential account can sign in with email and password.
    disableSignUp: true,
  },
  socialProviders: {
    apple: async () => {
      const clientId = env.APPLE_SIGN_IN_SERVICE_ID ?? "";
      const configured =
        clientId && env.APPLE_TEAM_ID && env.APPLE_SIGN_IN_KEY_ID && env.APPLE_SIGN_IN_PRIVATE_KEY;
      return {
        clientId,
        clientSecret: configured
          ? await generateAppleClientSecret(
              clientId,
              appleAuthConfig(),
              undefined,
              180 * 24 * 60 * 60,
            )
          : "",
        appBundleIdentifier: env.APPLE_SIGN_IN_BUNDLE_ID,
        // Better Auth 1.6.25's appBundleIdentifier alone replaces the web audience;
        // audience explicitly accepts the Services ID and every active native App ID.
        audience: [...new Set([clientId, ...allowedAppleSignInBundleIds()])],
        mapProfileToUser: async (profile) => {
          const normalizedEmail = profile.email?.trim().toLowerCase() ?? "";
          let hasExistingApprovedUser = false;
          if (profile.sub) {
            const linked = await db
              .select({ id: schema.account.id })
              .from(schema.account)
              .where(
                and(
                  eq(schema.account.providerId, "apple"),
                  eq(schema.account.accountId, profile.sub),
                ),
              )
              .limit(1);
            hasExistingApprovedUser = linked.length > 0;
          }
          if (!hasExistingApprovedUser && normalizedEmail) {
            const existing = await db
              .select({ id: schema.user.id })
              .from(schema.user)
              .where(eq(schema.user.email, normalizedEmail))
              .limit(1);
            hasExistingApprovedUser = existing.length > 0;
          }
          assertAppleProfileAllowed(
            {
              email: normalizedEmail,
              hasExistingApprovedUser,
            },
            authAccessPolicy,
          );
          return {};
        },
      };
    },
  },
  plugins: [
    expoSsoBridge,
    expo(),
    sso({
      providersLimit: 0,
      defaultOverrideUserInfo: true,
      ...(defaultSsoProviders.length > 0 ? { defaultSSO: defaultSsoProviders } : {}),
    }),
    // OAuth 2.1 authorization server for the remote MCP server at /mcp.
    oauthProvider({
      loginPage: OAUTH_CONSENT_PAGE,
      consentPage: OAUTH_CONSENT_PAGE,
      scopes: [...OAUTH_SCOPES],
      // Tokens are only ever issued for the MCP server.
      // The MCP URL on every public origin, so clients set up on an earlier
      // domain keep refreshing their tokens.
      validAudiences: mcpResourceUrls(),
      grantTypes: ["authorization_code", "refresh_token"],
      // MCP clients (Claude, OpenCode, Cursor, …) register themselves as public
      // PKCE clients; registration never grants anything without consent.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      allowPublicClientPrelogin: true,
      // Opaque, hashed, database-backed tokens so revocation is immediate.
      disableJwtPlugin: true,
      storeTokens: { hash: async (token) => hashOAuthToken(token) },
      prefix: {
        opaqueAccessToken: OAUTH_ACCESS_TOKEN_PREFIX,
        refreshToken: OAUTH_REFRESH_TOKEN_PREFIX,
      },
      accessTokenExpiresIn: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
      refreshTokenExpiresIn: OAUTH_REFRESH_TOKEN_TTL_SECONDS,
      // Served at the origin root by routes/oauth.ts.
      silenceWarnings: { oauthAuthServerConfig: true },
    }),
    oauthDefaultScopes,
    oauthClientMetadataLimits,
    userProfileLimits,
  ],
  trustedOrigins,
  advanced: {
    // Rate limits (e.g. OAuth client registration) key on the client IP. Only a
    // header the trusted edge overwrites is used; forwarded headers sent by the
    // client itself are spoofable, so without one no header is read at all
    // (Better Auth would otherwise default to X-Forwarded-For).
    ipAddress: {
      ipAddressHeaders: env.TRUSTED_CLIENT_IP_HEADER ? [env.TRUSTED_CLIENT_IP_HEADER] : [],
    },
    ...(env.APP_URL.startsWith("https://")
      ? {
          // Apple and SAML IdPs return callbacks with cross-site form POSTs, so
          // both OAuth `state` and SAML `relay_state` cookies need SameSite=None.
          cookies: {
            state: { attributes: { sameSite: "none" as const, secure: true } },
            relay_state: { attributes: { sameSite: "none" as const, secure: true } },
          },
        }
      : {}),
  },
});

export type Session = typeof auth.$Infer.Session;
