import { describe, expect, it } from "vitest";
import {
  assertAppleProfileAllowed,
  assertGoogleProfileAllowed,
  buildAuthAccessPolicy,
} from "./auth-policy";

describe("auth access policy", () => {
  const restrictedPolicy = buildAuthAccessPolicy({
    googleAllowedHostedDomains: "example-workspace.com",
    authAllowedEmails: "contractor@external.test",
    appleAllowedEmails: "reviewer@apple-review.test",
  });

  it("allows verified Google Workspace accounts from the configured hosted domain", () => {
    expect(() =>
      assertGoogleProfileAllowed(
        {
          email: "alice@example-workspace.com",
          emailVerified: true,
          hostedDomain: "example-workspace.com",
        },
        restrictedPolicy,
      ),
    ).not.toThrow();
  });

  it("rejects personal Gmail and other Google Workspace tenants", () => {
    expect(() =>
      assertGoogleProfileAllowed(
        { email: "alice@gmail.com", emailVerified: true, hostedDomain: undefined },
        restrictedPolicy,
      ),
    ).toThrow(/restricted/i);

    expect(() =>
      assertGoogleProfileAllowed(
        { email: "alice@other.com", emailVerified: true, hostedDomain: "other.com" },
        restrictedPolicy,
      ),
    ).toThrow(/restricted/i);
  });

  it("rejects spoofed hosted domain when email domain does not match", () => {
    expect(() =>
      assertGoogleProfileAllowed(
        {
          email: "alice@gmail.com",
          emailVerified: true,
          hostedDomain: "example-workspace.com",
        },
        restrictedPolicy,
      ),
    ).toThrow(/restricted/i);
  });

  it("rejects unverified Google accounts", () => {
    expect(() =>
      assertGoogleProfileAllowed(
        {
          email: "alice@example-workspace.com",
          emailVerified: false,
          hostedDomain: "example-workspace.com",
        },
        restrictedPolicy,
      ),
    ).toThrow(/verified/i);
  });

  it("allows explicitly allowlisted emails on Google and Apple", () => {
    expect(() =>
      assertGoogleProfileAllowed(
        { email: "contractor@external.test", emailVerified: true, hostedDomain: undefined },
        restrictedPolicy,
      ),
    ).not.toThrow();

    expect(() =>
      assertAppleProfileAllowed(
        { email: "reviewer@apple-review.test", hasExistingApprovedUser: false },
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

  it("remains unrestricted when no allowlist or hosted domain is configured", () => {
    const openPolicy = buildAuthAccessPolicy({});
    expect(() =>
      assertGoogleProfileAllowed({ email: "anyone@gmail.com", emailVerified: true }, openPolicy),
    ).not.toThrow();
    expect(() =>
      assertAppleProfileAllowed(
        { email: "anyone@icloud.com", hasExistingApprovedUser: false },
        openPolicy,
      ),
    ).not.toThrow();
  });
});
