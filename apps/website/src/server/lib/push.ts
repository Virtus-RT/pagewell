import {
  type AlarmClearedPushData,
  type AlarmPushData,
  type AlarmUrgency,
  type AskKind,
  type AskPriority,
  type DevicePlatform,
  type InteractionClosedPushData,
  type InteractionKind,
  type InteractionPushData,
  type LiveActivityProps,
  type LiveActivityPushData,
  type NotificationPriority,
  type NotificationWithdrawalPushData,
  type OncallPagePushData,
  PAGEWELL_ALARM_CATEGORY_ID,
  PAGEWELL_APPROVAL_CATEGORY_ID,
  PAGEWELL_PAGE_CATEGORY_ID,
  PAGEWELL_PAGE_SOUND,
  PAGEWELL_PAGE_SOUND_CATALOG,
  PAGEWELL_REPLY_CATEGORY_ID,
  PAGEWELL_YES_NO_CATEGORY_ID,
  PUSH_SCHEMA_VERSION,
  type PushData,
  type WebhookRequest,
} from "@pagewell/contracts";
import { Expo, type ExpoPushMessage, type ExpoPushTicket } from "expo-server-sdk";
import { env } from "../env";
import { priorityDelivery } from "./notification-options";
import { updateCollapseId } from "./notification-updates";
import { fitPushMessage } from "./push-preview";

export interface ServiceDefaults {
  title: string;
  imageUrl: string | null;
  url: string | null;
}

export interface ResolvedNotification {
  title: string;
  body: string;
  imageUrl?: string;
  url?: string;
  /** Sender-supplied digest; when present it replaces the body in push text. */
  summary?: string;
  /** Sender-chosen loudness; absent delivers exactly as before. */
  priority?: NotificationPriority;
  /** Picture shown inside the notification; the phone downloads it, the server never does. */
  pictureUrl?: string;
}

/** Webhook overrides win; otherwise fall back to the service defaults. */
export function resolveNotification(
  service: ServiceDefaults,
  request: WebhookRequest,
): ResolvedNotification {
  return {
    title: request.title ?? service.title,
    body: request.body,
    imageUrl: request.imageUrl ?? service.imageUrl ?? undefined,
    url: request.url ?? service.url ?? undefined,
    ...(request.summary !== undefined ? { summary: request.summary } : {}),
    ...(request.priority !== undefined ? { priority: request.priority } : {}),
    ...(request.pictureUrl !== undefined ? { pictureUrl: request.pictureUrl } : {}),
  };
}

export interface BuildPushInput {
  to: string[];
  eventId: string;
  serviceId: string;
  /** Overrides the thread grouping; defaults to the service so each service is one conversation. */
  conversationKey?: string;
  /** Optional project association carried as backward-compatible push metadata. */
  projectId?: string;
  /** Web app opened on tap; never dropped when the payload is byte-fit. */
  appId?: string;
  /** Sender key: replaces the earlier notification with this key from `serviceId`. */
  updateKey?: string;
  resolved: ResolvedNotification;
}

const WELCOME_AVATAR_URL = "https://pagewell.xyz/icon-512.png";
const ANDROID_CHANNEL_MESSAGES = "pagewell-messages";
const ANDROID_CHANNEL_PAGES = "pagewell-pages";
const ANDROID_CHANNEL_ALARMS = "pagewell-alarms";
/**
 * Android fixes a channel's sound when the channel is created, so each page
 * sound has its own channel: `pagewell-pages-<sound>` / `pagewell-alarms-<sound>`
 * (sound is the catalog id, e.g. `chime_rise`). The app creates the same set
 * in PagewellChannels.kt; an unknown file falls back to `classic`.
 */
export function androidSoundChannelId(
  base: typeof ANDROID_CHANNEL_PAGES | typeof ANDROID_CHANNEL_ALARMS,
  soundFile: string | undefined,
): string {
  const file = soundFile || PAGEWELL_PAGE_SOUND;
  const sound = PAGEWELL_PAGE_SOUND_CATALOG.find((entry) => entry.file === file)?.id ?? "classic";
  return `${base}-${sound}`;
}
/** Cap delivery lifetime at 1 hour so stale alerts don't fire hours later. */
const PUSH_TTL_SECONDS = 3_600;
const WELCOME_MESSAGES = [
  {
    body: "welcome to pagewell!",
    url: "https://pagewell.xyz",
  },
  {
    body: "easily send notifications via a webhook",
    url: "https://pagewell.xyz",
  },
  {
    body: "get started here (click me)",
    url: "https://pagewell.xyz",
  },
] as const;

export function buildWelcomePushMessages(to: string): ExpoPushMessage[] {
  return WELCOME_MESSAGES.map((message, index) => {
    const data: PushData = {
      v: PUSH_SCHEMA_VERSION,
      eventId: `pagewell-welcome-${index + 1}`,
      serviceId: "pagewell-welcome",
      sourceId: "pagewell",
      sourceName: "Pagewell",
      avatarUrl: WELCOME_AVATAR_URL,
      url: message.url,
      conversationId: "pagewell-welcome",
    };
    return {
      to,
      title: "Pagewell",
      body: message.body,
      priority: "high",
      channelId: ANDROID_CHANNEL_MESSAGES,
      ttl: PUSH_TTL_SECONDS,
      mutableContent: true,
      richContent: { image: WELCOME_AVATAR_URL },
      data,
    };
  });
}

export function buildPushMessages(input: BuildPushInput): ExpoPushMessage[] {
  const { to, eventId, serviceId, conversationKey, projectId, appId, updateKey, resolved } = input;
  const updateId = updateKey ? updateCollapseId(serviceId, updateKey) : undefined;
  const data: PushData = {
    v: PUSH_SCHEMA_VERSION,
    eventId,
    serviceId,
    sourceId: serviceId,
    sourceName: resolved.title,
    ...(resolved.imageUrl ? { avatarUrl: resolved.imageUrl } : {}),
    ...(resolved.url ? { url: resolved.url } : {}),
    conversationId: `pagewell-${conversationKey ?? serviceId}`,
    ...(projectId ? { projectId } : {}),
    ...(appId ? { appId } : {}),
    ...(updateId ? { updateId } : {}),
    ...(resolved.pictureUrl ? { pictureUrl: resolved.pictureUrl } : {}),
  };

  // The full body never enters the push payload: the summary wins when the
  // sender provided one, and the whole message is byte-fit below the APNs
  // size cap (body first, then optional display metadata).
  return to.map((token) =>
    fitPushMessage({
      to: token,
      title: resolved.title,
      body: resolved.summary ?? resolved.body,
      priority: "high",
      channelId: ANDROID_CHANNEL_MESSAGES,
      ttl: PUSH_TTL_SECONDS,
      mutableContent: true,
      ...(resolved.imageUrl ? { richContent: { image: resolved.imageUrl } } : {}),
      ...priorityDelivery(resolved.priority),
      ...(updateId ? { collapseId: updateId } : {}),
      data,
    }),
  );
}

export function buildNotificationWithdrawalPushMessages(
  to: string[],
  eventId: string,
): ExpoPushMessage[] {
  const data: NotificationWithdrawalPushData = {
    v: PUSH_SCHEMA_VERSION,
    command: "notification.withdraw",
    eventId,
  };
  return to.map((token) => ({
    to: token,
    data,
    ttl: PUSH_TTL_SECONDS,
    _contentAvailable: true,
  }));
}

export interface BuildInteractionPushInput {
  to: string[];
  interactionId: string;
  kind: InteractionKind;
  title: string;
  prompt: string;
  actionDigest: string;
  responseToken?: string;
  eventId?: string;
  imageUrl?: string;
  url?: string;
}

export function buildInteractionPushMessages(input: BuildInteractionPushInput): ExpoPushMessage[] {
  const categoryId =
    input.kind === "approval"
      ? PAGEWELL_APPROVAL_CATEGORY_ID
      : input.kind === "yes_no"
        ? PAGEWELL_YES_NO_CATEGORY_ID
        : PAGEWELL_REPLY_CATEGORY_ID;
  const data: InteractionPushData = {
    v: PUSH_SCHEMA_VERSION,
    interactionId: input.interactionId,
    ...(input.eventId ? { eventId: input.eventId } : {}),
    interactionKind: input.kind,
    sourceName: input.title,
    conversationId: `pagewell-interaction-${input.interactionId}`,
    categoryId,
    actionDigest: input.actionDigest,
    ...(input.responseToken ? { responseToken: input.responseToken } : {}),
    ...(input.imageUrl ? { avatarUrl: input.imageUrl } : {}),
    ...(input.url ? { url: input.url } : {}),
  };
  return input.to.map((to) =>
    fitPushMessage({
      to,
      title: input.title,
      body: input.prompt,
      categoryId,
      priority: "high",
      channelId: ANDROID_CHANNEL_MESSAGES,
      ttl: PUSH_TTL_SECONDS,
      mutableContent: true,
      ...(input.imageUrl ? { richContent: { image: input.imageUrl } } : {}),
      data,
    }),
  );
}

export interface BuildAskPushInput {
  to: string[];
  interactionId: string;
  kind: AskKind;
  title: string;
  prompt: string;
  imageUrl?: string | null;
  actionDigest: string;
  priority: AskPriority;
  /** Custom yes/no or approval labels; with either, the lock screen offers Reply instead. */
  primaryLabel: string | null;
  secondaryLabel: string | null;
  sessionId: string | null;
  repo: string | null;
  branch: string | null;
  /** The ask has a body, attachments or links: things the lock screen can't show. */
  hasDetails: boolean;
}

/**
 * Lock-screen category for an ask, or none. An ask with a body, attachments
 * or links gets no actions, so nobody answers it from the lock screen without
 * seeing what the agent attached; a tap opens it (orchestrator decision on
 * spec review S3-14). Static Yes/No or Approve/Deny actions would contradict
 * custom labels, so labelled asks (and choices) get Reply.
 */
export function askCategoryId(input: {
  kind: AskKind;
  primaryLabel: string | null;
  secondaryLabel: string | null;
  hasDetails: boolean;
}):
  | typeof PAGEWELL_APPROVAL_CATEGORY_ID
  | typeof PAGEWELL_YES_NO_CATEGORY_ID
  | typeof PAGEWELL_REPLY_CATEGORY_ID
  | null {
  if (input.hasDetails) return null;
  const labelled = input.primaryLabel !== null || input.secondaryLabel !== null;
  if (input.kind === "approval" && !labelled) return PAGEWELL_APPROVAL_CATEGORY_ID;
  if (input.kind === "yes_no" && !labelled) return PAGEWELL_YES_NO_CATEGORY_ID;
  return PAGEWELL_REPLY_CATEGORY_ID;
}

/**
 * An ask: the agent's title and prompt only (never the body, attachments or an
 * answer). `now` breaks through Focus with a sound, `later` arrives quietly.
 */
export function buildAskPushMessages(input: BuildAskPushInput): ExpoPushMessage[] {
  const categoryId = askCategoryId(input);
  // Agent text beside the title on the lock screen: only repo and branch, both
  // one line and sanitized (askLine). Don't add directory, sessionTitle or other
  // context here without the same care (security review L7).
  const subtitle = input.repo
    ? input.branch
      ? `${input.repo} · ${input.branch}`
      : input.repo
    : null;
  const data: InteractionPushData = {
    v: PUSH_SCHEMA_VERSION,
    interactionId: input.interactionId,
    interactionKind: input.kind,
    sourceName: input.title,
    conversationId: input.sessionId
      ? `pagewell-ask-session-${input.sessionId}`
      : `pagewell-interaction-${input.interactionId}`,
    ...(categoryId ? { categoryId } : {}),
    actionDigest: input.actionDigest,
    ...(input.imageUrl ? { avatarUrl: input.imageUrl } : {}),
    format: "ask",
    priority: input.priority,
  };
  return input.to.map((to) =>
    fitPushMessage({
      to,
      title: input.title,
      ...(subtitle ? { subtitle } : {}),
      body: input.prompt,
      ...(categoryId ? { categoryId } : {}),
      priority: "high",
      channelId: ANDROID_CHANNEL_MESSAGES,
      ttl: PUSH_TTL_SECONDS,
      mutableContent: true,
      ...(input.imageUrl ? { richContent: { image: input.imageUrl } } : {}),
      ...(input.priority === "now"
        ? { interruptionLevel: "time-sensitive" as const, sound: "default" as const }
        : {}),
      ...(input.priority === "later" ? { interruptionLevel: "passive" as const } : {}),
      data,
    }),
  );
}

/** Silent command that clears a closed ask's notifications from every device. */
export function buildInteractionClosedPushMessages(
  to: string[],
  interactionId: string,
): ExpoPushMessage[] {
  const data: InteractionClosedPushData = {
    v: PUSH_SCHEMA_VERSION,
    command: "interaction.closed",
    interactionId,
  };
  return to.map((token) => ({
    to: token,
    data,
    ttl: PUSH_TTL_SECONDS,
    _contentAvailable: true,
  }));
}

export interface PageTarget {
  token: string;
  /** Target device platform; defaults to `"ios"` for backwards compatibility. */
  platform?: DevicePlatform;
  /** The device reported that its user allowed Critical Alerts. */
  critical: boolean;
  /** Bundled `.caf` filename for high-urgency alerts (defaults to `PAGEWELL_PAGE_SOUND`). */
  sound?: string;
  /** Volume (`0.2`–`1`) for iOS Critical Alerts (defaults to `1`). */
  criticalVolume?: number;
}

export interface BuildPagePushInput {
  to: PageTarget[];
  pageId: string;
  teamId: string;
  groupName: string;
  title: string;
  body: string;
  responseToken?: string;
  url?: string;
  appId?: string;
  /** Repeat alert number; 0 for the first alert. */
  ring?: number;
  /** `low` sends one ordinary alert: default sound, no critical or time-sensitive level. */
  urgency?: "high" | "low";
}

/**
 * APNs collapse ID shared by every alert for one page, so a repeat replaces
 * the alert on screen instead of stacking. A replaced alert still plays its
 * sound. Kept well under the 64-byte APNs limit.
 */
export function pageCollapseId(pageId: string): string {
  return `pagewell-page-${pageId}`.slice(0, 64);
}

/**
 * An on-call page, with Acknowledge / Escalate actions and the bundled alarm
 * sound. Devices whose user allowed Critical Alerts get a critical alert at
 * full volume, which plays through the silent switch and Focus; everyone else
 * gets a time-sensitive alert, which breaks through Focus but not silent mode.
 */
export function buildPagePushMessages(input: BuildPagePushInput): ExpoPushMessage[] {
  const data: OncallPagePushData = {
    v: PUSH_SCHEMA_VERSION,
    pageId: input.pageId,
    teamId: input.teamId,
    groupName: input.groupName,
    categoryId: PAGEWELL_PAGE_CATEGORY_ID,
    ...(input.responseToken ? { responseToken: input.responseToken } : {}),
    ...(input.url ? { url: input.url } : {}),
    ...(input.appId ? { appId: input.appId } : {}),
    ...(input.ring ? { ring: input.ring } : {}),
  };
  return input.to.map((target) => {
    const channelId = input.urgency === "low" ? ANDROID_CHANNEL_MESSAGES : ANDROID_CHANNEL_PAGES;
    if (target.platform === "android") {
      return fitPushMessage({
        to: target.token,
        title: input.title,
        body: input.body,
        categoryId: PAGEWELL_PAGE_CATEGORY_ID,
        priority: "high",
        channelId:
          input.urgency === "low"
            ? ANDROID_CHANNEL_MESSAGES
            : androidSoundChannelId(ANDROID_CHANNEL_PAGES, target.sound),
        ttl: PUSH_TTL_SECONDS,
        data,
      });
    }
    const soundName = target.sound || PAGEWELL_PAGE_SOUND;
    const volume = Math.min(1, Math.max(0.2, target.criticalVolume ?? 1));
    return fitPushMessage({
      to: target.token,
      title: input.title,
      body: input.body,
      categoryId: PAGEWELL_PAGE_CATEGORY_ID,
      priority: "high",
      channelId,
      ttl: PUSH_TTL_SECONDS,
      ...(input.urgency === "low"
        ? { sound: "default", interruptionLevel: "active" as const }
        : target.critical
          ? {
              sound: { critical: true, name: soundName, volume },
              interruptionLevel: "critical" as const,
            }
          : { sound: soundName, interruptionLevel: "time-sensitive" as const }),
      collapseId: pageCollapseId(input.pageId),
      mutableContent: true,
      data,
    });
  });
}

/**
 * Clears a page from devices once someone claims it. With `notice`, the push
 * also replaces the ringing alert (same collapse ID) with a quiet, passive
 * "Claimed by <name>" notification instead of just withdrawing it.
 */
export function buildPageClaimedPushMessages(
  to: string[],
  pageId: string,
  claimedBy: string,
  notice?: { title: string; body: string },
): ExpoPushMessage[] {
  const data: PushData = { v: PUSH_SCHEMA_VERSION, command: "page.claimed", pageId, claimedBy };
  return to.map((token) => ({
    to: token,
    data,
    priority: "high",
    ttl: PUSH_TTL_SECONDS,
    _contentAvailable: true,
    ...(notice
      ? {
          title: notice.title,
          body: notice.body,
          channelId: ANDROID_CHANNEL_MESSAGES,
          sound: null,
          interruptionLevel: "passive" as const,
          collapseId: pageCollapseId(pageId),
        }
      : {}),
  }));
}

export interface BuildAlarmPushInput {
  to: PageTarget[];
  alarmId: string;
  title: string;
  body: string;
  urgency: AlarmUrgency;
  responseToken?: string;
  url?: string;
  /** 1-based ring counter for this delivery. */
  ring?: number;
  source?: string;
}

/**
 * APNs collapse ID shared by every ring of one alarm, so repeat rings replace
 * the alert on screen instead of stacking. Kept under the 64-byte APNs cap.
 */
export function alarmCollapseId(alarmId: string): string {
  return `pagewell-alarm-${alarmId}`.slice(0, 64);
}

/**
 * Scheduled personal alarm with Dismiss / Snooze lock-screen actions.
 * `critical` rings through Silent & Focus on devices with Critical Alerts
 * authorized, falling back to `time-sensitive` with the bundled tone elsewhere.
 */
export function buildAlarmPushMessages(input: BuildAlarmPushInput): ExpoPushMessage[] {
  const data: AlarmPushData = {
    v: PUSH_SCHEMA_VERSION,
    alarmId: input.alarmId,
    categoryId: PAGEWELL_ALARM_CATEGORY_ID,
    ...(input.responseToken ? { responseToken: input.responseToken } : {}),
    ...(input.url ? { url: input.url } : {}),
    ...(input.ring !== undefined ? { ring: input.ring } : {}),
    ...(input.source ? { source: input.source } : {}),
    title: input.title,
    urgency: input.urgency,
  };
  return input.to.map((target) => {
    const channelId =
      input.urgency === "active" ? ANDROID_CHANNEL_MESSAGES : ANDROID_CHANNEL_ALARMS;
    if (target.platform === "android") {
      return fitPushMessage({
        to: target.token,
        title: input.title,
        body: input.body,
        categoryId: PAGEWELL_ALARM_CATEGORY_ID,
        priority: "high",
        channelId:
          input.urgency === "active"
            ? ANDROID_CHANNEL_MESSAGES
            : androidSoundChannelId(ANDROID_CHANNEL_ALARMS, target.sound),
        ttl: PUSH_TTL_SECONDS,
        data,
      });
    }
    const soundName = target.sound || PAGEWELL_PAGE_SOUND;
    const volume = Math.min(1, Math.max(0.2, target.criticalVolume ?? 1));
    const delivery =
      input.urgency === "active"
        ? { sound: "default", interruptionLevel: "active" as const }
        : input.urgency === "time_sensitive"
          ? { sound: soundName, interruptionLevel: "time-sensitive" as const }
          : target.critical
            ? {
                sound: { critical: true, name: soundName, volume },
                interruptionLevel: "critical" as const,
              }
            : { sound: soundName, interruptionLevel: "time-sensitive" as const };
    return fitPushMessage({
      to: target.token,
      title: input.title,
      body: input.body,
      categoryId: PAGEWELL_ALARM_CATEGORY_ID,
      priority: "high",
      channelId,
      ttl: PUSH_TTL_SECONDS,
      ...delivery,
      collapseId: alarmCollapseId(input.alarmId),
      mutableContent: true,
      data,
    });
  });
}

/** Silent command that clears a ringing or fired alarm's notifications on every device. */
export function buildAlarmClearedPushMessages(to: string[], alarmId: string): ExpoPushMessage[] {
  const data: AlarmClearedPushData = {
    v: PUSH_SCHEMA_VERSION,
    command: "alarm.cleared",
    alarmId,
  };
  return to.map((token) => ({
    to: token,
    data,
    priority: "high",
    ttl: PUSH_TTL_SECONDS,
    _contentAvailable: true,
  }));
}

export interface BuildLiveActivityPushInput {
  to: string;
  event: "start" | "update" | "end";
  props: LiveActivityProps;
  sequence: number;
  expiresAt: Date;
  /** On `end`: when the final state leaves the tray. */
  dismissAt?: Date | null;
  now?: Date;
}

/**
 * A Live Activity lifecycle event for an Android device: a high-priority data
 * message (no title or body, so nothing is posted until the app renders it as
 * a Live Update). It expires with the activity, capped at the usual push TTL.
 */
export function buildLiveActivityPushMessage(input: BuildLiveActivityPushInput): ExpoPushMessage {
  const now = input.now ?? new Date();
  const data: LiveActivityPushData = {
    v: PUSH_SCHEMA_VERSION,
    command: `activity.${input.event}`,
    activityId: input.props.activityId,
    sequence: input.sequence,
    props: input.props,
    expiresAt: input.expiresAt.toISOString(),
    ...(input.event === "end" && input.dismissAt
      ? { dismissAt: input.dismissAt.toISOString() }
      : {}),
  };
  const remaining = Math.ceil((input.expiresAt.getTime() - now.getTime()) / 1000);
  return {
    to: input.to,
    data,
    priority: "high",
    ttl: Math.min(PUSH_TTL_SECONDS, Math.max(60, remaining)),
  };
}

let expoClient: Expo | undefined;
function getExpo(): Expo {
  if (!expoClient) {
    expoClient = new Expo(env.EXPO_ACCESS_TOKEN ? { accessToken: env.EXPO_ACCESS_TOKEN } : {});
  }
  return expoClient;
}

export interface SendResult {
  /** Requests accepted by Expo. This is not a device-delivery receipt. */
  accepted: number;
  errors: string[];
  /** Expo push tokens that Expo reported as no longer registered. */
  staleTokens: string[];
}

export async function sendPushMessages(messages: ExpoPushMessage[]): Promise<SendResult> {
  const expo = getExpo();
  const result: SendResult = { accepted: 0, errors: [], staleTokens: [] };

  for (const chunk of expo.chunkPushNotifications(messages)) {
    let tickets: ExpoPushTicket[];
    try {
      tickets = await expo.sendPushNotificationsAsync(chunk);
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Expo push request failed");
      continue;
    }
    tickets.forEach((ticket, index) => {
      if (ticket.status === "ok") {
        result.accepted += 1;
        return;
      }
      result.errors.push(ticket.message ?? "Unknown push error");
      const to = chunk[index]?.to;
      if (ticket.details?.error === "DeviceNotRegistered" && typeof to === "string") {
        result.staleTokens.push(to);
      }
    });
  }

  return result;
}
