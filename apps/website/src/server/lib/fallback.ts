import {
  FALLBACK_CHANNELS,
  FALLBACK_DEFAULT_DELAYS,
  type FallbackChannel,
  type FallbackOutcome,
  type OncallFallbackDto,
  type OncallFallbackRuleDto,
  type OncallFallbackUpdateInput,
} from "@pagewell/contracts";
import { and, asc, eq, gt, inArray, lt, lte, sql } from "drizzle-orm";
import { db } from "../db";
import {
  contactCodeSend,
  oncallFallbackRule,
  oncallGroup,
  oncallPage,
  oncallPageFallback,
  oncallPageRecipient,
  user,
} from "../db/schema";
import { env } from "../env";
import {
  channelAvailability,
  type FallbackChannels,
  type FallbackMessage,
  fallbackChannels,
} from "./fallback-channels";
import { phoneStatus, verifiedPhone } from "./fallback-contacts";
import { newId } from "./id";
import { reportServerError } from "./ops";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const WORKER_INTERVAL_MS = 5_000;
const BATCH_LIMIT = 50;
/** A `sending` row older than this belongs to a process that died mid-send. */
const STALE_SENDING_MS = 10 * MINUTE_MS;
/** A page this old has long since stopped being a fallback candidate. */
const CANDIDATE_WINDOW_MS = DAY_MS;
const PAID_CHANNELS = ["sms", "voice"] as const satisfies readonly FallbackChannel[];

type FallbackRow = typeof oncallPageFallback.$inferSelect;

// ---------------------------------------------------------------------------
// Rule
// ---------------------------------------------------------------------------

type RuleRow = typeof oncallFallbackRule.$inferSelect;

function ruleOf(row: RuleRow | undefined): OncallFallbackRuleDto {
  if (!row) return { ...FALLBACK_DEFAULT_DELAYS };
  return { email: row.emailAfterMinutes, sms: row.smsAfterMinutes, voice: row.voiceAfterMinutes };
}

async function ruleRows(userIds: string[]): Promise<Map<string, RuleRow>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(oncallFallbackRule)
    .where(inArray(oncallFallbackRule.userId, userIds));
  return new Map(rows.map((row) => [row.userId, row]));
}

export async function fallbackRule(
  userId: string,
): Promise<{ rule: OncallFallbackRuleDto; isDefault: boolean }> {
  const row = (await ruleRows([userId])).get(userId);
  return { rule: ruleOf(row), isDefault: !row };
}

export async function updateFallbackRule(
  userId: string,
  input: OncallFallbackUpdateInput,
  now = new Date(),
): Promise<void> {
  const current = (await fallbackRule(userId)).rule;
  const next = { ...current, ...input };
  const values = {
    emailAfterMinutes: next.email,
    smsAfterMinutes: next.sms,
    voiceAfterMinutes: next.voice,
    updatedAt: now,
  };
  await db
    .insert(oncallFallbackRule)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: oncallFallbackRule.userId, set: values });
}

/** Channels that will fire for a person: on in their rule, sendable here, and with a contact. */
export function activeChannels(input: {
  rule: OncallFallbackRuleDto;
  channels: FallbackChannels;
  phoneVerified: boolean;
}): FallbackChannel[] {
  return FALLBACK_CHANNELS.filter((channel) => {
    if (input.rule[channel] === null || !input.channels[channel]) return false;
    return channel === "email" || input.phoneVerified;
  });
}

export async function fallbackView(
  person: { id: string; email: string },
  channels: FallbackChannels = fallbackChannels(),
  now = new Date(),
): Promise<OncallFallbackDto> {
  const [{ rule, isDefault }, phone] = await Promise.all([
    fallbackRule(person.id),
    phoneStatus(person.id, now),
  ]);
  return {
    rule,
    ruleIsDefault: isDefault,
    serverChannels: channelAvailability(channels),
    email: { address: person.email },
    phone: {
      status: phone.status,
      masked: phone.masked,
      codeExpiresAt: phone.codeExpiresAt?.toISOString() ?? null,
    },
    active: activeChannels({ rule, channels, phoneVerified: phone.status === "verified" }),
  };
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

export interface FallbackRunOptions {
  now?: Date;
  channels?: FallbackChannels;
}

function pageUrl(teamId: string, pageId: string): string {
  return new URL(`/dashboard/teams/${teamId}/pages/${pageId}`, env.APP_URL).toString();
}

/** A page still needs reaching: open, loud, and not someone's own test. */
const pageIsOpenAndLoud = sql`exists (
  select 1 from ${oncallPage}
  where ${oncallPage.id} = ${oncallPageFallback.pageId}
    and ${oncallPage.status} = 'triggered'
    and ${oncallPage.urgency} = 'high'
    and ${oncallPage.test} = 0
)`;

/**
 * Creates the pending message for each channel that has come due for each
 * person a page notified. Done when due, not when the page is raised, so a
 * rule changed in the meantime applies.
 */
async function planDueMessages(now: Date, channels: FallbackChannels): Promise<void> {
  const enabled = FALLBACK_CHANNELS.filter((channel) => channels[channel]);
  if (enabled.length === 0) return;
  const candidates = await db
    .select({
      pageId: oncallPageRecipient.pageId,
      userId: oncallPageRecipient.userId,
      notifiedAt: oncallPageRecipient.notifiedAt,
      teamId: oncallPage.teamId,
    })
    .from(oncallPageRecipient)
    .innerJoin(oncallPage, eq(oncallPage.id, oncallPageRecipient.pageId))
    .where(
      and(
        eq(oncallPage.status, "triggered"),
        eq(oncallPage.urgency, "high"),
        eq(oncallPage.test, false),
        gt(oncallPageRecipient.notifiedAt, new Date(now.getTime() - CANDIDATE_WINDOW_MS)),
        lte(oncallPageRecipient.notifiedAt, now),
      ),
    );
  if (candidates.length === 0) return;
  const rules = await ruleRows([...new Set(candidates.map((row) => row.userId))]);
  for (const candidate of candidates) {
    const rule = ruleOf(rules.get(candidate.userId));
    for (const channel of enabled) {
      const delay = rule[channel];
      if (delay === null) continue;
      const dueAt = new Date(candidate.notifiedAt.getTime() + delay * MINUTE_MS);
      if (dueAt.getTime() > now.getTime()) continue;
      await db
        .insert(oncallPageFallback)
        .values({
          id: newId("pfb"),
          pageId: candidate.pageId,
          userId: candidate.userId,
          teamId: candidate.teamId,
          channel,
          status: "pending",
          dueAt,
          createdAt: now,
        })
        .onConflictDoNothing();
    }
  }
}

/** Pending messages of pages that were acknowledged, resolved or de-escalated are never sent. */
async function cancelFinishedPages(now: Date): Promise<void> {
  await db
    .update(oncallPageFallback)
    .set({ status: "canceled", completedAt: now })
    .where(and(eq(oncallPageFallback.status, "pending"), sql`not ${pageIsOpenAndLoud}`));
}

async function failStaleSends(now: Date): Promise<void> {
  await db
    .update(oncallPageFallback)
    .set({ status: "failed", reason: "interrupted", completedAt: now })
    .where(
      and(
        eq(oncallPageFallback.status, "sending"),
        lt(oncallPageFallback.claimedAt, new Date(now.getTime() - STALE_SENDING_MS)),
      ),
    );
}

async function finish(
  row: FallbackRow,
  now: Date,
  status: FallbackOutcome,
  reason: string | null,
  providerMessageId: string | null = null,
): Promise<void> {
  await db
    .update(oncallPageFallback)
    .set({ status, reason, providerMessageId, completedAt: now })
    .where(and(eq(oncallPageFallback.id, row.id), eq(oncallPageFallback.status, "sending")));
}

/** `sms` and `voice` cost money, so one person and one team can only be sent so many a day. */
async function overCap(row: FallbackRow, now: Date): Promise<string | null> {
  if (!(PAID_CHANNELS as readonly string[]).includes(row.channel)) return null;
  const since = new Date(now.getTime() - DAY_MS);
  const counted = and(
    inArray(oncallPageFallback.channel, [...PAID_CHANNELS]),
    inArray(oncallPageFallback.status, ["sending", "sent"]),
    gt(oncallPageFallback.claimedAt, since),
  );
  const [mine] = await db
    .select({ n: sql<number>`count(*)` })
    .from(oncallPageFallback)
    .where(and(eq(oncallPageFallback.userId, row.userId), counted));
  // The row being sent is already counted, so the cap is crossed above it.
  if ((mine?.n ?? 0) > env.FALLBACK_DAILY_CAP_PER_USER) return "daily_cap_user";
  const [team] = await db
    .select({ n: sql<number>`count(*)` })
    .from(oncallPageFallback)
    .where(and(eq(oncallPageFallback.teamId, row.teamId), counted));
  if ((team?.n ?? 0) > env.FALLBACK_DAILY_CAP_PER_TEAM) return "daily_cap_team";
  return null;
}

async function deliver(row: FallbackRow, now: Date, channels: FallbackChannels): Promise<void> {
  const channel = row.channel as FallbackChannel;
  const provider = channels[channel];
  if (!provider) return finish(row, now, "skipped", "channel_off");
  const { rule } = await fallbackRule(row.userId);
  if (rule[channel] === null) return finish(row, now, "skipped", "turned_off");

  let to: string | null;
  if (channel === "email") {
    const [account] = await db
      .select({ email: user.email })
      .from(user)
      .where(eq(user.id, row.userId))
      .limit(1);
    to = account?.email ?? null;
    if (!to) return finish(row, now, "skipped", "no_email");
  } else {
    to = await verifiedPhone(row.userId);
    if (!to) return finish(row, now, "skipped", "no_verified_phone");
  }

  const capped = await overCap(row, now);
  if (capped) return finish(row, now, "skipped", capped);

  const [page] = await db
    .select({
      title: oncallPage.title,
      body: oncallPage.body,
      teamId: oncallPage.teamId,
      groupName: oncallGroup.name,
    })
    .from(oncallPage)
    .innerJoin(oncallGroup, eq(oncallGroup.id, oncallPage.groupId))
    .where(eq(oncallPage.id, row.pageId))
    .limit(1);
  if (!page) return finish(row, now, "skipped", "page_gone");
  const message: FallbackMessage = {
    groupName: page.groupName,
    title: page.title,
    body: page.body,
    url: pageUrl(page.teamId, row.pageId),
  };
  try {
    const sent = await provider.send(to, message);
    await finish(row, new Date(), "sent", null, sent.messageId);
  } catch (error) {
    console.error(`[fallback] ${channel} send failed for page ${row.pageId}`, error);
    await finish(row, new Date(), "failed", "provider_error");
  }
}

/**
 * One pass: plans what came due, then claims each pending message with a
 * conditional update that also checks the page is still open, so a message is
 * sent at most once and never after an acknowledgement. State is in the
 * database, so a restart resumes where it stopped. Returns messages claimed.
 */
export async function processFallbackWork(
  options: FallbackRunOptions & { pageId?: string; userId?: string } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const channels = options.channels ?? fallbackChannels();
  if (FALLBACK_CHANNELS.every((channel) => !channels[channel])) return 0;

  await failStaleSends(now);
  await cancelFinishedPages(now);
  await planDueMessages(now, channels);

  const due = await db
    .select()
    .from(oncallPageFallback)
    .where(
      and(
        eq(oncallPageFallback.status, "pending"),
        lte(oncallPageFallback.dueAt, now),
        ...(options.pageId ? [eq(oncallPageFallback.pageId, options.pageId)] : []),
        ...(options.userId ? [eq(oncallPageFallback.userId, options.userId)] : []),
      ),
    )
    .orderBy(asc(oncallPageFallback.dueAt))
    .limit(BATCH_LIMIT);

  let claimedCount = 0;
  for (const row of due) {
    const [claimed] = await db
      .update(oncallPageFallback)
      .set({ status: "sending", claimedAt: now })
      .where(
        and(
          eq(oncallPageFallback.id, row.id),
          eq(oncallPageFallback.status, "pending"),
          pageIsOpenAndLoud,
        ),
      )
      .returning();
    if (!claimed) continue;
    claimedCount += 1;
    try {
      await deliver(claimed, now, channels);
    } catch (error) {
      console.error(`[fallback] delivery failed for ${claimed.id}`, error);
      reportServerError("Page fallback delivery", error);
      await finish(claimed, new Date(), "failed", "internal_error");
    }
  }
  return claimedCount;
}

/**
 * Starts fallback now for one person on one open page, for when no device of
 * theirs could be reached so waiting for the first delay would only lose time.
 * Their enabled channels fire in the order and spacing of their rule, with the
 * earliest one due at once. Safe to call again: each channel is sent once.
 */
export async function startFallbackNow(
  pageId: string,
  userId: string,
  options: FallbackRunOptions = {},
): Promise<{ scheduled: FallbackChannel[] }> {
  const now = options.now ?? new Date();
  const channels = options.channels ?? fallbackChannels();
  const [page] = await db
    .select({
      status: oncallPage.status,
      urgency: oncallPage.urgency,
      test: oncallPage.test,
      teamId: oncallPage.teamId,
    })
    .from(oncallPage)
    .where(eq(oncallPage.id, pageId))
    .limit(1);
  if (page?.status !== "triggered" || page.urgency !== "high" || page.test) {
    return { scheduled: [] };
  }
  const { rule } = await fallbackRule(userId);
  const enabled = FALLBACK_CHANNELS.filter(
    (channel) => channels[channel] && rule[channel] !== null,
  );
  if (enabled.length === 0) return { scheduled: [] };
  const earliest = Math.min(...enabled.map((channel) => rule[channel] as number));
  for (const channel of enabled) {
    const spacing = ((rule[channel] as number) - earliest) * MINUTE_MS;
    await db
      .insert(oncallPageFallback)
      .values({
        id: newId("pfb"),
        pageId,
        userId,
        teamId: page.teamId,
        channel,
        status: "pending",
        dueAt: new Date(now.getTime() + spacing),
        createdAt: now,
      })
      .onConflictDoNothing();
  }
  await processFallbackWork({ now, channels, pageId, userId });
  return { scheduled: enabled };
}

// ---------------------------------------------------------------------------
// Page timeline
// ---------------------------------------------------------------------------

export interface FallbackAttempt {
  pageId: string;
  userId: string;
  at: Date;
  channel: FallbackChannel;
  outcome: FallbackOutcome;
  reason: string | null;
}

/** Every finished attempt on these pages, for their timelines. */
export async function fallbackAttemptsFor(pageIds: string[]): Promise<FallbackAttempt[]> {
  if (pageIds.length === 0) return [];
  const rows = await db
    .select()
    .from(oncallPageFallback)
    .where(
      and(
        inArray(oncallPageFallback.pageId, pageIds),
        inArray(oncallPageFallback.status, ["sent", "failed", "skipped"]),
      ),
    )
    .orderBy(asc(oncallPageFallback.completedAt));
  return rows.map((row) => ({
    pageId: row.pageId,
    userId: row.userId,
    at: row.completedAt ?? row.createdAt,
    channel: row.channel as FallbackChannel,
    outcome: row.status as FallbackOutcome,
    reason: row.reason,
  }));
}

// ---------------------------------------------------------------------------
// Worker loop
// ---------------------------------------------------------------------------

let inFlight: Promise<void> | null = null;
let lastCodeSweep = 0;

function runWorkerTick(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = processFallbackWork()
    .then(() => sweepCodeSends(new Date()))
    .catch((error: unknown) => {
      console.error("[fallback] Worker tick failed", error);
      reportServerError("Page fallback worker", error);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Polls every 5 s like the alarm worker. Does nothing while no channel is configured. */
export function startFallbackWorker(): () => void {
  void runWorkerTick();
  const timer = setInterval(() => void runWorkerTick(), WORKER_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** Verification-code sends older than the 24 h limit window have no use. */
async function sweepCodeSends(now: Date): Promise<void> {
  if (now.getTime() - lastCodeSweep < 60 * MINUTE_MS) return;
  lastCodeSweep = now.getTime();
  await db
    .delete(contactCodeSend)
    .where(lt(contactCodeSend.sentAt, new Date(now.getTime() - 2 * DAY_MS)));
}
