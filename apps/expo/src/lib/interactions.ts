import {
  type InteractionCredentialResponseInput,
  type InteractionResponseInput,
  PAGEWELL_ACKNOWLEDGE_ACTION_ID,
  PAGEWELL_ALARM_CATEGORY_ID,
  PAGEWELL_ALARM_DISMISS_ACTION_ID,
  PAGEWELL_ALARM_SNOOZE_5_ACTION_ID,
  PAGEWELL_ALARM_SNOOZE_15_ACTION_ID,
  PAGEWELL_APPROVAL_CATEGORY_ID,
  PAGEWELL_APPROVE_ACTION_ID,
  PAGEWELL_DENY_ACTION_ID,
  PAGEWELL_ESCALATE_ACTION_ID,
  PAGEWELL_NO_ACTION_ID,
  PAGEWELL_PAGE_CATEGORY_ID,
  PAGEWELL_REPLY_ACTION_ID,
  PAGEWELL_REPLY_CATEGORY_ID,
  PAGEWELL_YES_ACTION_ID,
  PAGEWELL_YES_NO_CATEGORY_ID,
  tapDestinationUrlSchema,
} from "@pagewell/contracts";
import { Directory, Paths } from "expo-file-system";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import {
  type AlarmResponseAction,
  dismissAlarm,
  dismissAlarmNotifications,
  isSettledAlarmError,
  respondToAlarmByToken,
  snoozeAlarm,
} from "./alarms";
import { trackAppEvent } from "./analytics";
import { ApiError, api } from "./api";
import { ASK_CACHE_FOLDER } from "./asks";
import { getCookie } from "./auth";
import { compositeIdForPushEvent, openTopLevelDestination } from "./inbox-body";
import { claimedPageId, joinCodeFromUrl, pagePushData } from "./teams";

export const DEVICE_ID_KEY = "pagewell.device.serverId";
const RETRY_QUEUE_KEY = "pagewell.interaction.responseQueue.v1";
const MAX_QUEUED_RESPONSES = 20;
/** Per-request timeout while draining background queues so one stalled socket cannot block the rest. */
const QUEUE_REQUEST_TIMEOUT_MS = 15_000;

async function withFlushTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QUEUE_REQUEST_TIMEOUT_MS);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * An answer as the app sends it, without the device and the digest: the
 * classic answers, and for asks a note with them, a choice, Ask for More
 * Context and Dismiss (SPEC 2.6, 6.6).
 */
export type InteractionAnswer =
  | { action: "approve" | "deny" | "yes" | "no"; note?: string }
  | { action: "reply"; response: string }
  | { action: "choose"; options: string[]; note?: string }
  | { action: "more_context"; note?: string }
  | { action: "dismiss" };

/**
 * What the retry queue stores per answer (`{ interactionId, input,
 * responseToken? }`, key unchanged): the answer and the digest of what the
 * person saw. The reader only checks `actionDigest`, so older entries and
 * new actions read the same way.
 */
export type InteractionActionInput = InteractionAnswer & { actionDigest: string };

interface QueuedResponse {
  interactionId: string;
  input: InteractionActionInput;
  responseToken?: string;
}

let queueMutation = Promise.resolve();
let flushing: Promise<void> | null = null;
let flushRequested = false;
/**
 * Answers given in the app whose own first attempt is still out: already
 * in the queue (so they survive the app being closed or killed), but no
 * flush sends them until that attempt settles or is given up on.
 */
const answering = new Set<string>();
/**
 * Responses taken out of the queue since the current flush pass read it:
 * the pass skips them, so it never sends one that already settled.
 */
let removedSinceRead = new Set<string>();

function withQueueLock<T>(operation: () => Promise<T>): Promise<T> {
  const result = queueMutation.then(operation, operation);
  queueMutation = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function readQueue(): Promise<QueuedResponse[]> {
  try {
    const value = await SecureStore.getItemAsync(RETRY_QUEUE_KEY);
    if (!value) return [];
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is QueuedResponse =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as QueuedResponse).interactionId === "string" &&
        typeof (item as QueuedResponse).input === "object" &&
        (item as QueuedResponse).input !== null &&
        typeof (item as QueuedResponse).input.actionDigest === "string",
    );
  } catch {
    return [];
  }
}

async function writeQueue(queue: QueuedResponse[]): Promise<void> {
  if (queue.length === 0) {
    await SecureStore.deleteItemAsync(RETRY_QUEUE_KEY);
    return;
  }
  await SecureStore.setItemAsync(
    RETRY_QUEUE_KEY,
    JSON.stringify(queue.slice(-MAX_QUEUED_RESPONSES)),
    { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY },
  );
}

async function enqueue(response: QueuedResponse): Promise<void> {
  flushRequested = true;
  await withQueueLock(async () => {
    const queue = await readQueue();
    if (queue.some((item) => item.interactionId === response.interactionId)) return;
    queue.push(response);
    await writeQueue(queue);
  });
}

function isTerminalApiError(error: unknown): boolean {
  return error instanceof ApiError && [400, 404, 409].includes(error.status);
}

/**
 * A background answer has no screen to show a failure on, so the person is
 * told with a notification (the answer itself stays queued where it can be).
 */
async function noticeAnswerNotSent(): Promise<void> {
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: "Your answer was not sent",
        body: "Open Pagewell to send it.",
        data: { pagewellNotice: "answer-not-sent" },
      },
      trigger: null,
    });
  } catch {
    // Without notification permission there is nothing left to tell them with.
  }
}

async function submitOrQueue(response: QueuedResponse): Promise<void> {
  await enqueue(response);
  await flushInteractionResponses();
}

/** An answer from a notification action: queued first, and the person is told if it stays queued. */
async function submitFromNotification(response: QueuedResponse, quiet: boolean): Promise<void> {
  await submitOrQueue(response);
  const queue = await withQueueLock(readQueue);
  if (!quiet && queue.some((item) => item.interactionId === response.interactionId)) {
    await noticeAnswerNotSent();
  }
}

export async function submitInteractionResponse(
  interactionId: string,
  input: InteractionActionInput,
): Promise<void> {
  await submitOrQueue({ interactionId, input });
}

/**
 * An answer given in the app, saved in the queue before it is sent (as
 * before the redesign), so it survives the app being closed or killed while
 * the request is out (R4-02). It replaces any answer queued earlier for the
 * same request: the newest one is what the person sees. Flushes leave it
 * alone until `leaveAnswerToQueue` or `removeQueuedAnswer`.
 */
export async function saveAnswerBeforeSending(
  interactionId: string,
  input: InteractionActionInput,
): Promise<void> {
  answering.add(interactionId);
  try {
    await withQueueLock(async () => {
      const queue = await readQueue();
      const rest = queue.filter((item) => item.interactionId !== interactionId);
      await writeQueue([...rest, { interactionId, input }]);
    });
  } catch (error) {
    answering.delete(interactionId);
    throw error;
  }
}

/**
 * The app's own attempt got no response (no connection, or none in time):
 * the saved answer is the queue's to send now (on launch, on return to the
 * app, every 30 s), starting at once.
 */
export function leaveAnswerToQueue(interactionId: string): void {
  answering.delete(interactionId);
  flushRequested = true;
  void flushInteractionResponses();
}

/**
 * The server settled the answer (took it, or refused it and the person was
 * told): it leaves the queue, and a flush pass that read it before is told
 * to skip it. The queue's stored shape is unchanged.
 */
export async function removeQueuedAnswer(interactionId: string): Promise<void> {
  try {
    await withQueueLock(async () => {
      const queue = await readQueue();
      const rest = queue.filter((item) => item.interactionId !== interactionId);
      if (rest.length !== queue.length) await writeQueue(rest);
      removedSinceRead.add(interactionId);
    });
  } finally {
    answering.delete(interactionId);
  }
}

/**
 * Calls `visit` with the answers waiting in the queue (not the ones the app
 * is still sending itself), inside the queue's lock: anything `visit`
 * marks happens before the queue can deliver one and report it.
 */
export async function visitQueuedAnswers(
  visit: (answers: readonly { interactionId: string; input: InteractionActionInput }[]) => void,
): Promise<void> {
  await withQueueLock(async () => {
    const queue = await readQueue();
    visit(queue.filter((item) => !answering.has(item.interactionId)));
  });
}

/**
 * In memory only: the queue's verdict on each response it finishes, the
 * server took it (`delivered`) or refused it for good (400/404/409), so the
 * Inbox can show what happened to an answer it queued.
 */
type QueuedResponseListener = (interactionId: string, delivered: boolean) => void;
const queuedResponseListeners = new Set<QueuedResponseListener>();

export function onQueuedResponseDone(listener: QueuedResponseListener): () => void {
  queuedResponseListeners.add(listener);
  return () => {
    queuedResponseListeners.delete(listener);
  };
}

export async function flushInteractionResponses(): Promise<void> {
  if (flushing) {
    flushRequested = true;
    return flushing;
  }
  const task = (async () => {
    while (true) {
      flushRequested = false;
      const deviceId = await SecureStore.getItemAsync(DEVICE_ID_KEY).catch(() => null);
      if (!deviceId) return;
      const queue = await withQueueLock(() => {
        removedSinceRead = new Set();
        return readQueue();
      });
      if (queue.length === 0) {
        if (flushRequested) continue;
        return;
      }
      const completed = new Set<string>();
      const delivered = new Set<string>();
      for (const response of queue) {
        // The app's own attempt is still out, or the answer already settled.
        if (answering.has(response.interactionId)) continue;
        if (removedSinceRead.has(response.interactionId)) continue;
        try {
          if (response.responseToken) {
            // Response tokens come with webhook prompts, which only take
            // the classic answers (asks never carry one).
            const credential = credentialInput(response.input, response.responseToken, deviceId);
            if (!credential) {
              completed.add(response.interactionId);
              continue;
            }
            await withFlushTimeout((signal) =>
              api.respondToInteractionWithToken(response.interactionId, credential, { signal }),
            );
          } else {
            if (!getCookie()) continue;
            const input: InteractionResponseInput = { ...response.input, deviceId };
            await withFlushTimeout((signal) =>
              api.respondToInteraction(response.interactionId, input, { signal }),
            );
          }
          completed.add(response.interactionId);
          delivered.add(response.interactionId);
        } catch (error) {
          if (isTerminalApiError(error)) completed.add(response.interactionId);
        }
      }
      if (completed.size === 0) {
        if (flushRequested) continue;
        return;
      }
      await withQueueLock(async () => {
        const current = await readQueue();
        await writeQueue(current.filter((response) => !completed.has(response.interactionId)));
      });
      for (const interactionId of completed) {
        for (const listener of queuedResponseListeners) {
          listener(interactionId, delivered.has(interactionId));
        }
      }
      // Continue immediately so work enqueued during this pass cannot be stranded.
    }
  })();
  flushing = task;
  try {
    await task;
  } finally {
    if (flushing === task) flushing = null;
  }
}

/**
 * A queued answer as the per-device token route takes it (the same body as
 * before asks); null for an answer it can't take.
 */
function credentialInput(
  input: InteractionActionInput,
  responseToken: string,
  deviceId: string,
): InteractionCredentialResponseInput | null {
  if (
    input.action === "reply" ||
    input.action === "approve" ||
    input.action === "deny" ||
    input.action === "yes" ||
    input.action === "no"
  ) {
    return { ...input, responseToken, deviceId };
  }
  return null;
}

/**
 * Sign-out and account deletion (`src/lib/account.ts`): forgets queued
 * answers and acknowledgements, and the ask attachments downloaded to the
 * cache (SPEC 6.3), which belong to the account.
 */
export async function clearInteractionResponses(): Promise<void> {
  await withQueueLock(async () => {
    await SecureStore.deleteItemAsync(RETRY_QUEUE_KEY);
    await SecureStore.deleteItemAsync(PAGE_ACK_QUEUE_KEY);
    await SecureStore.deleteItemAsync(ALARM_QUEUE_KEY);
  });
  try {
    const folder = new Directory(Paths.cache, ASK_CACHE_FOLDER);
    if (folder.exists) folder.delete();
  } catch {
    // Best effort: the system also clears caches when space runs low.
  }
}

// On-call page acknowledgements from the lock screen use their own queue so
// the interaction queue's shape (and its stored data) stays unchanged.
const PAGE_ACK_QUEUE_KEY = "pagewell.page.ackQueue.v1";

interface QueuedPageAck {
  pageId: string;
  responseToken?: string;
}

async function readPageAckQueue(): Promise<QueuedPageAck[]> {
  try {
    const value = await SecureStore.getItemAsync(PAGE_ACK_QUEUE_KEY);
    if (!value) return [];
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is QueuedPageAck =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as QueuedPageAck).pageId === "string",
    );
  } catch {
    return [];
  }
}

async function writePageAckQueue(queue: QueuedPageAck[]): Promise<void> {
  if (queue.length === 0) {
    await SecureStore.deleteItemAsync(PAGE_ACK_QUEUE_KEY);
    return;
  }
  await SecureStore.setItemAsync(
    PAGE_ACK_QUEUE_KEY,
    JSON.stringify(queue.slice(-MAX_QUEUED_RESPONSES)),
    { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY },
  );
}

/** Sends queued page acknowledgements; 400/404/409 (e.g. already claimed) are final. */
async function flushPageAcks(): Promise<number> {
  const queue = await withQueueLock(readPageAckQueue);
  if (queue.length === 0) return 0;
  const completed = new Set<string>();
  for (const ack of queue) {
    try {
      const { responseToken } = ack;
      if (responseToken) {
        await withFlushTimeout((signal) =>
          api.acknowledgePageWithToken(ack.pageId, responseToken, { signal }),
        );
      } else {
        if (!getCookie()) continue;
        await withFlushTimeout((signal) => api.acknowledgePage(ack.pageId, { signal }));
      }
      completed.add(ack.pageId);
    } catch (error) {
      if (isTerminalApiError(error)) completed.add(ack.pageId);
    }
  }
  if (completed.size === 0) return 0;
  await withQueueLock(async () => {
    const current = await readPageAckQueue();
    await writePageAckQueue(current.filter((ack) => !completed.has(ack.pageId)));
  });
  return completed.size;
}

let pageFlush: Promise<void> | null = null;
let pageFlushRequested = false;

export async function flushPageAcknowledgements(): Promise<void> {
  if (pageFlush) {
    pageFlushRequested = true;
    return pageFlush;
  }
  const task = (async () => {
    while (true) {
      pageFlushRequested = false;
      const completed = await flushPageAcks();
      if (completed === 0) {
        if (pageFlushRequested) continue;
        return;
      }
      // Continue immediately so acknowledgements enqueued during this pass cannot be stranded.
    }
  })();
  pageFlush = task;
  try {
    await task;
  } finally {
    if (pageFlush === task) pageFlush = null;
  }
}

export async function submitPageAcknowledgement(ack: QueuedPageAck): Promise<void> {
  pageFlushRequested = true;
  await withQueueLock(async () => {
    const queue = await readPageAckQueue();
    if (queue.some((item) => item.pageId === ack.pageId)) return;
    queue.push(ack);
    await writePageAckQueue(queue);
  });
  await flushPageAcknowledgements();
}

/**
 * Answers complete from the Lock Screen: the person authenticates (Face ID
 * or passcode, because an approval can authorize an agent action) and the
 * answer is sent without the app coming forward. On iOS a killed app has no
 * JavaScript at that point, so `plugins/with-ios-background-answers` sends
 * it natively; a running app sends it from here. Android answers a page
 * Acknowledge and an alarm's Dismiss and Snooze natively
 * (`PagewellAnswers.kt`, they need only the push's token). Its other
 * answers need the device ID, which only JavaScript can read there, so
 * they open the app. Escalate changes who is woken up, so it stays in the
 * app, where it is confirmed.
 */
export async function registerInteractionCategories(): Promise<void> {
  const opensAuthenticatedApp = {
    isAuthenticationRequired: true,
    opensAppToForeground: true,
  };
  // Off unless the build sets EXPO_PUBLIC_BACKGROUND_ANSWERS=1: the native
  // senders have not been proven on a locked phone, and an answer lost there
  // is an approval the agent never receives.
  const answersInBackground =
    process.env.EXPO_PUBLIC_BACKGROUND_ANSWERS === "1"
      ? { isAuthenticationRequired: true, opensAppToForeground: false }
      : opensAuthenticatedApp;
  const needsDeviceId = Platform.OS === "android" ? opensAuthenticatedApp : answersInBackground;
  await Promise.all([
    Notifications.setNotificationCategoryAsync(PAGEWELL_APPROVAL_CATEGORY_ID, [
      {
        identifier: PAGEWELL_APPROVE_ACTION_ID,
        buttonTitle: "Approve",
        options: needsDeviceId,
      },
      {
        identifier: PAGEWELL_DENY_ACTION_ID,
        buttonTitle: "Deny",
        options: { ...needsDeviceId, isDestructive: true },
      },
    ]),
    Notifications.setNotificationCategoryAsync(PAGEWELL_REPLY_CATEGORY_ID, [
      {
        identifier: PAGEWELL_REPLY_ACTION_ID,
        buttonTitle: "Reply",
        textInput: { submitButtonTitle: "Send", placeholder: "Reply" },
        options: needsDeviceId,
      },
    ]),
    Notifications.setNotificationCategoryAsync(PAGEWELL_YES_NO_CATEGORY_ID, [
      {
        identifier: PAGEWELL_YES_ACTION_ID,
        buttonTitle: "Yes",
        options: needsDeviceId,
      },
      {
        identifier: PAGEWELL_NO_ACTION_ID,
        buttonTitle: "No",
        options: { ...needsDeviceId, isDestructive: true },
      },
    ]),
    Notifications.setNotificationCategoryAsync(PAGEWELL_PAGE_CATEGORY_ID, [
      {
        identifier: PAGEWELL_ACKNOWLEDGE_ACTION_ID,
        buttonTitle: "Acknowledge",
        options: answersInBackground,
      },
      {
        identifier: PAGEWELL_ESCALATE_ACTION_ID,
        buttonTitle: "Escalate",
        options: opensAuthenticatedApp,
      },
    ]),
    Notifications.setNotificationCategoryAsync(PAGEWELL_ALARM_CATEGORY_ID, [
      {
        identifier: PAGEWELL_ALARM_DISMISS_ACTION_ID,
        buttonTitle: "Dismiss",
        options: answersInBackground,
      },
      {
        identifier: PAGEWELL_ALARM_SNOOZE_5_ACTION_ID,
        buttonTitle: "Snooze 5 min",
        options: answersInBackground,
      },
      {
        identifier: PAGEWELL_ALARM_SNOOZE_15_ACTION_ID,
        buttonTitle: "Snooze 15 min",
        options: answersInBackground,
      },
    ]),
  ]);
}

/** Where a notification tap goes: a route in the router's object form. */
export interface NotificationDestination {
  pathname:
    | "/pages/[id]"
    | "/join/[code]"
    | "/notification/[id]"
    | "/web/[id]"
    | "/asks/[id]"
    | "/asks/deck"
    | "/alarms/[id]";
  params: Record<string, string>;
}

/**
 * How a notification tap navigates: every destination (page, invite,
 * notification detail, web app) goes through `open`. The root layout
 * installs `src/lib/navigation.ts`'s `goTo`, the one way into the app from
 * outside the current screen, so a tap never opens inside or under a sheet
 * and never pushes a second copy of the tabs over a web app (R4-01). Until
 * then (and in tests) it pushes the route.
 */
export interface NotificationNavigation {
  open(destination: NotificationDestination): void;
}

let notificationNavigation: NotificationNavigation = {
  open: (destination) => router.push(destination),
};

export function setNotificationNavigation(navigation: NotificationNavigation): void {
  notificationNavigation = navigation;
}

/** Best-effort push navigation that tolerates a not-yet-mounted router on cold start. */
function navigateSoon(navigate: () => void): void {
  try {
    navigate();
  } catch {
    setTimeout(() => {
      try {
        navigate();
      } catch {
        // The destination stays reachable from the home screen.
      }
    }, 500);
  }
}

function openPage(pageId: string, intent?: "escalate"): void {
  navigateSoon(() =>
    notificationNavigation.open({
      pathname: "/pages/[id]",
      params: { id: pageId, ...(intent ? { intent } : {}) },
    }),
  );
}

function openJoin(code: string): void {
  navigateSoon(() => notificationNavigation.open({ pathname: "/join/[code]", params: { code } }));
}

/** Handles taps and actions on on-call pages; returns false for other pushes. */
async function handlePageResponse(
  response: Notifications.NotificationResponse,
  quiet: boolean,
): Promise<boolean> {
  // The quiet "Claimed by <name>" notice that replaces a page's alert.
  const claimed = claimedPageId(response.notification.request.content.data);
  if (claimed) {
    openPage(claimed);
    void trackAppEvent("notification_opened", { path: "/pages", properties: {} });
    return true;
  }
  const page = pagePushData(response.notification.request.content.data);
  if (!page) return false;
  if (response.actionIdentifier === PAGEWELL_ACKNOWLEDGE_ACTION_ID) {
    void trackAppEvent("notification_opened", { path: "/pages", properties: {} });
    await submitPageAcknowledgement(page);
    const queued = await withQueueLock(readPageAckQueue);
    if (!quiet && queued.some((item) => item.pageId === page.pageId)) await noticeAnswerNotSent();
    return true;
  }
  // Escalating changes who gets woken up, so it is confirmed on the page screen.
  openPage(
    page.pageId,
    response.actionIdentifier === PAGEWELL_ESCALATE_ACTION_ID ? "escalate" : undefined,
  );
  void trackAppEvent("notification_opened", { path: "/pages", properties: {} });
  return true;
}

// --- Alarms ------------------------------------------------------------------

const ALARM_ACTIONS: Record<string, AlarmResponseAction> = {
  [PAGEWELL_ALARM_DISMISS_ACTION_ID]: { action: "dismiss" },
  [PAGEWELL_ALARM_SNOOZE_5_ACTION_ID]: { action: "snooze", minutes: 5 },
  [PAGEWELL_ALARM_SNOOZE_15_ACTION_ID]: { action: "snooze", minutes: 15 },
};

function openAlarm(alarmId: string): void {
  navigateSoon(() =>
    notificationNavigation.open({ pathname: "/alarms/[id]", params: { id: alarmId } }),
  );
}

const ALARM_QUEUE_KEY = "pagewell.alarm.responseQueue.v1";
/**
 * A snooze or dismiss that waited longer than this would land on a ring the
 * person is no longer answering, so it is dropped (and they are told).
 */
const ALARM_RESPONSE_MAX_AGE_MS = 30 * 60_000;

interface QueuedAlarmResponse {
  alarmId: string;
  response: AlarmResponseAction;
  responseToken?: string;
  queuedAt: number;
}

async function readAlarmQueue(): Promise<QueuedAlarmResponse[]> {
  try {
    const value = await SecureStore.getItemAsync(ALARM_QUEUE_KEY);
    if (!value) return [];
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is QueuedAlarmResponse =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as QueuedAlarmResponse).alarmId === "string" &&
        typeof (item as QueuedAlarmResponse).response === "object" &&
        (item as QueuedAlarmResponse).response !== null &&
        typeof (item as QueuedAlarmResponse).queuedAt === "number",
    );
  } catch {
    return [];
  }
}

async function writeAlarmQueue(queue: QueuedAlarmResponse[]): Promise<void> {
  if (queue.length === 0) {
    await SecureStore.deleteItemAsync(ALARM_QUEUE_KEY);
    return;
  }
  await SecureStore.setItemAsync(
    ALARM_QUEUE_KEY,
    JSON.stringify(queue.slice(-MAX_QUEUED_RESPONSES)),
    {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    },
  );
}

type AlarmOutcome = "delivered" | "settled" | "pending" | "undeliverable";

/**
 * Sends one queued answer: the push's one-shot token first (no session
 * needed), then the signed-in route when the token is spent or missing.
 * `settled` means the server says it no longer applies (already dismissed,
 * canceled, gone), which is fine as it is. A network or server failure
 * leaves it `pending` for the next pass.
 */
async function sendAlarmResponse(item: QueuedAlarmResponse): Promise<AlarmOutcome> {
  if (Date.now() - item.queuedAt > ALARM_RESPONSE_MAX_AGE_MS) return "undeliverable";
  const { alarmId, response, responseToken } = item;
  if (responseToken) {
    try {
      await withFlushTimeout((signal) =>
        respondToAlarmByToken(alarmId, responseToken, response, { signal }),
      );
      return "delivered";
    } catch (error) {
      if (!isSettledAlarmError(error)) return "pending";
    }
  }
  if (!getCookie()) return responseToken ? "settled" : "undeliverable";
  try {
    await withFlushTimeout((signal) =>
      response.action === "snooze"
        ? snoozeAlarm(alarmId, response.minutes, { signal })
        : dismissAlarm(alarmId, { signal }),
    );
    return "delivered";
  } catch (error) {
    return isSettledAlarmError(error) ? "settled" : "pending";
  }
}

let alarmFlush: Promise<void> | null = null;
let alarmFlushRequested = false;

/**
 * Sends the queued alarm answers; run on launch, on return to the app and
 * every 30 s with the other queues. An alarm's rings leave Notification
 * Center once its answer is delivered or settled, and are left alone while
 * it is still waiting to be sent.
 */
export async function flushAlarmResponses(): Promise<void> {
  if (alarmFlush) {
    alarmFlushRequested = true;
    return alarmFlush;
  }
  const task = (async () => {
    do {
      alarmFlushRequested = false;
      const queue = await withQueueLock(readAlarmQueue);
      const finished = new Set<QueuedAlarmResponse>();
      let lost = false;
      for (const item of queue) {
        const outcome = await sendAlarmResponse(item);
        if (outcome === "pending") continue;
        finished.add(item);
        if (outcome === "undeliverable") lost = true;
        else await dismissAlarmNotifications(item.alarmId).catch(() => 0);
      }
      if (finished.size > 0) {
        await withQueueLock(async () => {
          const current = await readAlarmQueue();
          await writeAlarmQueue(
            current.filter(
              (item) =>
                ![...finished].some(
                  (done) => done.alarmId === item.alarmId && done.queuedAt === item.queuedAt,
                ),
            ),
          );
        });
      }
      if (lost) await noticeAnswerNotSent();
    } while (alarmFlushRequested);
  })();
  alarmFlush = task;
  try {
    await task;
  } finally {
    if (alarmFlush === task) alarmFlush = null;
  }
}

/**
 * Dismisses or snoozes an alarm from its notification. The answer is
 * queued before it is sent, so an offline snooze is retried instead of
 * lost, and the person is told when it is still waiting.
 */
export async function respondToAlarm(
  alarmId: string,
  response: AlarmResponseAction,
  responseToken?: string,
  quiet = false,
): Promise<void> {
  const queuedAt = Date.now();
  alarmFlushRequested = true;
  await withQueueLock(async () => {
    const queue = await readAlarmQueue();
    await writeAlarmQueue([
      ...queue.filter((item) => item.alarmId !== alarmId),
      { alarmId, response, ...(responseToken ? { responseToken } : {}), queuedAt },
    ]);
  });
  await flushAlarmResponses();
  const waiting = await withQueueLock(readAlarmQueue);
  if (!quiet && waiting.some((item) => item.alarmId === alarmId && item.queuedAt === queuedAt)) {
    await noticeAnswerNotSent();
  }
}

/** Handles taps and actions on alarms; returns false for other pushes. */
async function handleAlarmResponse(
  response: Notifications.NotificationResponse,
  quiet: boolean,
): Promise<boolean> {
  const data = response.notification.request.content.data as
    | { alarmId?: unknown; responseToken?: unknown; categoryId?: unknown }
    | undefined;
  const alarmId =
    typeof data?.alarmId === "string" && data.alarmId.length > 0 ? data.alarmId : null;
  if (!alarmId) return false;
  const action = ALARM_ACTIONS[response.actionIdentifier];
  if (action) {
    void trackAppEvent("notification_opened", { path: "/alarms", properties: {} });
    await respondToAlarm(
      alarmId,
      action,
      typeof data?.responseToken === "string" ? data.responseToken : undefined,
      quiet,
    );
    return true;
  }
  void trackAppEvent("notification_opened", { path: "/alarms", properties: {} });
  openAlarm(alarmId);
  return true;
}

function openNotificationDetail(compositeId: string): void {
  navigateSoon(() =>
    notificationNavigation.open({ pathname: "/notification/[id]", params: { id: compositeId } }),
  );
}

/**
 * An ask opens the swipeable deck straight on it, the other open asks
 * stacked behind; a closed one turns into its sheet there.
 */
function openAsk(interactionId: string): void {
  navigateSoon(() =>
    notificationNavigation.open({ pathname: "/asks/deck", params: { askId: interactionId } }),
  );
}

function openWebApp(appId: string, url: string | undefined): void {
  navigateSoon(() =>
    notificationNavigation.open({
      pathname: "/web/[id]",
      params: { id: appId, ...(url ? { url } : {}) },
    }),
  );
}

/**
 * `quiet` keeps a queued answer from raising the "not sent" notice again:
 * set for answers the native handler already told the person about.
 */
export async function handleNotificationResponse(
  response: Notifications.NotificationResponse,
  { quiet = false }: { quiet?: boolean } = {},
): Promise<void> {
  const data = response.notification.request.content.data as
    | {
        interactionId?: string;
        actionDigest?: string;
        responseToken?: string;
        url?: string;
        eventId?: string;
        appId?: string;
        format?: string;
      }
    | undefined;
  if (await handlePageResponse(response, quiet)) return;
  if (await handleAlarmResponse(response, quiet)) return;
  if (response.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) {
    // An ask opens the deck on its card; asks carry no tap URL. Classic
    // prompts keep opening the app as they did.
    if (
      data?.format === "ask" &&
      typeof data.interactionId === "string" &&
      data.interactionId.length > 0
    ) {
      void trackAppEvent("notification_opened", { path: "/asks", properties: {} });
      openAsk(data.interactionId);
      return;
    }
    // Team invites open the in-app join screen instead of the browser.
    const joinCode = joinCodeFromUrl(data?.url);
    if (joinCode) {
      void trackAppEvent("notification_opened", { path: "/join", properties: {} });
      openJoin(joinCode);
      return;
    }
    // App notifications open inside Pagewell, signed in; the web view only honors
    // `url` when it belongs to the app origin.
    if (typeof data?.appId === "string" && /^app_[A-Za-z0-9_-]{8,64}$/.test(data.appId)) {
      void trackAppEvent("notification_opened", { path: "/web", properties: {} });
      openWebApp(data.appId, typeof data.url === "string" ? data.url : undefined);
      return;
    }
    const destination = tapDestinationUrlSchema.safeParse(data?.url);
    let destinationHost: string | undefined;
    if (destination.success) {
      try {
        const parsed = new URL(destination.data);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          destinationHost = parsed.hostname.slice(0, 64);
        }
      } catch {
        // The shared schema already rejects malformed URLs.
      }
    }
    void trackAppEvent("notification_opened", {
      path: "/inbox",
      properties: { destinationHost },
    });
    // A custom tap URL always wins; it opens with the shared link policy
    // (http(s) directly, other apps after confirmation, Pagewell's own schemes never).
    if (destination.success) {
      await openTopLevelDestination(destination.data);
      return;
    }
    // No URL and no interaction: open the notification detail when possible.
    if (!data?.interactionId && typeof data?.eventId === "string" && data.eventId.length > 0) {
      openNotificationDetail(compositeIdForPushEvent(data.eventId));
    }
    return;
  }
  if (!data?.interactionId || !data.actionDigest) return;

  let input: InteractionActionInput | undefined;
  if (response.actionIdentifier === PAGEWELL_APPROVE_ACTION_ID) {
    input = { action: "approve", actionDigest: data.actionDigest };
  } else if (response.actionIdentifier === PAGEWELL_DENY_ACTION_ID) {
    input = { action: "deny", actionDigest: data.actionDigest };
  } else if (response.actionIdentifier === PAGEWELL_REPLY_ACTION_ID && response.userText?.trim()) {
    input = {
      action: "reply",
      response: response.userText.trim(),
      actionDigest: data.actionDigest,
    };
  } else if (response.actionIdentifier === PAGEWELL_YES_ACTION_ID) {
    input = { action: "yes", actionDigest: data.actionDigest };
  } else if (response.actionIdentifier === PAGEWELL_NO_ACTION_ID) {
    input = { action: "no", actionDigest: data.actionDigest };
  }
  if (input) {
    await submitFromNotification(
      {
        interactionId: data.interactionId,
        input,
        ...(data.responseToken ? { responseToken: data.responseToken } : {}),
      },
      quiet,
    );
  }
}

const NATIVE_ANSWERS_KEY = "pagewell.native.answers.v1";

/**
 * Answers the iOS background handler could not send (`plugins/ios/
 * PagewellBackgroundAnswers.swift`) wait in the keychain as the raw action.
 * They go through the same handler a tap does, so they land in the same
 * retry queues; the key is cleared only after they are queued.
 */
export async function adoptNativeAnswers(): Promise<void> {
  const stored = await SecureStore.getItemAsync(NATIVE_ANSWERS_KEY).catch(() => null);
  if (!stored) return;
  let items: unknown;
  try {
    items = JSON.parse(stored);
  } catch {
    items = [];
  }
  if (Array.isArray(items)) {
    for (const item of items) {
      if (typeof item !== "object" || item === null) continue;
      const { actionIdentifier, userText, data } = item as Record<string, unknown>;
      if (typeof actionIdentifier !== "string" || typeof data !== "object" || data === null) {
        continue;
      }
      await handleNotificationResponse(
        {
          actionIdentifier,
          ...(typeof userText === "string" ? { userText } : {}),
          notification: { request: { content: { data } } },
        } as unknown as Notifications.NotificationResponse,
        { quiet: true },
      );
    }
  }
  await SecureStore.deleteItemAsync(NATIVE_ANSWERS_KEY).catch(() => undefined);
}
