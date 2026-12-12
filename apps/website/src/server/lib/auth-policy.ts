import { APIError } from "better-auth/api";

export interface AuthAccessPolicy {
  readonly googleAllowedHostedDomains: ReadonlySet<string>;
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
  googleAllowedHostedDomains?: string;
  authAllowedEmails?: string;
  appleAllowedEmails?: string;
  appleRequireAllowlist?: boolean;
}): AuthAccessPolicy {
  const googleAllowedHostedDomains = parseCsvSet(input.googleAllowedHostedDomains);
  const authAllowedEmails = parseCsvSet(input.authAllowedEmails);
  const appleAllowedEmails = parseCsvSet(input.appleAllowedEmails);
  const restrictApple =
    Boolean(input.appleRequireAllowlist) ||
    appleAllowedEmails.size > 0 ||
    googleAllowedHostedDomains.size > 0;
  return {
    googleAllowedHostedDomains,
    authAllowedEmails,
    appleAllowedEmails,
    restrictApple,
  };
}

export function assertGoogleProfileAllowed(
  profile: {
    email?: string | null;
    emailVerified?: boolean | null;
    hostedDomain?: string | null;
  },
  policy: AuthAccessPolicy,
): void {
  if (policy.googleAllowedHostedDomains.size === 0 && policy.authAllowedEmails.size === 0) {
    return;
  }
  const email = profile.email?.trim().toLowerCase() ?? "";
  if (!email || profile.emailVerified !== true) {
    throw new APIError("FORBIDDEN", {
      message: "Sign in with Google requires a verified workspace account.",
    });
  }
  if (policy.authAllowedEmails.has(email)) return;

  const hd = profile.hostedDomain?.trim().toLowerCase() ?? "";
  const emailDomain = email.includes("@") ? email.slice(email.lastIndexOf("@") + 1) : "";
  if (hd && policy.googleAllowedHostedDomains.has(hd) && emailDomain === hd) {
    return;
  }

  throw new APIError("FORBIDDEN", {
    message: "Sign in with Google is restricted to authorized workspace accounts.",
  });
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
