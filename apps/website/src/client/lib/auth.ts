import { ssoClient } from "@better-auth/sso/client";
import { createAuthClient } from "better-auth/react";
import { markAuthPending, trackWebEvent } from "./analytics";
import { clearTeamNames } from "./dashboard";

export const SSO_PROVIDER_ID = "workspace";

export const authClient = createAuthClient({
  plugins: [ssoClient()],
});

export const { useSession } = authClient;

export const signOut: typeof authClient.signOut = (...args) => {
  clearTeamNames();
  return authClient.signOut(...args);
};

export function signInWithSSO(callbackURL = "/dashboard"): Promise<unknown> {
  markAuthPending("google");
  trackWebEvent("auth_started", {
    path: window.location.pathname,
    properties: { provider: "google" },
  });
  return authClient.signIn.sso({
    providerId: SSO_PROVIDER_ID,
    callbackURL,
  });
}

/** @deprecated Alias kept for existing callers; routes through Workspace SSO. */
export const signInWithGoogle = signInWithSSO;

export function signInWithApple(callbackURL = "/dashboard"): Promise<unknown> {
  markAuthPending("apple");
  trackWebEvent("auth_started", {
    path: window.location.pathname,
    properties: { provider: "apple" },
  });
  return authClient.signIn.social({
    provider: "apple",
    callbackURL,
  });
}
