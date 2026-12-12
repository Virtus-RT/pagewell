import { describe, expect, it } from "vitest";
import {
  assertAppleProfileAllowed,
  buildAuthAccessPolicy,
  buildDefaultSsoProviders,
} from "./auth-policy";

describe("auth access policy", () => {
  const restrictedPolicy = buildAuthAccessPolicy({
    ssoDomain: "example-workspace.com",
    authAllowedEmails: "contractor@external.test",
    appleAllowedEmails: "reviewer@apple-review.test",
  });

  it("allows explicitly allowlisted emails on Apple", () => {
    expect(() =>
      assertAppleProfileAllowed(
        { email: "reviewer@apple-review.test", hasExistingApprovedUser: false },
        restrictedPolicy,
      ),
    ).not.toThrow();

    expect(() =>
      assertAppleProfileAllowed(
        { email: "contractor@external.test", hasExistingApprovedUser: false },
        restrictedPolicy,
      ),
    ).not.toThrow();
  });

  it("rejects unapproved Apple signups when restricted, but allows existing approved users", () => {
    expect(() =>
      assertAppleProfileAllowed(
        { email: "stranger@icloud.com", hasExistingApprovedUser: false },
        restrictedPolicy,
      ),
    ).toThrow(/restricted/i);

    expect(() =>
      assertAppleProfileAllowed(
        { email: "private-relay@privaterelay.appleid.com", hasExistingApprovedUser: true },
        restrictedPolicy,
      ),
    ).not.toThrow();
  });

  it("builds SAML 2.0 default SSO config when SAML env vars are provided", () => {
    const providers = buildDefaultSsoProviders({
      appUrl: "https://pagewell.xyz",
      providerId: "workspace",
      domain: "example-workspace.com",
      samlIssuer: "https://accounts.google.com/o/saml2?idpid=C01234567",
      samlEntryPoint: "https://accounts.google.com/o/saml2/idp?idpid=C01234567",
      samlCert: "-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----",
    });
    expect(providers).toHaveLength(1);
    expect(providers[0]?.providerId).toBe("workspace");
    expect(providers[0]?.domain).toBe("example-workspace.com");
    expect(providers[0]?.samlConfig?.callbackUrl).toBe(
      "https://pagewell.xyz/api/auth/sso/saml2/callback/workspace",
    );
    expect(providers[0]?.samlConfig?.cert).toContain("\nABC\n");
  });

  it("builds OIDC default SSO config when OIDC env vars are provided", () => {
    const providers = buildDefaultSsoProviders({
      appUrl: "https://pagewell.xyz",
      providerId: "workspace",
      domain: "example-workspace.com",
      oidcIssuer: "https://accounts.google.com",
      oidcClientId: "client-123",
      oidcClientSecret: "secret-456",
    });
    expect(providers).toHaveLength(1);
    expect(providers[0]?.oidcConfig?.discoveryEndpoint).toBe(
      "https://accounts.google.com/.well-known/openid-configuration",
    );
  });

  it("remains unrestricted on Apple when no allowlist or SSO domain is configured", () => {
    const openPolicy = buildAuthAccessPolicy({});
    expect(() =>
      assertAppleProfileAllowed(
        { email: "anyone@icloud.com", hasExistingApprovedUser: false },
        openPolicy,
      ),
    ).not.toThrow();
  });
});
