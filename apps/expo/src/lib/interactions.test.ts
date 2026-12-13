// @ts-expect-error @types/node is not installed in this app; vitest runs on node.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  cookie: "session" as string | undefined,
  store: new Map<string, string>(),
  submissions: [] as Array<{ id: string; input: Record<string, unknown> }>,
  pageAcks: [] as Array<{ id: string; responseToken?: string }>,
  pageAckError: undefined as unknown,
  submit: undefined as
    | ((id: string, input: Record<string, unknown>) => Promise<unknown>)
    | undefined,
  cacheFolders: new Set<string>(),
  presented: [] as Array<{ request: { identifier: string; content: { data: unknown } } }>,
  dismissed: [] as string[],
  notices: [] as Array<{ content: { title: string } }>,
  categories: new Map<
    string,
    Array<{
      identifier: string;
      options?: { isAuthenticationRequired?: boolean; opensAppToForeground?: boolean };
    }>
  >(),
  os: "ios" as "ios" | "android",
  alarmError: undefined as unknown,
  alarmCalls: [] as Array<{ via: string; id: string; body: unknown }>,
}));

vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 6,
  getItemAsync: async (key: string) => state.store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    state.store.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    state.store.delete(key);
  },
}));

vi.mock("expo-notifications", () => ({
  DEFAULT_ACTION_IDENTIFIER: "expo.modules.notifications.actions.DEFAULT",
  setNotificationCategoryAsync: vi.fn(async (id: string, actions: never[]) => {
    state.categories.set(id, actions);
  }),
  scheduleNotificationAsync: vi.fn(async (request: { content: { title: string } }) => {
    state.notices.push(request);
    return "notice";
  }),
  // The silent `interaction.closed` command's task (notification-withdrawals.ts).
  BackgroundNotificationTaskResult: { NewData: 1, NoData: 2, Failed: 3 },
  registerTaskAsync: vi.fn(async () => undefined),
  getPresentedNotificationsAsync: async () => state.presented,
  dismissNotificationAsync: async (identifier: string) => {
    state.dismissed.push(identifier);
  },
}));

vi.mock("expo-task-manager", () => ({ defineTask: vi.fn() }));

vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));

// Sign-out empties the ask attachments' cache folder (SPEC 6.3).
vi.mock("expo-file-system", () => ({
  Paths: { cache: "file:///cache/" },
  Directory: class Directory {
    path: string;
    constructor(...parts: string[]) {
      this.path = parts.join("");
    }
    get exists() {
      return state.cacheFolders.has(this.path);
    }
    delete() {
      state.cacheFolders.delete(this.path);
    }
  },
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
  Linking: { openURL: vi.fn(async () => undefined) },
  Alert: { alert: vi.fn() },
}));

vi.mock("./alarms", () => ({
  respondToAlarmByToken: async (id: string, token: string, response: unknown) => {
    state.alarmCalls.push({ via: "token", id, body: { token, response } });
    if (state.alarmError) throw state.alarmError;
    return { ok: true };
  },
  snoozeAlarm: async (id: string, minutes: number) => {
    state.alarmCalls.push({ via: "session", id, body: { minutes } });
    if (state.alarmError) throw state.alarmError;
    return { alarm: {} };
  },
  dismissAlarm: async (id: string) => {
    state.alarmCalls.push({ via: "session", id, body: "dismiss" });
    if (state.alarmError) throw state.alarmError;
    return { alarm: {} };
  },
  isSettledAlarmError: (error: unknown) =>
    [400, 404, 409, 410].includes((error as { status?: number })?.status ?? 0),
  dismissAlarmNotifications: async (id: string) => {
    state.dismissed.push(id);
    return 1;
  },
}));
vi.mock("./analytics", () => ({ trackAppEvent: vi.fn() }));
vi.mock("./auth", () => ({ getCookie: () => state.cookie }));
vi.mock("./api", () => ({
  ApiError: class ApiError extends Error {
    status: number;

    constructor(status: number) {
      super("API error");
      this.status = status;
    }
  },
  api: {
    respondToInteraction: async (id: string, input: Record<string, unknown>) => {
      state.submissions.push({ id, input });
      return state.submit?.(id, input);
    },
    respondToInteractionWithToken: async (id: string, input: Record<string, unknown>) => {
      state.submissions.push({ id, input });
      return state.submit?.(id, input);
    },
    acknowledgePage: async (id: string) => {
      state.pageAcks.push({ id });
      if (state.pageAckError) throw state.pageAckError;
      return { page: {} };
    },
    acknowledgePageWithToken: async (id: string, responseToken: string) => {
      state.pageAcks.push({ id, responseToken });
      if (state.pageAckError) throw state.pageAckError;
      return { ok: true, status: "acknowledged" };
    },
  },
}));

import { router } from "expo-router";
import { Alert, Linking } from "react-native";
import { ApiError } from "./api";
import { onAskClosed } from "./asks";
import {
  adoptNativeAnswers,
  clearInteractionResponses,
  DEVICE_ID_KEY,
  flushAlarmResponses,
  flushInteractionResponses,
  flushPageAcknowledgements,
  handleNotificationResponse,
  registerInteractionCategories,
  respondToAlarm,
  submitInteractionResponse,
} from "./interactions";
import { handleNotificationWithdrawalTask } from "./notification-withdrawals";

const QUEUE_KEY = "pagewell.interaction.responseQueue.v1";
const DIGEST = "a".repeat(64);

function approvalResponse(interactionId: string) {
  return {
    actionIdentifier: "PAGEWELL_APPROVE",
    notification: {
      request: { content: { data: { interactionId, actionDigest: DIGEST } } },
    },
  } as never;
}

function credentialResponse(interactionId: string) {
  return {
    actionIdentifier: "PAGEWELL_APPROVE",
    notification: {
      request: {
        content: {
          data: { interactionId, actionDigest: DIGEST, responseToken: "r".repeat(43) },
        },
      },
    },
  } as never;
}

function defaultResponse(url: string) {
  return {
    actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
    notification: {
      request: { content: { data: { url } } },
    },
  } as never;
}

function askResponse(actionIdentifier: string, data: Record<string, unknown> = {}) {
  return {
    actionIdentifier,
    notification: {
      request: {
        content: {
          data: {
            v: 1,
            interactionId: "int_ask",
            interactionKind: "choice",
            actionDigest: DIGEST,
            format: "ask",
            priority: "now",
            ...data,
          },
        },
      },
    },
  } as never;
}

function defaultResponseWithData(data: Record<string, unknown>) {
  return {
    actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
    notification: {
      request: { content: { data } },
    },
  } as never;
}

afterEach(async () => {
  vi.clearAllMocks();
  state.cookie = "session";
  state.submit = undefined;
  state.submissions.length = 0;
  state.pageAcks.length = 0;
  state.pageAckError = undefined;
  state.notices.length = 0;
  state.categories.clear();
  state.os = "ios";
  state.alarmError = undefined;
  state.alarmCalls.length = 0;
  state.dismissed.length = 0;
  await clearInteractionResponses();
  state.store.clear();
});

describe("notification tap destinations", () => {
  it("opens an http(s) destination directly", async () => {
    await handleNotificationResponse(defaultResponse("https://example.com/builds/48"));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(Linking.openURL).toHaveBeenCalledWith("https://example.com/builds/48");
  });

  it.each(["example-app://builds/48", "slack://channel?team=T1&id=C1"])(
    "confirms before opening another app: %s",
    async (url) => {
      vi.mocked(Alert.alert).mockImplementationOnce((_title, _message, buttons) => {
        buttons?.find((button) => button.text === "Cancel")?.onPress?.();
      });
      await handleNotificationResponse(defaultResponse(url));
      expect(Alert.alert).toHaveBeenCalledWith("Open in Another App?", url, expect.any(Array));
      expect(Linking.openURL).not.toHaveBeenCalled();

      vi.mocked(Alert.alert).mockImplementationOnce((_title, _message, buttons) => {
        buttons?.find((button) => button.text === "Open")?.onPress?.();
      });
      await handleNotificationResponse(defaultResponse(url));
      expect(Linking.openURL).toHaveBeenCalledWith(url);
    },
  );

  it.each([
    "pagewell://web/app_12345678?url=/x",
    "xyz.pagewell.app://notification/evt_1",
    "exp+pagewell://expo-development-client/?url=http://10.0.0.1:8081",
    "exp://10.0.0.1:8081",
    "exps://example.com",
    "example-app://expo-development-client/?url=http://10.0.0.1:8081",
  ])("never re-enters Pagewell from a tap URL: %s", async (url) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await handleNotificationResponse(defaultResponse(url));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(Linking.openURL).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "not a url"])(
    "ignores an unsafe or malformed destination: %s",
    async (url) => {
      await handleNotificationResponse(defaultResponse(url));
      expect(Linking.openURL).not.toHaveBeenCalled();
    },
  );

  it("keeps the custom URL tap behavior even when an eventId is present", async () => {
    await handleNotificationResponse(
      defaultResponseWithData({
        url: "https://example.com/builds/48",
        eventId: "evt_1",
      }),
    );
    expect(Linking.openURL).toHaveBeenCalledWith("https://example.com/builds/48");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("navigates to the detail route when there is no URL and no interaction", async () => {
    await handleNotificationResponse(defaultResponseWithData({ eventId: "evt_1" }));
    expect(Linking.openURL).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/notification/[id]",
      params: { id: "event:evt_1" },
    });

    await handleNotificationResponse(defaultResponseWithData({ eventId: "anot_2" }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: "/notification/[id]",
      params: { id: "notification:anot_2" },
    });
  });

  it("never navigates for interaction taps or empty payloads", async () => {
    await handleNotificationResponse(
      defaultResponseWithData({
        interactionId: "int_1",
        actionDigest: DIGEST,
        eventId: "evt_1",
      }),
    );
    await handleNotificationResponse(defaultResponseWithData({}));
    await handleNotificationResponse(defaultResponseWithData({ eventId: "" }));
    expect(router.push).not.toHaveBeenCalled();
    expect(Linking.openURL).not.toHaveBeenCalled();
  });
});

describe("interaction response queue", () => {
  it("uses the durable queue for an in-app response", async () => {
    await submitInteractionResponse("int_inbox", {
      action: "reply",
      response: "Ship it",
      actionDigest: DIGEST,
    });
    expect(state.submissions).toHaveLength(0);
    expect(JSON.parse(state.store.get(QUEUE_KEY) ?? "[]")).toEqual([
      {
        interactionId: "int_inbox",
        input: { action: "reply", response: "Ship it", actionDigest: DIGEST },
      },
    ]);
  });

  it("submits with a response credential without a login cookie", async () => {
    state.cookie = undefined;
    state.store.set(DEVICE_ID_KEY, "dev_1");
    await handleNotificationResponse(credentialResponse("int_credential"));
    expect(state.submissions).toEqual([
      {
        id: "int_credential",
        input: {
          action: "approve",
          actionDigest: DIGEST,
          responseToken: "r".repeat(43),
          deviceId: "dev_1",
        },
      },
    ]);
  });
  it("preserves a response until registration provides a device ID", async () => {
    await handleNotificationResponse(approvalResponse("int_upgrade"));
    expect(state.submissions).toHaveLength(0);
    expect(JSON.parse(state.store.get(QUEUE_KEY) ?? "[]")).toEqual([
      {
        interactionId: "int_upgrade",
        input: { action: "approve", actionDigest: DIGEST },
      },
    ]);

    state.store.set(DEVICE_ID_KEY, "dev_registered");
    await flushInteractionResponses();
    expect(state.submissions).toEqual([
      {
        id: "int_upgrade",
        input: { action: "approve", actionDigest: DIGEST, deviceId: "dev_registered" },
      },
    ]);
    expect(state.store.has(QUEUE_KEY)).toBe(false);
  });

  it("automatically drains a response enqueued during a flush", async () => {
    state.store.set(DEVICE_ID_KEY, "dev_1");
    let releaseFirst: (() => void) | undefined;
    state.submit = (id) =>
      id === "int_first"
        ? new Promise<void>((resolve) => {
            releaseFirst = resolve;
          })
        : Promise.resolve();

    const first = handleNotificationResponse(approvalResponse("int_first"));
    await vi.waitFor(() => expect(state.submissions).toHaveLength(1));
    const second = handleNotificationResponse(approvalResponse("int_second"));
    await vi.waitFor(() => expect(JSON.parse(state.store.get(QUEUE_KEY) ?? "[]")).toHaveLength(2));
    releaseFirst?.();
    await Promise.all([first, second]);

    expect(state.submissions.map(({ id }) => id)).toEqual(["int_first", "int_second"]);
    expect(state.store.has(QUEUE_KEY)).toBe(false);
  });

  it("coalesces concurrent flushes", async () => {
    state.cookie = undefined;
    await handleNotificationResponse(approvalResponse("int_once"));
    state.cookie = "session";
    state.store.set(DEVICE_ID_KEY, "dev_1");

    await Promise.all([flushInteractionResponses(), flushInteractionResponses()]);
    expect(state.submissions.map(({ id }) => id)).toEqual(["int_once"]);
  });
});

describe("asks", () => {
  it("opens the swipeable asks deck when an ask's notification is tapped", async () => {
    await handleNotificationResponse(askResponse("expo.modules.notifications.actions.DEFAULT"));
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/asks/deck",
      params: { askId: "int_ask" },
    });
    expect(Linking.openURL).not.toHaveBeenCalled();
    expect(state.submissions).toHaveLength(0);
  });

  it("opens the swipeable asks deck for an ask pushed without an action category", async () => {
    // Asks with a body, attachments or links come without lock-screen
    // actions: the only way in is the tap, which lands on the deck at that ask.
    await handleNotificationResponse(
      askResponse("expo.modules.notifications.actions.DEFAULT", { categoryId: undefined }),
    );
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/asks/deck",
      params: { askId: "int_ask" },
    });
  });

  it("answers an ask from the lock screen through the same queue", async () => {
    state.store.set(DEVICE_ID_KEY, "dev_1");
    await handleNotificationResponse(askResponse("PAGEWELL_YES", { interactionKind: "yes_no" }));
    expect(state.submissions).toEqual([
      { id: "int_ask", input: { action: "yes", actionDigest: DIGEST, deviceId: "dev_1" } },
    ]);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps a choice, Ask for More Context and Dismiss in the queue's stored shape", async () => {
    await submitInteractionResponse("int_choice", {
      action: "choose",
      options: ["Wait for the migration"],
      note: "Ping me when it's merged.",
      actionDigest: DIGEST,
    });
    await submitInteractionResponse("int_more", {
      action: "more_context",
      note: "What does each option cost?",
      actionDigest: DIGEST,
    });
    await submitInteractionResponse("int_dismiss", { action: "dismiss", actionDigest: DIGEST });
    expect(state.submissions).toHaveLength(0);
    expect(JSON.parse(state.store.get(QUEUE_KEY) ?? "[]")).toEqual([
      {
        interactionId: "int_choice",
        input: {
          action: "choose",
          options: ["Wait for the migration"],
          note: "Ping me when it's merged.",
          actionDigest: DIGEST,
        },
      },
      {
        interactionId: "int_more",
        input: {
          action: "more_context",
          note: "What does each option cost?",
          actionDigest: DIGEST,
        },
      },
      { interactionId: "int_dismiss", input: { action: "dismiss", actionDigest: DIGEST } },
    ]);

    state.store.set(DEVICE_ID_KEY, "dev_1");
    await flushInteractionResponses();
    expect(state.submissions).toEqual([
      {
        id: "int_choice",
        input: {
          action: "choose",
          options: ["Wait for the migration"],
          note: "Ping me when it's merged.",
          actionDigest: DIGEST,
          deviceId: "dev_1",
        },
      },
      {
        id: "int_more",
        input: {
          action: "more_context",
          note: "What does each option cost?",
          actionDigest: DIGEST,
          deviceId: "dev_1",
        },
      },
      { id: "int_dismiss", input: { action: "dismiss", actionDigest: DIGEST, deviceId: "dev_1" } },
    ]);
    expect(state.store.has(QUEUE_KEY)).toBe(false);
  });

  it("never sends an ask's answer with a webhook response token", async () => {
    // A stored entry that can't exist today (asks carry no token): it is
    // dropped instead of reaching the token route with an action it refuses.
    state.store.set(DEVICE_ID_KEY, "dev_1");
    state.store.set(
      QUEUE_KEY,
      JSON.stringify([
        {
          interactionId: "int_odd",
          input: { action: "choose", options: ["A"], actionDigest: DIGEST },
          responseToken: "r".repeat(43),
        },
      ]),
    );
    await flushInteractionResponses();
    expect(state.submissions).toHaveLength(0);
    expect(state.store.has(QUEUE_KEY)).toBe(false);
  });

  it("forgets downloaded attachments with the queue on sign-out", async () => {
    state.cacheFolders.add("file:///cache/asks");
    await clearInteractionResponses();
    expect(state.cacheFolders.has("file:///cache/asks")).toBe(false);
  });
});

describe("on-call pages", () => {
  const TOKEN = "p".repeat(43);
  const page = {
    v: 1,
    pageId: "page_1",
    teamId: "team_1",
    groupName: "Platform",
    categoryId: "PAGEWELL_PAGE_V1",
    responseToken: TOKEN,
    appId: "app_previewstatus",
    url: "https://status.example.com/incidents/1",
  };
  const pageResponse = (actionIdentifier: string, data: Record<string, unknown> = page) =>
    ({ actionIdentifier, notification: { request: { content: { data } } } }) as never;

  it("opens the page screen on tap, even when the page names an app", async () => {
    await handleNotificationResponse(pageResponse("expo.modules.notifications.actions.DEFAULT"));
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/pages/[id]",
      params: { id: "page_1" },
    });
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it("asks before escalating from the notification action", async () => {
    await handleNotificationResponse(pageResponse("PAGEWELL_ESCALATE"));
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/pages/[id]",
      params: { id: "page_1", intent: "escalate" },
    });
    expect(state.pageAcks).toEqual([]);
  });

  it("acknowledges with the response token without a session", async () => {
    state.cookie = undefined;
    await handleNotificationResponse(pageResponse("PAGEWELL_ACKNOWLEDGE"));
    expect(state.pageAcks).toEqual([{ id: "page_1", responseToken: TOKEN }]);
    expect(state.store.get("pagewell.page.ackQueue.v1")).toBeUndefined();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps an acknowledgement queued while offline and drops it once claimed", async () => {
    state.pageAckError = new Error("offline");
    await handleNotificationResponse(pageResponse("PAGEWELL_ACKNOWLEDGE"));
    expect(JSON.parse(state.store.get("pagewell.page.ackQueue.v1") ?? "[]")).toEqual([
      { pageId: "page_1", responseToken: TOKEN },
    ]);

    state.pageAckError = new (ApiError as unknown as new (status: number) => Error)(409);
    await flushPageAcknowledgements();
    expect(state.pageAcks).toHaveLength(2);
    expect(state.store.get("pagewell.page.ackQueue.v1")).toBeUndefined();
  });

  it("opens team invite links in the join screen", async () => {
    await handleNotificationResponse(defaultResponse("pagewell://join/abc123"));
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/join/[code]",
      params: { code: "abc123" },
    });
    expect(Linking.openURL).not.toHaveBeenCalled();
  });
});

describe("interaction.closed (the silent command, SPEC 6.4)", () => {
  const command = { v: 1, command: "interaction.closed", interactionId: "int_closed" };
  const presented = (identifier: string, interactionId: string) => ({
    request: { identifier, content: { data: { format: "ask", interactionId } } },
  });

  it.each([
    ["the command itself", command],
    ["Expo's task envelope", { data: command }],
    ["a string inside the envelope", { data: { dataString: JSON.stringify(command) } }],
    ["an APNs body", { aps: { "content-available": 1 }, body: command }],
  ])(
    "from %s: tells an open sheet and clears only that ask's notifications",
    async (_shape, data) => {
      state.presented = [presented("n-closed", "int_closed"), presented("n-other", "int_other")];
      state.dismissed = [];
      const closed: string[] = [];
      const stop = onAskClosed((id) => closed.push(id));
      const result = await handleNotificationWithdrawalTask({ data, error: null });
      stop();
      expect(closed).toEqual(["int_closed"]);
      expect(state.dismissed).toEqual(["n-closed"]);
      expect(result).toBe(1);
    },
  );

  it("ignores a command from another push schema version", async () => {
    state.presented = [presented("n-closed", "int_closed")];
    state.dismissed = [];
    const closed: string[] = [];
    const stop = onAskClosed((id) => closed.push(id));
    await handleNotificationWithdrawalTask({ data: { ...command, v: 2 }, error: null });
    stop();
    expect(closed).toEqual([]);
    expect(state.dismissed).toEqual([]);
  });
});

describe("answering from the Lock Screen", () => {
  const ALARM_QUEUE_KEY = "pagewell.alarm.responseQueue.v1";
  const TOKEN = "t".repeat(43);
  const offline = () => new Error("offline");
  const apiError = (status: number) =>
    new (ApiError as unknown as new (s: number) => Error)(status);

  beforeEach(() => {
    process.env.EXPO_PUBLIC_BACKGROUND_ANSWERS = "1";
  });
  afterEach(() => {
    delete process.env.EXPO_PUBLIC_BACKGROUND_ANSWERS;
  });

  it("opens the app for every answer unless the build turns background answers on", async () => {
    delete process.env.EXPO_PUBLIC_BACKGROUND_ANSWERS;
    await registerInteractionCategories();
    const actions = [...state.categories.values()].flat();
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(action.options, action.identifier).toMatchObject({
        isAuthenticationRequired: true,
        opensAppToForeground: true,
      });
    }
  });

  it("answers without opening the app, still behind Face ID or the passcode", async () => {
    await registerInteractionCategories();
    const actions = [...state.categories.values()].flat();
    const byId = new Map(actions.map((action) => [action.identifier, action.options]));
    for (const id of [
      "PAGEWELL_APPROVE",
      "PAGEWELL_DENY",
      "PAGEWELL_YES",
      "PAGEWELL_NO",
      "PAGEWELL_REPLY",
      "PAGEWELL_ACKNOWLEDGE",
      "PAGEWELL_ALARM_DISMISS",
      "PAGEWELL_ALARM_SNOOZE_5",
      "PAGEWELL_ALARM_SNOOZE_15",
    ]) {
      expect(byId.get(id), id).toMatchObject({
        isAuthenticationRequired: true,
        opensAppToForeground: false,
      });
    }
    expect(byId.get("PAGEWELL_ESCALATE")).toMatchObject({ opensAppToForeground: true });
  });

  it("keeps the answers Android cannot send natively in the app", async () => {
    state.os = "android";
    await registerInteractionCategories();
    const byId = new Map(
      [...state.categories.values()].flat().map((action) => [action.identifier, action.options]),
    );
    for (const id of [
      "PAGEWELL_APPROVE",
      "PAGEWELL_DENY",
      "PAGEWELL_YES",
      "PAGEWELL_NO",
      "PAGEWELL_REPLY",
    ]) {
      expect(byId.get(id), id).toMatchObject({ opensAppToForeground: true });
    }
    for (const id of [
      "PAGEWELL_ACKNOWLEDGE",
      "PAGEWELL_ALARM_DISMISS",
      "PAGEWELL_ALARM_SNOOZE_5",
    ]) {
      expect(byId.get(id), id).toMatchObject({ opensAppToForeground: false });
    }
  });

  it("has a native handler for exactly the actions that stay in the background", async () => {
    await registerInteractionCategories();
    const background = [...state.categories.values()]
      .flat()
      .filter((action) => action.options?.opensAppToForeground === false)
      .map((action) => action.identifier)
      .sort();
    const swift = readFileSync(
      new URL("../../plugins/ios/PagewellBackgroundAnswers.swift", import.meta.url),
      "utf8",
    );
    const listed = swift.slice(
      swift.indexOf("static let actions"),
      swift.indexOf("let action: String"),
    );
    expect(
      [...listed.matchAll(/"(PAGEWELL_[A-Z0-9_]+)"/g)].map((match) => match[1]).sort(),
    ).toEqual(background);
  });

  it("tells the person when an answer could not be sent, and not when it was", async () => {
    state.store.set(DEVICE_ID_KEY, "dev_1");
    await handleNotificationResponse(credentialResponse("int_ok"));
    expect(state.notices).toHaveLength(0);

    state.submit = async () => {
      throw offline();
    };
    await handleNotificationResponse(credentialResponse("int_offline"));
    expect(state.notices).toHaveLength(1);
    expect(JSON.parse(state.store.get(QUEUE_KEY) ?? "[]")).toHaveLength(1);
  });

  it("queues what the native handler could not send, without a second notice", async () => {
    state.store.set(DEVICE_ID_KEY, "dev_1");
    state.submit = async () => {
      throw offline();
    };
    state.store.set(
      "pagewell.native.answers.v1",
      JSON.stringify([
        {
          actionIdentifier: "PAGEWELL_REPLY",
          userText: " ship it ",
          data: { interactionId: "int_native", actionDigest: DIGEST },
        },
      ]),
    );
    await adoptNativeAnswers();
    expect(JSON.parse(state.store.get(QUEUE_KEY) ?? "[]")).toEqual([
      {
        interactionId: "int_native",
        input: { action: "reply", response: "ship it", actionDigest: DIGEST },
      },
    ]);
    expect(state.store.has("pagewell.native.answers.v1")).toBe(false);
    expect(state.notices).toHaveLength(0);
  });

  it("tells the person when an acknowledgement stays queued", async () => {
    state.pageAckError = offline();
    await handleNotificationResponse({
      actionIdentifier: "PAGEWELL_ACKNOWLEDGE",
      notification: {
        request: {
          content: {
            data: {
              v: 1,
              pageId: "page_1",
              teamId: "team_1",
              groupName: "Platform",
              categoryId: "PAGEWELL_PAGE_V1",
              responseToken: TOKEN,
            },
          },
        },
      },
    } as never);
    expect(state.notices).toHaveLength(1);
  });

  describe("alarms", () => {
    const alarmResponse = (actionIdentifier: string) =>
      ({
        actionIdentifier,
        notification: {
          request: { content: { data: { alarmId: "alm_1", responseToken: TOKEN } } },
        },
      }) as never;

    it("sends a snooze with the token and clears the rings", async () => {
      await handleNotificationResponse(alarmResponse("PAGEWELL_ALARM_SNOOZE_5"));
      expect(state.alarmCalls).toEqual([
        {
          via: "token",
          id: "alm_1",
          body: { token: TOKEN, response: { action: "snooze", minutes: 5 } },
        },
      ]);
      expect(state.dismissed).toEqual(["alm_1"]);
      expect(state.store.has(ALARM_QUEUE_KEY)).toBe(false);
      expect(state.notices).toHaveLength(0);
    });

    it("keeps an offline snooze queued, leaves the rings and says so", async () => {
      state.alarmError = offline();
      await handleNotificationResponse(alarmResponse("PAGEWELL_ALARM_SNOOZE_15"));
      expect(JSON.parse(state.store.get(ALARM_QUEUE_KEY) ?? "[]")).toMatchObject([
        { alarmId: "alm_1", response: { action: "snooze", minutes: 15 }, responseToken: TOKEN },
      ]);
      expect(state.dismissed).toEqual([]);
      expect(state.notices).toHaveLength(1);

      state.alarmError = undefined;
      await flushAlarmResponses();
      expect(state.store.has(ALARM_QUEUE_KEY)).toBe(false);
      expect(state.dismissed).toEqual(["alm_1"]);
      expect(state.notices).toHaveLength(1);
    });

    it("drops an answer the server says is settled, without a notice", async () => {
      state.alarmError = apiError(409);
      state.cookie = undefined;
      await respondToAlarm("alm_1", { action: "dismiss" }, TOKEN);
      expect(state.store.has(ALARM_QUEUE_KEY)).toBe(false);
      expect(state.dismissed).toEqual(["alm_1"]);
      expect(state.notices).toHaveLength(0);
    });

    it("tries the session when the token is spent", async () => {
      state.alarmError = apiError(409);
      await respondToAlarm("alm_1", { action: "dismiss" }, TOKEN);
      expect(state.alarmCalls.map((call) => call.via)).toEqual(["token", "session"]);
    });

    it("does not send a snooze that waited past its window", async () => {
      state.store.set(
        ALARM_QUEUE_KEY,
        JSON.stringify([
          {
            alarmId: "alm_old",
            response: { action: "snooze", minutes: 5 },
            responseToken: TOKEN,
            queuedAt: Date.now() - 3 * 60 * 60_000,
          },
        ]),
      );
      await flushAlarmResponses();
      expect(state.alarmCalls).toEqual([]);
      expect(state.store.has(ALARM_QUEUE_KEY)).toBe(false);
      expect(state.notices).toHaveLength(1);
    });
  });
});
