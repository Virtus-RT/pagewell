import { createHmac } from "node:crypto";
import { env } from "../env";
import { matchesAnyRootSignature } from "./root-keys";

function registrationToken(
  secret: string,
  deliveryId: string,
  activityId: string,
  expiresAt: Date,
): string {
  return createHmac("sha256", secret)
    .update("pagewell:live-activity-registration:v1\0", "utf8")
    .update(deliveryId, "utf8")
    .update("\0", "utf8")
    .update(activityId, "utf8")
    .update("\0", "utf8")
    .update(String(expiresAt.getTime()), "utf8")
    .digest("base64url");
}

export function createLiveActivityRegistrationToken(
  deliveryId: string,
  activityId: string,
  expiresAt: Date,
): string {
  return registrationToken(env.BETTER_AUTH_SECRET, deliveryId, activityId, expiresAt);
}

export function verifyLiveActivityRegistrationToken(
  supplied: string,
  deliveryId: string,
  activityId: string,
  expiresAt: Date,
): boolean {
  return matchesAnyRootSignature(supplied, (secret) =>
    registrationToken(secret, deliveryId, activityId, expiresAt),
  );
}
