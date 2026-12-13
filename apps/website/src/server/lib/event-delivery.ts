import { and, count, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { agentNotification, event, interaction, pushDelivery } from "../db/schema";

/** A delivery still `processing` this long after it started, with nothing left to send, died mid-way. */
export const STALE_DELIVERY_MS = 150_000;
/** The push TTL: a notification older than this is not delivered again. */
const REDRIVE_MAX_AGE_MS = 60 * 60_000;

type EventRow = typeof event.$inferSelect;
type NotificationRow = typeof agentNotification.$inferSelect;
interface Totals {
  total: number;
  accepted: number;
  pending: number;
}

/** Pushes recorded for one notification since its latest delivery attempt started. */
async function pushTotals(notificationId: string, since: Date): Promise<Totals> {
  const [row] = await db
    .select({
      total: count(),
      accepted: sql<number>`coalesce(sum(${pushDelivery.ticketId} is not null), 0)`,
      pending: sql<number>`coalesce(sum(${pushDelivery.status} in ('sending', 'retrying')), 0)`,
    })
    .from(pushDelivery)
    .where(
      and(
        eq(pushDelivery.sourceKind, "event"),
        eq(pushDelivery.sourceId, notificationId),
        gte(pushDelivery.createdAt, since),
      ),
    );
  return {
    total: row?.total ?? 0,
    accepted: Number(row?.accepted ?? 0),
    pending: Number(row?.pending ?? 0),
  };
}

function eventStatus({ total, accepted, pending }: Totals): string {
  if (pending > 0) return accepted > 0 ? "partial" : "processing";
  return accepted === total ? "accepted" : accepted > 0 ? "partial" : "failed";
}

const SETTLEABLE_EVENT_STATUSES = ["processing", "partial", "accepted", "failed"];

/**
 * Recomputes a webhook event's (or agent notification's) delivery from its
 * pushes, after background retries changed them. Idempotent.
 */
export async function syncEventDelivery(notificationId: string): Promise<void> {
  const [row] = await db.select().from(event).where(eq(event.id, notificationId)).limit(1);
  if (row) {
    const totals = await pushTotals(row.id, row.deliveryStartedAt ?? row.createdAt);
    if (totals.total === 0) return;
    await db
      .update(event)
      .set({
        status: eventStatus(totals),
        deliveredCount: totals.accepted,
        ...(totals.accepted === totals.total ? { error: null } : {}),
      })
      .where(and(eq(event.id, row.id), inArray(event.status, SETTLEABLE_EVENT_STATUSES)));
    await db
      .update(interaction)
      .set({ acceptedCount: totals.accepted })
      .where(eq(interaction.eventId, row.id));
    return;
  }
  const [notification] = await db
    .select()
    .from(agentNotification)
    .where(eq(agentNotification.id, notificationId))
    .limit(1);
  if (!notification) return;
  const totals = await pushTotals(
    notification.id,
    notification.deliveryStartedAt ?? notification.createdAt,
  );
  if (totals.total === 0) return;
  await db
    .update(agentNotification)
    .set({ acceptedCount: totals.accepted })
    .where(eq(agentNotification.id, notification.id));
}

/**
 * Claims an Idempotency-Key replay of a webhook event for a fresh delivery
 * when the first one failed, or died before sending anything. A stale event
 * whose pushes were all sent is settled from them instead of resent. Returns
 * the claimed event, or null when the stored outcome stands.
 */
export async function claimEventRedrive(row: EventRow, now = new Date()): Promise<EventRow | null> {
  const started = row.deliveryStartedAt ?? row.createdAt;
  if (row.status === "processing") {
    if (now.getTime() - started.getTime() < STALE_DELIVERY_MS) return null;
    const totals = await pushTotals(row.id, started);
    if (totals.pending > 0) return null;
    if (totals.total > 0) {
      await syncEventDelivery(row.id);
      return null;
    }
  } else if (row.status !== "failed") {
    return null;
  }
  const [claimed] = await db
    .update(event)
    .set({ status: "processing", deliveryStartedAt: now, error: null })
    .where(
      and(
        eq(event.id, row.id),
        eq(event.status, row.status),
        sql`coalesce(${event.deliveryStartedAt}, ${event.createdAt}) = ${started.getTime()}`,
      ),
    )
    .returning();
  return claimed ?? null;
}

/**
 * The agent-notification twin of claimEventRedrive. These rows keep no
 * status, so the pushes decide: none accepted and none pending is a failed
 * delivery; no pushes at all, long after the start, is one that died first.
 */
export async function claimNotificationRedrive(
  row: NotificationRow,
  now = new Date(),
): Promise<NotificationRow | null> {
  const started = row.deliveryStartedAt ?? row.createdAt;
  // A push this old would arrive stale, and the record of why it was held is gone by then.
  if (now.getTime() - row.createdAt.getTime() > REDRIVE_MAX_AGE_MS) return null;
  const totals = await pushTotals(row.id, started);
  if (totals.pending > 0 || totals.accepted > 0) return null;
  if (totals.total === 0 && now.getTime() - started.getTime() < STALE_DELIVERY_MS) return null;
  const [claimed] = await db
    .update(agentNotification)
    .set({ deliveryStartedAt: now, acceptedCount: 0 })
    .where(
      and(
        eq(agentNotification.id, row.id),
        sql`coalesce(${agentNotification.deliveryStartedAt}, ${agentNotification.createdAt}) = ${started.getTime()}`,
      ),
    )
    .returning();
  return claimed ?? null;
}
