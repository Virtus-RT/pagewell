import { createHash } from "node:crypto";
import { and, eq, isNull, lt, ne, or } from "drizzle-orm";
import { db } from "../db";
import { agentNotification, event } from "../db/schema";

/**
 * Identifier shared by every notification that carries the same sender key
 * from the same service (webhook) or API token (agent). iOS receives it as the
 * APNs collapse ID and Android as the tray tag, so a later notification
 * replaces the earlier one in place, the way pages and alarms replace their
 * own alerts. Hashed so a key's text never reaches the push and the id stays
 * under the 64-byte APNs limit.
 */
export function updateCollapseId(scopeId: string, key: string): string {
  const digest = createHash("sha256").update(scopeId).update("\0").update(key).digest("hex");
  return `pagewell-update-${digest.slice(0, 32)}`;
}

/**
 * Hides the earlier webhook events with the same key from the inbox once the
 * new one is out. Only rows created before `newer` are touched (ties broken by
 * id), so two racing requests converge on the later one instead of hiding each
 * other. The rows themselves stay: delivery history and idempotency replays
 * still find them.
 */
export async function supersedeEarlierEvents(
  serviceId: string,
  key: string,
  newer: { id: string; createdAt: Date },
): Promise<void> {
  await db
    .update(event)
    .set({ supersededById: newer.id })
    .where(
      and(
        eq(event.serviceId, serviceId),
        eq(event.updateKey, key),
        isNull(event.supersededById),
        ne(event.id, newer.id),
        or(
          lt(event.createdAt, newer.createdAt),
          and(eq(event.createdAt, newer.createdAt), lt(event.id, newer.id)),
        ),
      ),
    );
}

/** Agent counterpart of {@link supersedeEarlierEvents}, scoped to one API token. */
export async function supersedeEarlierAgentNotifications(
  tokenId: string,
  key: string,
  newer: { id: string; createdAt: Date },
): Promise<void> {
  await db
    .update(agentNotification)
    .set({ supersededById: newer.id })
    .where(
      and(
        eq(agentNotification.requesterTokenId, tokenId),
        eq(agentNotification.updateKey, key),
        isNull(agentNotification.supersededById),
        ne(agentNotification.id, newer.id),
        or(
          lt(agentNotification.createdAt, newer.createdAt),
          and(eq(agentNotification.createdAt, newer.createdAt), lt(agentNotification.id, newer.id)),
        ),
      ),
    );
}
