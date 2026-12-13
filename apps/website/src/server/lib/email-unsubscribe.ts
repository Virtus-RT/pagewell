import { createHmac } from "node:crypto";
import { env } from "../env";
import { matchesAnyRootSignature } from "./root-keys";

/**
 * Unsubscribe links for product emails. The token is an HMAC of the user ID,
 * so a link works without signing in and only for that one account. Links in
 * emails already sent keep working while their secret is a fallback. Links look like
 * `${APP_URL}/unsubscribe?u=<userId>&t=<token>` (the page) and
 * `${APP_URL}/api/email/unsubscribe?u=<userId>&t=<token>` (RFC 8058 one-click).
 */
const PURPOSE = "pagewell:email-unsubscribe:v1:";

function signUnsubscribe(secret: string, userId: string): string {
  return createHmac("sha256", secret)
    .update(PURPOSE + userId)
    .digest("base64url")
    .slice(0, 32);
}

export function unsubscribeToken(userId: string): string {
  return signUnsubscribe(env.BETTER_AUTH_SECRET, userId);
}

export function verifyUnsubscribeToken(userId: string, token: string): boolean {
  if (!userId || !token) return false;
  return matchesAnyRootSignature(token, (secret) => signUnsubscribe(secret, userId));
}
