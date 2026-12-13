import { createHash } from "node:crypto";
import {
  DEVICE_PLATFORMS,
  sanitizeDisplayText,
  type TeamNotificationResponse,
  type TeamRecipient,
} from "@pagewell/contracts";
import { and, count, eq, gte, inArray, ne } from "drizzle-orm";
import { db } from "../db";
import {
  agentNotification,
  device,
  team,
  teamMember,
  teamNotification,
  user as userTable,
} from "../db/schema";
import { env } from "../env";
import { track } from "./analytics";
import { newId } from "./id";
import { buildPushMessages, sendPushMessages } from "./push";
import { applyQuiet } from "./quiet";
import { recipientAcceptsTeamNotification } from "./recipient-policy";

/** Who is sending: an agent token, or a webhook service acting for its owner. */
export interface TeamNotificationSender {
  /** The account whose team membership and rate limits apply. */
  userId: string;
  /** `tok_…` or `svc_…`: scopes the Idempotency-Key. */
  ref: string;
  /** Shown to recipients when the sender is a service rather than a person. */
  serviceTitle?: string;
  /** For a service that belongs to a team through its on-call group. */
  serviceTeamId?: string | null;
}

export interface TeamNotificationContent {
  title: string;
  body: string;
  url?: string;
  summary?: string;
  bodyFormat?: string;
}

export type TeamNotificationOutcome =
  | { ok: true; status: 200 | 201; body: TeamNotificationResponse }
  | { ok: false; status: 400 | 404 | 409 | 429; error: string; retryAfterSeconds?: number };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The request fields a teammate notification cannot be combined with, and why. */
const INCOMPATIBLE_FIELDS = [
  ["deviceIds", "picks the sender's own devices"],
  ["response", "prompts cannot go to other people"],
  ["oncall", "pages use the on-call endpoints"],
  ["callback", "teammates are not tracked"],
  ["appId", "web apps are the sender's own"],
  ["project", "projects are the recipient's own"],
  ["imageUrl", "teammates cannot set their own icon"],
  ["priority", "a teammate cannot make it louder or quieter"],
  ["key", "updating in place is for the sender's own notifications"],
  ["pictureUrl", "pictures are for the sender's own notifications"],
] as const;

/** An error message when `request` mixes `recipient` with a field it cannot be combined with. */
export function teamRecipientConflict(request: object): string | undefined {
  const fields = request as Record<string, unknown>;
  for (const [field, reason] of INCOMPATIBLE_FIELDS) {
    if (fields[field] !== undefined) return `recipient cannot be combined with ${field}: ${reason}`;
  }
  return undefined;
}

function hashRequest(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Per-minute windows per team and per sender, like the page limits: counts
 * sends (not recipients) and runs inside the insert's transaction.
 */
function rateLimited(tx: Tx, teamId: string, senderUserId: string): "team" | "account" | null {
  const since = new Date(Date.now() - 60_000);
  const teamUsage = tx
    .select({ value: count() })
    .from(teamNotification)
    .where(and(eq(teamNotification.teamId, teamId), gte(teamNotification.createdAt, since)))
    .get();
  if ((teamUsage?.value ?? 0) >= env.SERVICE_RATE_LIMIT_PER_MINUTE) return "team";
  const senderUsage = tx
    .select({ value: count() })
    .from(teamNotification)
    .where(
      and(eq(teamNotification.senderUserId, senderUserId), gte(teamNotification.createdAt, since)),
    )
    .get();
  if ((senderUsage?.value ?? 0) >= env.ACCOUNT_RATE_LIMIT_PER_MINUTE) return "account";
  return null;
}

const NOT_A_MEMBER = { ok: false, status: 404, error: "Team not found" } as const;

function replay(
  row: typeof teamNotification.$inferSelect,
  teamName: string,
): TeamNotificationOutcome {
  return {
    ok: true,
    status: 200,
    body: {
      id: row.id,
      team: { id: row.teamId, name: teamName },
      reached: row.reached,
      accepted: row.accepted,
      idempotent: true,
    },
  };
}

/**
 * Sends a plain notification to one member of a team, or to every member but
 * the sender. Both sides must currently be members (a service may also send
 * for the team its on-call group belongs to). It lands in each recipient's
 * inbox, named for the sender and team, as an ordinary alert: no level above
 * active, no prompt, no callback.
 */
export async function sendTeamNotification(input: {
  sender: TeamNotificationSender;
  recipient: TeamRecipient;
  content: TeamNotificationContent;
  idempotencyKey?: string;
}): Promise<TeamNotificationOutcome> {
  const { sender, recipient, content } = input;
  const [teamRow] = await db
    .select({ id: team.id, name: team.name })
    .from(team)
    .where(eq(team.id, recipient.teamId))
    .limit(1);
  if (!teamRow) return NOT_A_MEMBER;

  const [senderMember] = await db
    .select({ userId: teamMember.userId })
    .from(teamMember)
    .where(and(eq(teamMember.teamId, teamRow.id), eq(teamMember.userId, sender.userId)))
    .limit(1);
  if (!senderMember && sender.serviceTeamId !== teamRow.id) return NOT_A_MEMBER;

  if (recipient.userId === sender.userId) {
    return {
      ok: false,
      status: 400,
      error: "recipient.userId is you; omit recipient to notify your own devices",
    };
  }
  const memberFilter = recipient.userId
    ? and(eq(teamMember.teamId, teamRow.id), eq(teamMember.userId, recipient.userId))
    : and(eq(teamMember.teamId, teamRow.id), ne(teamMember.userId, sender.userId));
  const members = await db
    .select({ userId: teamMember.userId })
    .from(teamMember)
    .where(memberFilter);
  if (recipient.userId && members.length === 0) {
    return { ok: false, status: 404, error: "recipient.userId is not a member of this team" };
  }

  const requestHash = hashRequest({ recipient, content });
  const findReplay = async () => {
    if (!input.idempotencyKey) return undefined;
    const [existing] = await db
      .select()
      .from(teamNotification)
      .where(
        and(
          eq(teamNotification.senderRef, sender.ref),
          eq(teamNotification.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1);
    return existing;
  };
  const conflictOrReplay = (existing: typeof teamNotification.$inferSelect | undefined) => {
    if (!existing) return undefined;
    if (existing.requestHash !== requestHash) {
      return {
        ok: false,
        status: 409,
        error: "Idempotency-Key was already used with a different payload",
      } as const;
    }
    return replay(existing, teamRow.name);
  };
  const earlier = conflictOrReplay(await findReplay());
  if (earlier) return earlier;

  const [senderUser] = await db
    .select({ name: userTable.name })
    .from(userTable)
    .where(eq(userTable.id, sender.userId))
    .limit(1);
  const senderName = sanitizeDisplayText(sender.serviceTitle ?? senderUser?.name ?? "A teammate");
  const sourceName = sanitizeDisplayText(`${senderName} in ${teamRow.name}`);

  const sendId = newId("tnot");
  let limited: "team" | "account" | null;
  try {
    limited = db.transaction((tx) => {
      const reason = rateLimited(tx, teamRow.id, sender.userId);
      if (!reason) {
        tx.insert(teamNotification)
          .values({
            id: sendId,
            teamId: teamRow.id,
            senderUserId: sender.userId,
            senderRef: sender.ref,
            recipientUserId: recipient.userId ?? null,
            idempotencyKey: input.idempotencyKey ?? null,
            requestHash: input.idempotencyKey ? requestHash : null,
            createdAt: new Date(),
          })
          .run();
      }
      return reason;
    });
  } catch (error) {
    // A concurrent request with the same Idempotency-Key won the insert.
    const raced = conflictOrReplay(await findReplay());
    if (raced) return raced;
    throw error;
  }
  if (limited) {
    return {
      ok: false,
      status: 429,
      error: limited === "team" ? "Team rate limit exceeded" : "Account rate limit exceeded",
      retryAfterSeconds: 60,
    };
  }

  const title = sanitizeDisplayText(content.title);
  const body = sanitizeDisplayText(content.body);
  // The banner leads with who sent it, which a sender cannot forge by choosing a title.
  const pushBody = content.summary
    ? sanitizeDisplayText(content.summary)
    : title === "Pagewell"
      ? body
      : `${title}: ${body}`;
  let reached = 0;
  let accepted = 0;
  for (const member of members) {
    try {
      if (
        !(await recipientAcceptsTeamNotification(member.userId, {
          teamId: teamRow.id,
          senderUserId: sender.userId,
        }))
      ) {
        continue;
      }
      const notificationId = newId("anot");
      await db.insert(agentNotification).values({
        id: notificationId,
        userId: member.userId,
        requesterTokenId: null,
        sourceName,
        title,
        body,
        url: content.url ?? null,
        summary: content.summary ?? null,
        bodyFormat: content.bodyFormat ?? null,
        teamNotificationId: sendId,
        createdAt: new Date(),
      });
      reached += 1;
      const devices = await db
        .select({ token: device.expoPushToken })
        .from(device)
        .where(
          and(
            eq(device.userId, member.userId),
            eq(device.active, true),
            inArray(device.platform, DEVICE_PLATFORMS),
          ),
        );
      if (devices.length === 0) continue;
      const quiet = await applyQuiet({
        userId: member.userId,
        serviceId: null,
        projectId: null,
        notification: { kind: "agent_notification", id: notificationId, sourceName },
      });
      if (quiet.skipPush) continue;
      const result = await sendPushMessages(
        quiet.shape(
          buildPushMessages({
            to: devices.map((row) => row.token),
            eventId: notificationId,
            serviceId: "pagewell-teams",
            conversationKey: `team-${teamRow.id}`,
            resolved: {
              title: sourceName,
              body: pushBody,
              ...(content.url ? { url: content.url } : {}),
            },
          }),
        ),
      );
      if (result.staleTokens.length > 0) {
        await db
          .update(device)
          .set({ active: false })
          .where(inArray(device.expoPushToken, result.staleTokens));
      }
      await db
        .update(agentNotification)
        .set({ acceptedCount: result.accepted })
        .where(eq(agentNotification.id, notificationId));
      accepted += result.accepted;
    } catch (error) {
      console.error("[teams] Teammate notification failed for one recipient", error);
    }
  }
  await db
    .update(teamNotification)
    .set({ reached, accepted })
    .where(eq(teamNotification.id, sendId));
  track({
    name: "notification_sent",
    userId: sender.userId,
    outcome: "team",
    value: accepted,
  });
  return {
    ok: true,
    status: 201,
    body: {
      id: sendId,
      team: { id: teamRow.id, name: teamRow.name },
      reached,
      accepted,
      ...(reached === 0 ? { message: "No other member of this team received it." } : {}),
    },
  };
}
