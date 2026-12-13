import { createHmac } from "node:crypto";
import { env } from "../env";
import { matchesAnyRootSignature } from "./root-keys";

interface CredentialInput {
  interactionId: string;
  deliveryId: string;
  deviceId: string;
  actionDigest: string;
  expiresAt: Date;
}

function interactionCredential(secret: string, input: CredentialInput): string {
  return createHmac("sha256", secret)
    .update("pagewell:live-activity-interaction:v1\0", "utf8")
    .update(input.interactionId, "utf8")
    .update("\0", "utf8")
    .update(input.deliveryId, "utf8")
    .update("\0", "utf8")
    .update(input.deviceId, "utf8")
    .update("\0", "utf8")
    .update(input.actionDigest, "utf8")
    .update("\0", "utf8")
    .update(String(input.expiresAt.getTime()), "utf8")
    .digest("base64url");
}

export function createLiveActivityInteractionCredential(input: CredentialInput): string {
  return interactionCredential(env.BETTER_AUTH_SECRET, input);
}

export function verifyLiveActivityInteractionCredential(
  supplied: string,
  input: CredentialInput,
): boolean {
  return matchesAnyRootSignature(supplied, (secret) => interactionCredential(secret, input));
}
