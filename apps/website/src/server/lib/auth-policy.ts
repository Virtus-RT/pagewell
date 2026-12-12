import type { OIDCConfig, SAMLConfig } from "@better-auth/sso";
import { APIError } from "better-auth/api";

export interface AuthAccessPolicy {
  readonly authAllowedEmails: ReadonlySet<string>;
  readonly appleAllowedEmails: ReadonlySet<string>;
  readonly restrictApple: boolean;
}

export function parseCsvSet(raw?: string): Set<string> {
  if (!raw) return new Set();
  const values = new Set<string>();
  for (const part of raw.split(",")) {
    const normalized = part.trim().toLowerCase();
    if (normalized) values.add(normalized);
  }
  return values;
}

export function buildAuthAccessPolicy(input: {
  ssoDomain?: string;
  authAllowedEmails?: string;
  appleAllowedEmails?: string;
  appleRequireAllowlist?: boolean;
}): AuthAccessPolicy {
  const authAllowedEmails = parseCsvSet(input.authAllowedEmails);
  const appleAllowedEmails = parseCsvSet(input.appleAllowedEmails);
  const restrictApple =
    Boolean(input.appleRequireAllowlist) ||
    appleAllowedEmails.size > 0 ||
    Boolean(input.ssoDomain?.trim());
  return {
    authAllowedEmails,
    appleAllowedEmails,
    restrictApple,
  };
}

export function assertAppleProfileAllowed(
  profile: {
    email?: string | null;
    hasExistingApprovedUser: boolean;
  },
  policy: AuthAccessPolicy,
): void {
  if (!policy.restrictApple) return;
  if (profile.hasExistingApprovedUser) return;

  const email = profile.email?.trim().toLowerCase() ?? "";
  if (email && (policy.appleAllowedEmails.has(email) || policy.authAllowedEmails.has(email))) {
    return;
  }

  throw new APIError("FORBIDDEN", {
    message: "Sign in with Apple is restricted to approved accounts.",
  });
}

export function normalizePemCert(value: string): string {
  const normalized = value.replace(/\\n/g, "\n").trim();
  if (normalized.includes("BEGIN CERTIFICATE")) return normalized;
  const decoded = Buffer.from(normalized, "base64").toString("utf8").trim();
  if (decoded.includes("BEGIN CERTIFICATE")) return decoded;
  return normalized;
}

export interface DefaultSsoProviderConfig {
  domain: string;
  providerId: string;
  samlConfig?: SAMLConfig;
  oidcConfig?: OIDCConfig;
}

export function buildDefaultSsoProviders(input: {
  appUrl: string;
  providerId: string;
  domain?: string;
  samlIssuer?: string;
  samlEntryPoint?: string;
  samlCert?: string;
  oidcIssuer?: string;
  oidcDiscoveryEndpoint?: string;
  oidcClientId?: string;
  oidcClientSecret?: string;
}): DefaultSsoProviderConfig[] {
  const domain = input.domain?.trim().toLowerCase();
  if (!domain) return [];

  const origin = new URL(input.appUrl).origin;
  const providerId = input.providerId.trim() || "workspace";

  if (input.samlIssuer && input.samlEntryPoint && input.samlCert) {
    const callbackUrl = `${origin}/api/auth/sso/saml2/callback/${providerId}`;
    const spEntityId = `${origin}/api/auth/sso/saml2/sp/metadata?providerId=${encodeURIComponent(providerId)}`;
    return [
      {
        domain,
        providerId,
        samlConfig: {
          issuer: input.samlIssuer,
          entryPoint: input.samlEntryPoint,
          cert: normalizePemCert(input.samlCert),
          callbackUrl,
          idpInitiatedCallbackUrl: "/dashboard",
          wantAssertionsSigned: true,
          spMetadata: {
            entityID: spEntityId,
          },
          mapping: {
            id: "nameID",
            email: "email",
            firstName: "firstName",
            lastName: "lastName",
          },
        },
      },
    ];
  }

  if (input.oidcIssuer && input.oidcClientId && input.oidcClientSecret) {
    const issuer = input.oidcIssuer.replace(/\/+$/, "");
    return [
      {
        domain,
        providerId,
        oidcConfig: {
          issuer,
          pkce: true,
          clientId: input.oidcClientId,
          clientSecret: input.oidcClientSecret,
          discoveryEndpoint:
            input.oidcDiscoveryEndpoint ?? `${issuer}/.well-known/openid-configuration`,
          scopes: ["openid", "email", "profile"],
          overrideUserInfo: true,
        },
      },
    ];
  }

  return [];
}
