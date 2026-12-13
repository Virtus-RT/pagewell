/**
 * The docs prose, as data.
 *
 * This module is the single source of truth for everything on `/docs`. Two
 * consumers read it and neither owns any prose of its own:
 *
 * - `src/client/pages/docs/blocks.tsx` renders it as React (browser + the
 *   build-time prerender that puts the same HTML in the initial response).
 * - `src/shared/docs/markdown.ts` serialises it for `/docs.md` and `/agents.md`.
 *
 * Inline formatting inside every string is a tiny markdown subset — `` `code` ``
 * and `[text](href)` — parsed by `./inline.ts` for the React renderer and passed
 * through verbatim by the markdown serialiser. Keeping the source markdown-ish
 * means the two outputs cannot drift, and adding a section is a data edit.
 *
 * Headings are *not* stored here: they come from `./nav.ts` by id, so the
 * sidebar, the in-page headings, and the markdown outline always agree.
 */
import { DATADOG_PAYLOAD_TEMPLATE } from "@pagewell/contracts";
import type { DocItemId, DocSectionId } from "./nav";
import { PAGING_AGENT_PROMPT, PAGING_SKILL_URL } from "./paging-skill";

/** Placeholder webhook URL used throughout the docs samples. */
export const EXAMPLE_ENDPOINT = "https://pagewell.xyz/hooks/whk_your_token";

export interface DocFieldRow {
  name: string;
  type: string;
  detail: string;
}

export interface DocRouteRow {
  method: string;
  path: string;
  detail: string;
}

export type DocTableBlock =
  | { kind: "table"; variant: "field"; caption: string; rows: DocFieldRow[] }
  /** Same shape as `field`, headed "Flag" for CLI options. */
  | { kind: "table"; variant: "flag"; caption: string; rows: DocFieldRow[] }
  | { kind: "table"; variant: "route"; caption: string; rows: DocRouteRow[] };

export type DocBlock =
  | { kind: "p"; text: string }
  /** Callout for a caveat that would get lost in a paragraph. */
  | { kind: "note"; text: string }
  | { kind: "steps"; items: string[] }
  | { kind: "bullets"; items: string[] }
  | { kind: "code"; language: "bash" | "json"; code: string }
  /** A copyable single-line value, rendered as a code block in markdown. */
  | { kind: "copy"; label: string; value: string }
  /** Illustrated gallery of the Live Activity layout styles. */
  | { kind: "stylePreviews"; styles: DocStylePreview[] }
  | DocTableBlock;

export interface DocStylePreview {
  name: string;
  description: string;
  /** Maintainers remove this fallback after adding the native simulator capture. */
  nativeScreenshot?: false;
}

export interface DocSubsection {
  id: DocItemId;
  blocks: DocBlock[];
}

export interface DocSection {
  id: DocSectionId;
  /** Intro paragraph shown above the first subsection. */
  lead: string;
  subsections: DocSubsection[];
}

/** Page title, reused by the HTML `<h1>`, the prerendered `<title>`, and the markdown. */
export const DOCS_TITLE = "Webhooks to iPhone notifications";
export const DOCS_URL = "https://pagewell.xyz/docs";
export const DOCS_MARKDOWN_URL = "https://pagewell.xyz/docs.md";
export const AGENT_OPENAPI_URL = "https://pagewell.xyz/api/agent/openapi.json";

/** The remote MCP server. */
export const MCP_SERVER_URL = "https://pagewell.xyz/mcp";

/** Where people and agents report problems. */
export const ISSUES_URL = "https://github.com/Virtus-RT/pagewell/issues";
export const SUPPORT_EMAIL = "support@pagewell.xyz";

/**
 * "For agents" primer at the top of `/docs.md`, `/agents.md` and `/llms.txt`:
 * what Pagewell is, the fastest way in, limits and where to report problems.
 * Markdown only; the HTML docs start at the quickstart.
 */
export const AGENT_PRIMER: string[] = [
  "Pagewell puts an agent's messages on its person's phone: notifications, approval / yes-no / text-reply prompts you can wait on, Live Activities, web apps that open signed in inside the Pagewell app, and team on-call paging. The person needs the Pagewell app for iPhone or Android and an account at https://pagewell.xyz.",
  "Fastest paths, pick one:",
  "- MCP: add `https://pagewell.xyz/mcp` (Streamable HTTP) to your MCP client; it signs in with OAuth in the browser, no token to paste. Every agent API operation is a tool.",
  '- CLI: `npm install -g pagewell` then `pagewell auth login` (browser device authorization; Node.js 22+), then e.g. `pagewell notify "Deploy finished"` or `pagewell notify ask "Ship it?" --approval --wait`.',
  "- REST: a scoped agent token (`Authorization: Bearer pagewell_…`) against `https://pagewell.xyz/api/agent`, described by the OpenAPI document at https://pagewell.xyz/api/agent/openapi.json. Webhook services (`POST https://pagewell.xyz/hooks/whk_…`) need no token beyond the secret URL.",
  "Pagewell is free: no plans or seat limits. The only limits are 300 requests a minute per service and 1,500 per account.",
  "Human-only (no tool or route can do these): answering prompts, approving web app sign-in, accepting team invites, acknowledging or escalating pages, creating API tokens, and registering devices.",
  `Problems: report a Pagewell bug or request straight to the Pagewell team with the \`feedback_submit\` MCP tool, \`pagewell feedback "<what happened>" --context "<command and error>"\` or \`POST /api/agent/feedback\` (any agent token), with the user's go-ahead. Or open an issue at ${ISSUES_URL} or email ${SUPPORT_EMAIL}. Never include a token or webhook URL.`,
];

export const DOC_CONTENT: DocSection[] = [
  {
    id: "quickstart",
    lead: "Pagewell turns an HTTP request into a source-branded phone notification. Create a service, then POST JSON to its secret webhook URL.",
    subsections: [
      {
        id: "what-pagewell-is",
        blocks: [
          {
            kind: "p",
            text: "Anything that can send an HTTP request can notify your phone: CI jobs, coding agents, cron scripts, monitors. Each service carries its own name, avatar, and tap destination, and Pagewell fills in any field you omit from those service defaults.",
          },
          {
            kind: "p",
            text: "There are two APIs, both authenticated by the same webhook token. The Notification API sends one-shot pushes and optional approval prompts. The Activity API drives a stateful Live Activity on the Lock Screen and in the Dynamic Island.",
          },
          {
            kind: "p",
            text: "The iPhone app also offers a Pagewell widget for the Home Screen (small and medium) and the Lock Screen (circular and rectangular). It shows three counts: unread notifications, prompts waiting for your answer, and whether you are on call now. It never shows notification text, so nothing private appears on a locked screen. Tapping it opens the Inbox, or the on-call screen when you are on call with nothing waiting. The counts refresh whenever you open the app or a push arrives while it is open, and the widget asks you to open the app once they are six hours old.",
          },
        ],
      },
      {
        id: "create-a-service",
        blocks: [
          {
            kind: "steps",
            items: [
              "Sign in at [pagewell.xyz](https://pagewell.xyz).",
              "Register your iPhone or Android phone in the Pagewell app ([pagewell.xyz](https://pagewell.xyz)).",
              "Create a service in the dashboard and give it a title, avatar, and tap URL.",
              "Copy the secret webhook URL it returns.",
            ],
          },
        ],
      },
      {
        id: "webhook-url",
        blocks: [
          {
            kind: "p",
            text: "The plaintext token is shown when the service is created and whenever you rotate it. Treat it as a credential: anyone holding it can notify your devices.",
          },
          { kind: "copy", label: "Webhook URL", value: EXAMPLE_ENDPOINT },
          {
            kind: "p",
            text: 'An unknown or rotated token returns `404` with `{ "ok": false, "error": "Unknown webhook" }`.',
          },
        ],
      },
      {
        id: "first-notification",
        blocks: [
          {
            kind: "p",
            text: "Only `body` is required. Everything else falls back to the service defaults.",
          },
          {
            kind: "code",
            language: "bash",
            code: `curl -X POST ${EXAMPLE_ENDPOINT} \\
  -H 'Content-Type: application/json' \\
  -H 'Idempotency-Key: deploy-184-production' \\
  -d '{
    "body": "Production deployed successfully.",
    "title": "GitHub",
    "imageUrl": "https://github.com/github.png",
    "url": "https://github.com/acme/app/actions"
  }'`,
          },
        ],
      },
      {
        id: "quickstart-response",
        blocks: [
          {
            kind: "code",
            language: "json",
            code: `{
  "ok": true,
  "eventId": "evt_Cxns2IdbF4H0TJYq",
  "delivered": 1
}`,
          },
          {
            kind: "p",
            text: "`eventId` identifies the event in the dashboard activity log and, for interactive notifications, is the handle used to read or cancel the pending response. `delivered` is the number of push requests accepted by Expo, the push service. It is not a delivery receipt: Apple or Google can still reject a push, which Pagewell learns from Expo's receipts a minute or so later, and a phone that is no longer registered is then removed.",
          },
          {
            kind: "note",
            text: "A request with no registered device still succeeds with `delivered: 0` and a `message` field, so an unpaired phone never fails your build. When the push service is unreachable, the answer is `202 Accepted` with `delivered: 0` and a `message`: Pagewell keeps retrying for up to an hour.",
          },
        ],
      },
    ],
  },
  {
    id: "notification-api",
    lead: "One-shot pushes, delivered to every registered iPhone and Android device or to the devices you name. The webhook token in the URL is the only credential.",
    subsections: [
      {
        id: "notification-endpoint",
        blocks: [
          {
            kind: "table",
            variant: "route",
            caption: "Notification API routes",
            rows: [
              { method: "POST", path: "/hooks/:token", detail: "Send a notification." },
              {
                method: "GET",
                path: "/hooks/:token/events/:eventId",
                detail: "Read the state of an interactive response.",
              },
              {
                method: "POST",
                path: "/hooks/:token/events/:eventId/cancel",
                detail: "Withdraw a pending interactive response.",
              },
              {
                method: "POST",
                path: "/hooks/:token/events/:eventId/withdraw",
                detail: "Request removal of a delivered notification.",
              },
            ],
          },
          {
            kind: "p",
            text: "Send `Content-Type: application/json`. An unrecognised token returns `404`; a payload that fails validation returns `400` with an `issues` array describing each field. The same URL also reads what monitoring tools send, with no template: see [Connect a monitoring tool](#oncall-sources).",
          },
        ],
      },
      {
        id: "notification-payload",
        blocks: [
          {
            kind: "table",
            variant: "field",
            caption: "Notification request fields",
            rows: [
              {
                name: "body",
                type: "string, required",
                detail:
                  "Notification message, 1 to 8,000 characters (at most 16 KiB of UTF-8) after trimming. Interactive requests with `response` keep the 2,000-character limit.",
              },
              {
                name: "title",
                type: "string",
                detail: "Sender-name override, up to 80 characters. Defaults to the service title.",
              },
              {
                name: "imageUrl",
                type: "string",
                detail:
                  "Public HTTPS avatar URL, up to 2,048 characters. localhost, .local, loopback, link-local and private IP ranges are rejected.",
              },
              {
                name: "url",
                type: "string",
                detail:
                  "Web URL, universal link, app deep link, or Shortcuts URL opened when the notification is tapped. Up to 2,048 characters.",
              },
              {
                name: "deviceIds",
                type: "string[]",
                detail:
                  "1 to 50 device IDs from the dashboard. Omit to notify every active device.",
              },
              {
                name: "response",
                type: "object",
                detail: "Turns the notification into an approval, yes/no, or text prompt.",
              },
              {
                name: "project",
                type: "string",
                detail:
                  "Project display name, up to 80 characters. Files the notification into that project in the Pagewell app inbox, creating it on first use.",
              },
              {
                name: "summary",
                type: "string",
                detail:
                  "Short digest, up to 500 characters. Replaces the body in the push banner and list previews; the full body stays readable in the app.",
              },
              {
                name: "bodyFormat",
                type: "enum",
                detail:
                  "`text` or `markdown`. Stored metadata describing the body; omitted means `text`.",
              },
              {
                name: "priority",
                type: "enum",
                detail:
                  "`now`, `soon` (the default), or `later`: how loudly the push arrives. See [Priority, updates and pictures](#notification-options). Not combinable with `response` or `oncall`.",
              },
              {
                name: "pictureUrl",
                type: "string",
                detail:
                  "Public HTTPS picture shown inside the notification, up to 2,048 characters (`imageUrl` stays the sender avatar). Your phone downloads it, Pagewell never does. Not combinable with `response` or `oncall`. See [Priority, updates and pictures](#notification-options).",
              },
              {
                name: "key",
                type: "string",
                detail:
                  "Update key, 1 to 200 characters. A later notification with the same `key` from the same service replaces this one on the device and in the inbox. See [Priority, updates and pictures](#notification-options). Not combinable with `response` or `oncall`.",
              },
              {
                name: "appId",
                type: "string",
                detail:
                  "A [web app](https://pagewell.xyz/docs#web-apps) ID (`app_…`) on your account. Tapping opens that app in Pagewell, at `url` when given; `url` must then share the app's origin. Not combinable with `response`.",
              },
            ],
          },
        ],
      },
      {
        id: "notification-options",
        blocks: [
          {
            kind: "p",
            text: "`priority` sets how loudly a plain notification arrives, using the same words as asks. Leave it out, or send `soon`, for an ordinary alert.",
          },
          {
            kind: "table",
            variant: "field",
            caption: "priority values",
            rows: [
              {
                name: "now",
                type: "value",
                detail:
                  "iPhone: a time-sensitive alert with a sound, which can break through Focus (the person can turn Time Sensitive off per app). Android: the heads-up `Messages · urgent` channel, which makes a sound and pops over the screen.",
              },
              {
                name: "soon",
                type: "value",
                detail:
                  "The default, identical to sending no `priority`: an ordinary alert on both platforms.",
              },
              {
                name: "later",
                type: "value",
                detail:
                  "iPhone: a passive notification that lands in Notification Center without lighting the screen or playing a sound. Android: the `Messages · quiet` channel (low importance), which shows in the shade without sound or a heads-up.",
              },
            ],
          },
          {
            kind: "note",
            text: 'There is no critical level for notifications. Critical Alerts, which ring through Silent mode, are reserved for on-call pages and alarms, so `priority: "critical"` is rejected with `400`. On Android the person can change any channel\'s importance in system settings, and Android apps older than this feature fall back to the ordinary Messages channel.',
          },
          {
            kind: "p",
            text: '`key` updates a notification in place. Send "Deploy running" with `key: "deploy-42"`, then "Deploy finished" with the same key: the second replaces the first instead of stacking.',
          },
          {
            kind: "code",
            language: "json",
            code: `{ "title": "Deploys", "body": "Deploy 42 running", "key": "deploy-42" }
{ "title": "Deploys", "body": "Deploy 42 finished", "key": "deploy-42", "priority": "now" }`,
          },
          {
            kind: "bullets",
            items: [
              "On the device: iPhone replaces the delivered notification (the key becomes the APNs collapse ID). Android replaces the tray entry with the same tag. Both only replace a notification that is still showing; one the person already cleared is simply followed by the new one.",
              "In the inbox: the newest notification for a key is the one listed, at the position of its arrival and unread again. Earlier ones with that key are hidden from the inbox but stay in your activity history and can still be fetched by ID. An update that no phone accepts changes nothing, so the earlier notification stays listed.",
              "Scope: a key is scoped to one webhook service, or to one API token for the agent API, so two services can reuse the same key without touching each other. Withdraw the ID returned by the latest send.",
              "Each update is a new request: it counts against the rate limits and gets its own `eventId`.",
            ],
          },
          {
            kind: "p",
            text: "`pictureUrl` puts a picture inside the notification, such as a chart or screenshot. `imageUrl` is unchanged: it is still the small sender avatar.",
          },
          {
            kind: "bullets",
            items: [
              "iPhone: the notification extension downloads the picture and attaches it. JPEG, PNG and GIF up to 5 MB are attached, over HTTPS only, without following redirects, with a 10 second timeout. Long-press or pull down the notification to see it large.",
              "Android: the picture shows as a big picture when the notification is expanded. The same size cap, HTTPS-only rule, and no-redirect rule apply, with a 4 second timeout. A notification with a picture is shown as a big picture instead of a conversation.",
              "If the picture is too large, is another format, is slow, or the person is offline, the notification still arrives, without the picture.",
              "In the app, the notification detail shows the picture above the body. The body itself stays plain text, so a picture is the only remote image a notification can carry.",
              "Pagewell stores only the URL and never downloads the image, so it cannot be used to make Pagewell request an address on your behalf. The sender's server will see the person's phone fetch the image, so use a URL you are happy to serve to them.",
            ],
          },
          {
            kind: "note",
            text: "`key` is not the `Idempotency-Key` header. The header makes a retry of one request safe: the same header and payload return the original result without sending again. `key` is the opposite on purpose: every request with a new payload is delivered, and it takes the place of the previous one. Use `Idempotency-Key` for retries and `key` for a notification whose state changes; you can send both.",
          },
        ],
      },
      {
        id: "notification-projects",
        blocks: [
          {
            kind: "p",
            text: "Send an optional `project` display name to group notifications in the Pagewell app inbox. Project identity is case-insensitive and Unicode-normalized within your account, so `Acme App` and `acme app` are the same project; the first spelling you send becomes the display name. Notifications without a project land in a shared Other bucket.",
          },
          {
            kind: "p",
            text: "Long bodies stay intact in storage and in the app's notification detail, while the push banner and list rows show the `summary` when you provide one, or a bounded preview otherwise. Bodies render as plain text with tappable links; `bodyFormat` is recorded for future rendering and does not change V1 display.",
          },
          {
            kind: "note",
            text: "Accounts hold up to 500 projects. Once the cap is reached, a request naming a new project still delivers — the notification is stored without a project and the response carries an explanatory `message`. Existing project names keep resolving normally.",
          },
        ],
      },
      {
        id: "notification-withdrawal",
        blocks: [
          {
            kind: "p",
            text: "Keep the `eventId` returned when you send a notification, then use it to request removal of that notification from the account's registered devices.",
          },
          {
            kind: "code",
            language: "bash",
            code: `curl -X POST \\
  '${EXAMPLE_ENDPOINT}/events/evt_Cxns2IdbF4H0TJYq/withdraw'`,
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "ok": true,
  "eventId": "evt_Cxns2IdbF4H0TJYq",
  "status": "withdrawn",
  "accepted": 1
}`,
          },
          {
            kind: "note",
            text: "`accepted` means Expo accepted the silent removal command; it does not guarantee that iOS ran it. Background delivery is best effort and may be delayed or skipped, particularly after the user force-quits Pagewell. The same webhook token must own the event. Repeating a completed withdrawal is idempotent and does not send another command.",
          },
        ],
      },
      {
        id: "delivery-signals",
        blocks: [
          {
            kind: "p",
            text: "`delivered` in the send response counts the pushes Expo accepted. To learn what happened next, read the notification's delivery state, or have Pagewell call you. A notification moves through `accepted` (Expo took it), `delivered` (a device reported receiving it), and `opened` (its recipient opened it in the Pagewell app), each with a time.",
          },
          {
            kind: "code",
            language: "bash",
            code: `curl '${EXAMPLE_ENDPOINT}/events/evt_Cxns2IdbF4H0TJYq/delivery'`,
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "ok": true,
  "delivery": {
    "id": "evt_Cxns2IdbF4H0TJYq",
    "state": "opened",
    "acceptedAt": "2026-09-01T12:00:00.000Z",
    "acceptedCount": 2,
    "deliveredCount": 2,
    "firstDeliveredAt": "2026-09-01T12:00:05.000Z",
    "lastDeliveredAt": "2026-09-01T12:00:09.000Z",
    "openedAt": "2026-09-01T12:01:30.000Z",
    "callback": true
  }
}`,
          },
          {
            kind: "p",
            text: "To be called instead of polling, send a `callback` with the notification, or set a default callback on the service (`feedbackCallback` on the services API, `pagewell services update --callback-url`). The `url` must be a public HTTPS address; `token` is sent back as `Authorization: Bearer <token>`, as for prompt callbacks, and is never returned by any read. A request's `callback` wins over the service default.",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "body": "Build finished",
  "callback": { "url": "https://hooks.example.com/pagewell", "token": "a-long-random-secret" }
}`,
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "type": "notification.delivered",
  "eventId": "evt_Cxns2IdbF4H0TJYq",
  "at": "2026-09-01T12:00:05.000Z",
  "deliveredDevices": 1,
  "deviceId": "dev_abc123"
}`,
          },
          {
            kind: "bullets",
            items: [
              "`notification.delivered` is sent once per device that received it. `deviceId` names one of your own devices; the callback never names anyone else's.",
              "`notification.opened` is sent once, the first time the notification is opened from the Pagewell inbox or its detail screen. Opening a notification whose tap goes straight to a link, and marking items read in bulk, do not count.",
              "Callbacks use the prompt-callback delivery: a 10 second timeout, five attempts with backoff, no redirects, and addresses that resolve to private networks are refused.",
              "A `callback` applies to plain notifications only. It cannot be combined with `response` (use `response.callback`), `oncall`, or `recipient`.",
              "On iOS and Android alike, `delivered` follows the delivery receipt for the device, and `opened` follows the app's own read of the notification.",
            ],
          },
          {
            kind: "note",
            text: "Delivery receipts depend on Expo and on the device being online, so `delivered` can lag behind or never arrive for a notification that was shown. Treat it as a signal, not proof.",
          },
        ],
      },
      {
        id: "teammate-notifications",
        blocks: [
          {
            kind: "p",
            text: 'Add `recipient` to a plain notification to send it to one member of a team you belong to, or to every other member, instead of your own devices. `{ "teamId": "team_…" }` reaches the whole team except you; add `"userId"` to name one member.',
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "title": "Deploy",
  "body": "v2.4 is live",
  "recipient": { "teamId": "team_Ab3dEf9h1JkL" }
}`,
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "ok": true,
  "eventId": "tnot_Zk3...",
  "delivered": 2,
  "team": { "id": "team_Ab3dEf9h1JkL", "name": "Platform" },
  "reached": 2
}`,
          },
          {
            kind: "bullets",
            items: [
              "You and the named member must both be current members of the team. A webhook can send for a team when its service's owner is a member, or the service pages one of the team's on-call groups.",
              "It arrives in each member's own inbox and banner as `<your name or service> in <team>`, as an ordinary notification. It never rings like a page and cannot be raised above active.",
              "`reached` counts members whose inbox received it; `delivered` counts pushes Expo accepted for their devices.",
              "It takes no prompt, page, `callback`, `deviceIds`, `appId`, `project`, or `imageUrl`, and you are not told whether teammates received or opened it.",
              "Each team and each sender can start a limited number of these per minute; over it the response is 429 with `Retry-After`.",
              "On the agent API it needs the `teams:write` scope as well as `notifications:send`.",
            ],
          },
        ],
      },
      {
        id: "tap-destinations",
        blocks: [
          {
            kind: "p",
            text: "Set `url` per notification or as the service default. Pagewell opens it only after the recipient explicitly taps the notification; receiving a push does not launch an app or run background automation.",
          },
          {
            kind: "bullets",
            items: [
              "Use an `https://` universal link when the destination app supports one. iOS opens the installed app and otherwise falls back to its website.",
              "Use the destination app's documented custom scheme for app-only routes, such as `your-app://incidents/INC-42`. If no installed app handles the scheme, Pagewell remains open.",
              "Percent-encode names, paths, and query values that contain spaces or reserved characters.",
            ],
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "body": "Incident INC-42 needs attention.",
  "url": "your-app://incidents/INC-42"
}`,
          },
          {
            kind: "p",
            text: "To run a shortcut saved on the recipient's iPhone, use Apple's [Shortcuts URL scheme](https://support.apple.com/guide/shortcuts/run-a-shortcut-from-a-url-apd624386f42/ios). The shortcut name must match exactly. Set `input=text` and provide URL-encoded `text`, or set `input=clipboard` to pass the current clipboard.",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "body": "Production deployed. Tap to run the follow-up.",
  "url": "shortcuts://run-shortcut?name=Deployment%20Follow-up&input=text&text=production%20deployed"
}`,
          },
          {
            kind: "note",
            text: "iOS may require the device to be unlocked, and the shortcut can still show its own permission or confirmation prompts. Pagewell cannot run a shortcut merely because a notification arrived. Unsafe local or executable schemes such as `javascript:`, `data:`, `file:`, `blob:`, and `about:` are rejected.",
          },
        ],
      },
      {
        id: "notification-idempotency",
        blocks: [
          {
            kind: "p",
            text: "Send an optional `Idempotency-Key` header of 1 to 200 characters. Keys are scoped to a single service.",
          },
          {
            kind: "bullets",
            items: [
              "Same key and payload: the original event is returned with `idempotent: true`.",
              "Same key and payload after a failed delivery (`502`), or after a delivery that stopped before sending: Pagewell delivers the same event again.",
              "Same key while the first request is still in flight: `202 Accepted`.",
              "Same key with a different payload: `409 Conflict`.",
              "Blank or over-length key: `400`.",
            ],
          },
        ],
      },
      {
        id: "device-routing",
        blocks: [
          {
            kind: "p",
            text: "By default a request fans out to every active iOS and Android device on the account, most recently seen first.",
          },
          {
            kind: "p",
            text: "Pass a non-empty `deviceIds` array to target specific devices. Copy the stable device IDs from the dashboard. IDs that do not belong to the account return `400 Invalid device selection`; owned but inactive devices in the list are skipped silently.",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "body": "The production deploy needs attention.",
  "deviceIds": ["dev_your_iphone_id"]
}`,
          },
        ],
      },
      {
        id: "rate-limits",
        blocks: [
          {
            kind: "bullets",
            items: [
              "300 requests per minute, per service",
              "1,500 requests per minute, per account",
              "No monthly notification quota and no device limit",
            ],
          },
          {
            kind: "p",
            text: "The per-minute counters use a rolling 60-second window and are shared across notifications, interactive responses, and Live Activity operations. A limited request returns `429` with a `Retry-After: 60` header and `retryAfterSeconds` in the body.",
          },
        ],
      },
      {
        id: "notification-response",
        blocks: [
          {
            kind: "code",
            language: "json",
            code: `{
  "ok": true,
  "eventId": "evt_Cxns2IdbF4H0TJYq",
  "delivered": 1
}`,
          },
          {
            kind: "table",
            variant: "field",
            caption: "Notification status codes",
            rows: [
              { name: "200", type: "ok", detail: "Accepted, or an idempotent replay." },
              { name: "202", type: "ok", detail: "An identical request is still processing." },
              { name: "400", type: "error", detail: "Invalid payload, key, or device selection." },
              { name: "404", type: "error", detail: "Unknown webhook token." },
              { name: "409", type: "error", detail: "Idempotency key reused with a new payload." },
              { name: "429", type: "error", detail: "Rate limit exceeded." },
              { name: "502", type: "error", detail: "Every push target was rejected by Expo." },
            ],
          },
          {
            kind: "p",
            text: "When the recipient has quieted the notification the request still succeeds, and `quiet` says what happened to the push: `muted`, `snoozed` and `digest` mean no push was sent now (`delivered` is 0), `quiet_hours` means it arrived without sound or banner. The notification is stored and in their inbox either way. See [Quiet controls](#quiet).",
          },
          {
            kind: "p",
            text: "Provider errors can embed a device push token, so they are recorded in the dashboard activity log rather than returned to the caller. Use that log to find devices that are no longer registered.",
          },
        ],
      },
      {
        id: "interactive-responses",
        blocks: [
          {
            kind: "p",
            text: "Any notification can carry a fixed response type. Supported types are `approval` (Approve or Deny), `yes_no` (Yes or No), and `text` (a short free-form reply).",
          },
          {
            kind: "note",
            text: "Answering from the Lock Screen needs Face ID or your passcode and opens the app to send the answer. If it can't be sent (no connection, for example), Pagewell keeps it, retries when the app is next open, and tells you with a notification. A prompt sent with a body, files, or links has no Lock Screen buttons and opens in the app.",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "title": "Production deploy",
  "body": "Deploy commit 8e7fc2a?",
  "response": {
    "type": "approval",
    "expiresInSeconds": 900,
    "correlationId": "deploy-184",
    "callback": {
      "url": "https://ci.example.com/pagewell-response",
      "token": "private-callback-token"
    }
  }
}`,
          },
          {
            kind: "table",
            variant: "field",
            caption: "Interactive response fields",
            rows: [
              {
                name: "type",
                type: "string, required",
                detail: "`approval`, `yes_no`, or `text`.",
              },
              {
                name: "expiresInSeconds",
                type: "integer",
                detail: "30 to 86,400. Defaults to 900.",
              },
              {
                name: "correlationId",
                type: "string",
                detail: "Your own identifier, up to 100 characters. Echoed back on the callback.",
              },
              {
                name: "callback.url",
                type: "string",
                detail: "Public HTTPS URL that receives the answer.",
              },
              {
                name: "callback.token",
                type: "string",
                detail:
                  "16 to 512 characters, sent back as a bearer token so you can verify Pagewell.",
              },
            ],
          },
          {
            kind: "p",
            text: "The response body gains a `response` object alongside the usual fields:",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "ok": true,
  "eventId": "evt_Cxns2IdbF4H0TJYq",
  "delivered": 1,
  "response": { "status": "pending", "expiresAt": "2026-07-25T18:19:04.000Z" }
}`,
          },
        ],
      },
      {
        id: "response-status",
        blocks: [
          {
            kind: "p",
            text: "Poll the event with the `eventId` from the send response, or withdraw it while it is still pending.",
          },
          {
            kind: "code",
            language: "bash",
            code: `curl ${EXAMPLE_ENDPOINT}/events/evt_Cxns2IdbF4H0TJYq

curl -X POST ${EXAMPLE_ENDPOINT}/events/evt_Cxns2IdbF4H0TJYq/cancel`,
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "ok": true,
  "event": {
    "id": "evt_Cxns2IdbF4H0TJYq",
    "response": {
      "status": "approved",
      "action": "approve",
      "text": null,
      "correlationId": "deploy-184",
      "respondedAt": "2026-07-25T18:06:52.000Z",
      "expiresAt": "2026-07-25T18:19:04.000Z"
    }
  }
}`,
          },
          {
            kind: "bullets",
            items: [
              "`status` is one of `pending`, `approved`, `denied`, `yes`, `no`, `replied`, `expired`, or `canceled`.",
              "For `text` prompts, `action` becomes `reply` and `text` holds the answer. For the other types `action` holds the chosen option and `text` is `null`.",
              "Reading a pending request after `expiresAt` settles it as `expired`.",
              "Cancel returns `404` if the response is not pending, and events belonging to another service are never visible.",
            ],
          },
        ],
      },
      {
        id: "response-callbacks",
        blocks: [
          {
            kind: "p",
            text: "When a callback is configured, Pagewell POSTs the answer to your URL with `Authorization: Bearer <callback.token>`, `Content-Type: application/json`, and a `Pagewell-Callbacks/1` user agent. Redirects are not followed and the request times out after 10 seconds.",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "type": "notification.response",
  "eventId": "evt_Cxns2IdbF4H0TJYq",
  "correlationId": "deploy-184",
  "kind": "approval",
  "status": "approved",
  "action": "approve",
  "text": null,
  "respondedAt": "2026-07-25T18:06:52.000Z"
}`,
          },
          {
            kind: "p",
            text: "`kind` is `approval`, `yes_no`, or `reply` — a `text` request arrives as `reply`.",
          },
          {
            kind: "p",
            text: "Any response outside the 2xx range is a failure. Pagewell makes up to five attempts: once immediately, then after 30 seconds, 2 minutes, 10 minutes, and 1 hour. After the last attempt the callback is marked failed and is not retried, so treat the callback as at-least-once and key your handler on `eventId`.",
          },
          {
            kind: "note",
            text: "Callbacks fire only when someone actually answers. Prompts that expire or are canceled never call back — poll the event route if you need to observe those outcomes.",
          },
        ],
      },
    ],
  },
  {
    id: "activity-api",
    lead: "A Live Activity is a stateful card on the Lock Screen and in the Dynamic Island. Start one, push partial updates as work progresses, then end it. Same webhook token, nested routes. On Android the same activity shows as a Live Update (Android 16 and later) or an ongoing progress notification.",
    subsections: [
      {
        id: "activity-start",
        blocks: [
          {
            kind: "table",
            variant: "route",
            caption: "Activity API routes",
            rows: [
              {
                method: "POST",
                path: "/hooks/:token/live-activities",
                detail: "Start an activity. Returns 201.",
              },
              {
                method: "GET",
                path: "/hooks/:token/live-activities/:id",
                detail: "Read the current state.",
              },
              {
                method: "PATCH",
                path: "/hooks/:token/live-activities/:id",
                detail: "Apply a partial update.",
              },
              {
                method: "POST",
                path: "/hooks/:token/live-activities/:id/end",
                detail: "Settle and dismiss the activity.",
              },
            ],
          },
          { kind: "p", text: "Only `title` and `status` are required." },
          {
            kind: "code",
            language: "bash",
            code: `curl -X POST ${EXAMPLE_ENDPOINT}/live-activities \\
  -H 'Content-Type: application/json' \\
  -H 'Idempotency-Key: deploy-184-start' \\
  -d '{
    "title": "Deploy #184",
    "status": "Building",
    "progress": 0,
    "symbol": "build",
    "accentColor": "#FF9F0A"
  }'`,
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "ok": true,
  "activityId": "act_9Rk2wQpLm4Tz",
  "sequence": 0,
  "status": "active",
  "accepted": 1,
  "failed": 0,
  "state": { "title": "Deploy #184", "status": "Building", "progress": 0, "symbol": "build" },
  "expiresAt": "2026-07-26T02:04:11.000Z",
  "staleAt": "2026-07-25T22:04:11.000Z",
  "endedAt": null
}`,
          },
          {
            kind: "p",
            text: "Use `activityId` in the update and end routes. If you pass your own `key` when starting, that value works in the URL too, so a script can address its activity without storing the generated ID. `Idempotency-Key` works on all three write routes and is scoped to the service: a replay returns `idempotent: true`, and reusing a key with a different payload returns `409`.",
          },
          {
            kind: "note",
            text: "Live Activities need a device running a Pagewell build that has registered a push-to-start token. If no device qualifies, the start still returns `201` with `accepted: 0` and an explanatory `message`.",
          },
        ],
      },
      {
        id: "activity-update",
        blocks: [
          {
            kind: "p",
            text: "`PATCH` merges into the current state, so send only what changed. At least one field other than `ifSequence` is required. Each accepted update increments `sequence`.",
          },
          {
            kind: "code",
            language: "bash",
            code: `curl -X PATCH ${EXAMPLE_ENDPOINT}/live-activities/act_9Rk2wQpLm4Tz \\
  -H 'Content-Type: application/json' \\
  -d '{ "status": "Testing", "progress": 0.6, "accentColor": "#64D2FF" }'`,
          },
          {
            kind: "bullets",
            items: [
              "Pass `null` for `detail` or `progress` to clear the field.",
              "Pass `ifSequence` to make the write conditional. A mismatch returns `409 Sequence conflict` along with the current state so you can reconcile.",
              "Updating an activity that has already ended or expired returns `409 Live Activity is already terminal`.",
            ],
          },
        ],
      },
      {
        id: "activity-end",
        blocks: [
          {
            kind: "code",
            language: "bash",
            code: `curl -X POST ${EXAMPLE_ENDPOINT}/live-activities/act_9Rk2wQpLm4Tz/end \\
  -H 'Content-Type: application/json' \\
  -d '{ "status": "Deployed", "progress": 1, "symbol": "success" }'`,
          },
          {
            kind: "p",
            text: "The body is optional. `dismissAfterSeconds` (0 to 14,400, default 0) controls how long the finished card lingers on the Lock Screen before iOS removes it.",
          },
          {
            kind: "note",
            text: '`status` and `symbol` have defaults on this route, so omitting them overwrites the live values with `"Complete"` and `success`. Send them explicitly if you want the final card to read differently.',
          },
        ],
      },
      {
        id: "activity-fields",
        blocks: [
          {
            kind: "table",
            variant: "field",
            caption: "Live Activity fields",
            rows: [
              {
                name: "title",
                type: "string, required",
                detail: "Up to 80 characters. Required on start, optional on updates.",
              },
              { name: "status", type: "string, required", detail: "Short state line, up to 60." },
              { name: "detail", type: "string", detail: "Secondary line, up to 240. Nullable." },
              { name: "progress", type: "number", detail: "0 to 1 inclusive. Nullable." },
              {
                name: "symbol",
                type: "enum",
                detail:
                  "`terminal`, `code`, `build`, `success`, or `warning`. Defaults to `terminal`.",
              },
              {
                name: "accentColor",
                type: "string",
                detail: "Six-digit hex, `#RRGGBB`. Defaults to `#EB5E42`.",
              },
              {
                name: "style",
                type: "enum",
                detail:
                  "`standard`, `ring`, `hero`, `terminal`, or `steps`. Defaults to `standard` and selects the widget layout. Updates can switch it mid-flight. App builds that predate a style fall back to the standard layout.",
              },
              {
                name: "privacyMode",
                type: "enum",
                detail:
                  "`standard` or `private`. Private replaces the start alert text with a generic line so the title and status stay off a locked screen.",
              },
              {
                name: "key",
                type: "string, start only",
                detail:
                  "Your own alias, up to 100 characters, usable in place of the activity ID. A key becomes reusable once its activity ends.",
              },
              {
                name: "replace",
                type: "boolean, start only",
                detail:
                  "End any Live Activity occupying a target device, and any of your own still holding the same `key`, before starting. Defaults to `false`. The response reports the displaced count as `replaced`.",
              },
              {
                name: "deviceIds",
                type: "string[]",
                detail: "1 to 50 device IDs. Omit to target every capable device.",
              },
            ],
          },
          {
            kind: "p",
            text: "The five progress layouts and four interactive approval layouts, captured from the iOS simulator with the same state:",
          },
          {
            kind: "stylePreviews",
            styles: [
              {
                name: "standard",
                description:
                  "Icon, title over status, trailing percent, linear progress bar. The default.",
              },
              {
                name: "ring",
                description:
                  "A determinate capacity gauge with the percent centered; no linear bar.",
              },
              {
                name: "hero",
                description:
                  "Status becomes the headline and the bar runs edge to edge along the bottom of the card.",
                nativeScreenshot: false,
              },
              {
                name: "terminal",
                description:
                  "Monospaced prompt treatment: the status lowercased behind a prompt glyph, the detail as a comment line.",
              },
              {
                name: "steps",
                description: "Progress quantized into five stage pips — phases, not percent.",
              },
              {
                name: "approval",
                description:
                  "The default interactive layout with a clear prompt and balanced approve/deny actions.",
              },
              {
                name: "shell",
                description:
                  "A terminal-native approval prompt with command-line copy and compact green actions.",
              },
              {
                name: "verdict",
                description:
                  "A centered system-dialog treatment with a divider and high-contrast blue primary action.",
              },
              {
                name: "signal",
                description:
                  "A guarded-action card with restrained security framing and green/red decisions.",
              },
            ],
          },
        ],
      },
      {
        id: "activity-lifetime",
        blocks: [
          {
            kind: "p",
            text: "`expiresInSeconds` accepts 60 to 28,800 and defaults to 28,800 — eight hours. Once an activity passes its expiry it is marked `expired` and stops accepting updates.",
          },
          {
            kind: "p",
            text: "`staleAfterSeconds` accepts 0 to 28,800 and defaults to 14,400 — four hours. Past that deadline iOS treats the content as possibly out of date, but the card stays visible and updateable. Every update rolls the deadline forward from now, clamped to the expiry. An update that omits `staleAfterSeconds` reuses the previous window.",
          },
        ],
      },
      {
        id: "activity-conflicts",
        blocks: [
          {
            kind: "p",
            text: "A device can host one Pagewell Live Activity at a time. Starting another while one is still live on a target device returns `409`:",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "ok": false,
  "error": "A Live Activity is already active on a target device",
  "code": "ACTIVE_ACTIVITY_CONFLICT",
  "activityId": "act_9Rk2wQpLm4Tz"
}`,
          },
          {
            kind: "p",
            text: "The `activityId` is included only when the blocking activity belongs to the same service, so you can update it instead of starting over. Branch on `code` rather than the message text.",
          },
          {
            kind: "p",
            text: "To take the slot instead, pass `replace: true` in the start payload. Pagewell silently ends whatever occupies each target device — the old card is dismissed immediately, showing its last state — and then starts your activity. The success response reports how many activities were displaced as `replaced`; with nothing to displace the start behaves normally and `replaced` is `0`.",
          },
          {
            kind: "p",
            text: "`replace` also displaces activities started by your other services or API tokens, so a stale card from another integration cannot deadlock a device, though a foreign `activityId` is never disclosed. When the start carries a `key`, your live activity holding that key is ended everywhere — even on devices the start does not target — so the key always transfers to the new run. The implicit ends do not count against your notification rate limit. Combined with reusable keys this makes `key` plus `replace: true` a fixed-key restart you can send on every run.",
          },
        ],
      },
      {
        id: "activity-alerts",
        blocks: [
          {
            kind: "p",
            text: "A start carries an alert, so it may notify the user like a normal notification. Updates and ends carry no alert and are silent. Pagewell sends every Live Activity push at high APNs priority, which affects delivery speed only, not sound or haptics.",
          },
          {
            kind: "p",
            text: "Live Activity operations count against the same per-minute limits as notifications, so a chatty progress loop consumes the same budget. Throttle to meaningful state changes.",
          },
          {
            kind: "note",
            text: "iOS also budgets push-to-start deliveries per app. Rapid successive starts to the same device can be silently suppressed: the start still reports `accepted`, but the device never registers an update token, so every later update and end fails with `MissingUpdateToken`. Space fresh starts out by a minute or so — or keep one activity alive and update it, which is cheaper and never hits the budget.",
          },
        ],
      },
    ],
  },
  {
    id: "cli",
    lead: "`pagewell` wraps the agent API for terminals, scripts, and coding agents: one-shot notifications, questions with answers you can wait on, and Live Activities — no webhook URL required. It needs Node.js 22 or newer.",
    subsections: [
      {
        id: "cli-install",
        blocks: [
          {
            kind: "p",
            text: "Install it globally with `npm install -g pagewell` (pin a version, e.g. `pagewell@0.10.0`, in scripts and CI). Signing in uses a browser device-authorization flow — no tokens on the command line, ever.",
          },
          {
            kind: "code",
            language: "bash",
            code: "npm install -g pagewell\npagewell auth login",
          },
          {
            kind: "steps",
            items: [
              "The CLI prints a short code and opens [pagewell.xyz](https://pagewell.xyz) in your browser.",
              "Sign in and approve the requested scopes; every scope is shown before you approve.",
              "Credentials are written to an OS config file with mode `0600`, and the CLI polls until the approval lands.",
            ],
          },
          {
            kind: "p",
            text: "Each login appears under your dashboard's Agents page as an agent connection, with its scopes, creation date, and last use. Revoking it there signs that agent out immediately. `pagewell auth status` shows the active connection; `pagewell auth logout` revokes and removes local credentials.",
          },
          {
            kind: "p",
            text: "Use repeatable `--scope` flags to narrow access, `--client-name` to label the connection, and `--expires-in` (default `90d`) to bound its lifetime. For CI or self-hosted setups, `PAGEWELL_TOKEN` and `PAGEWELL_API_URL` (or legacy `PAGEWELL_TOKEN` and `PAGEWELL_API_URL`) environment variables override the config file.",
          },
        ],
      },
      {
        id: "cli-permissions",
        blocks: [
          {
            kind: "p",
            text: "Route permission requests from Claude Code, Codex, OpenCode V1, and OpenCode V2 to Pagewell with one setup command. Only an explicit phone approval grants a request, and it grants it once. Denial, timeout, malformed input, authentication failure, network failure, and no-device delivery deny.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell permissions setup all
pagewell permissions doctor`,
          },
          {
            kind: "p",
            text: "The default pagewell login includes the required `notifications:send`, `interactions:create`, and `interactions:read` scopes. A narrowed login must retain all three; setup and `doctor` report missing scopes before hooks are installed.",
          },
          {
            kind: "p",
            text: "Use `permissions setup claude`, `permissions setup codex`, or `permissions setup opencode` for one integration. After Codex setup, review and trust the hook through `/hooks`. OpenCode setup installs both a V1 plugin connector and the V2 background connector on macOS. `pagewell permissions uninstall all` removes only Pagewell-owned hooks and services.",
          },
          {
            kind: "p",
            text: "Phone prompts contain only the agent name, permission or tool name, project directory basename, and resource count. Raw commands, patches, prompts, file contents, URLs, environment variables, transcript paths, and absolute paths are not sent to Pagewell.",
          },
        ],
      },
      {
        id: "cli-service",
        blocks: [
          {
            kind: "p",
            text: "`pagewell services create` creates a persistent webhook endpoint for another tool or workflow. Its title, image, and tap URL become defaults, so the sender only needs to POST a `body`. The command prints the credential-bearing `webhookUrl` in its JSON response.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell services create \\
  --title "Release bot" \\
  --image https://example.com/bot.png \\
  --url https://ci.example.com/releases`,
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "service": {
    "id": "svc_...",
    "title": "Release bot",
    "imageUrl": "https://example.com/bot.png"
  },
  "webhookUrl": "https://pagewell.xyz/hooks/whk_..."
}`,
          },
          {
            kind: "p",
            text: "Use `--stdin` to provide the same fields as JSON. `services list` lists existing services without emitting their webhook credentials. Creation requires `services:write`; if your CLI login predates that scope, sign in again and approve the updated permissions.",
          },
          {
            kind: "note",
            text: "Treat `webhookUrl` as a secret. Anyone who has it can send notifications through that service.",
          },
        ],
      },
      {
        id: "cli-notify",
        blocks: [
          {
            kind: "p",
            text: "`pagewell notify <body>` sends a one-shot push to every active iPhone and Android device on your account. Appearance is per call — the title acts as the sender name, and messages with the same title thread together like a service.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell notify "Build 48 passed" \\
  --title "CI" \\
  --image https://github.com/github.png \\
  --url https://ci.example.com/builds/48`,
          },
          {
            kind: "table",
            variant: "flag",
            caption: "notify flags",
            rows: [
              { name: "--title", type: "string", detail: "Sender name. Defaults to `Pagewell`." },
              {
                name: "--image",
                type: "url",
                detail: "Public HTTPS avatar, same rules as the webhook `imageUrl`.",
              },
              {
                name: "--url",
                type: "url",
                detail: "Web URL, app deep link, or Shortcuts URL opened when tapped.",
              },
              {
                name: "--device",
                type: "id, repeatable",
                detail: "Target specific devices.",
              },
              {
                name: "--project",
                type: "string",
                detail: "File the notification into a named project in the Pagewell app inbox.",
              },
              {
                name: "--summary",
                type: "string",
                detail:
                  "Short push/preview text for a long body. Bodies can hold up to 8,000 characters.",
              },
              {
                name: "--markdown",
                type: "boolean",
                detail:
                  "Record the body as Markdown (same as `--body-format markdown`); V1 renders plain text.",
              },
              {
                name: "--priority",
                type: "now | soon | later",
                detail:
                  "How loudly the push arrives; `soon` is the default. Not for `--oncall` pages or `notify ask`.",
              },
              {
                name: "--picture",
                type: "url",
                detail:
                  "Public HTTPS picture shown inside the notification (`--image` stays the avatar). The phone downloads it; JPEG, PNG or GIF up to 5 MB.",
              },
              {
                name: "--key",
                type: "string",
                detail:
                  "Update key: a later notify with the same key replaces this notification on your phones and in the inbox. Not `--idempotency-key`, which only deduplicates retries.",
              },
              {
                name: "--app",
                type: "app id",
                detail:
                  "Open this [web app](https://pagewell.xyz/docs#web-apps) in Pagewell when tapped; `--url` must stay on its origin.",
              },
              {
                name: "--idempotency-key",
                type: "string",
                detail: "Safe retries: replays return the original result without a second push.",
              },
              {
                name: "--stdin",
                type: "boolean",
                detail: "Merge a JSON object from stdin under the explicit flags.",
              },
            ],
          },
          {
            kind: "note",
            text: "Sends from one connection share the webhook per-minute budgets — the requester counts like a service, the account window spans everything.",
          },
        ],
      },
      {
        id: "cli-ask",
        blocks: [
          {
            kind: "p",
            text: "`pagewell notify ask <prompt>` sends a push that elicits an answer. Pass exactly one response type: `--approval` (Approve/Deny), `--yes-no` (Yes/No), or `--text` (a short typed reply). The appearance flags from `notify` all apply.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell notify ask "Deploy 8e7fc2a to production?" \\
  --approval --title "Deploybot" --wait --timeout 15m`,
          },
          {
            kind: "p",
            text: "Add `--live-activity` to an approval or yes/no request to put its buttons on the Lock Screen and expanded Dynamic Island. `--style` selects `approval`, `shell`, `verdict`, or `signal`. `--primary-label` and `--secondary-label` customize visible verbs such as Send/Deny or Push/Cancel while the returned action remains canonical. Interactive Live Activity prompts are limited to 240 characters, action labels are 1 to 24 characters, requests require iOS 17+, expire within eight hours, and don't support text replies, images, or URLs.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell notify ask "Send the prepared release email?" \\
  --approval --live-activity --style signal \\
  --primary-label Send --secondary-label Deny \\
  --wait --timeout 15m`,
          },
          {
            kind: "p",
            text: "`--wait` blocks until the answer arrives or the timeout passes. `--poll` waits at most 20 seconds to catch an instant answer, for the case where someone is already looking at their phone. A timed-out poll or wait does not end the prompt — it stays answerable until it expires (default 15 minutes, `--expires-in` to change), and `pagewell interaction wait <id>` resumes waiting any time.",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "interaction": {
    "id": "int_7MFuml-SqoUmpPLo",
    "kind": "reply",
    "status": "replied",
    "response": "ship it",
    "respondedAt": "2026-07-26T11:54:17.927Z"
  },
  "accepted": 1,
  "timedOut": false
}`,
          },
        ],
      },
      {
        id: "cli-activity",
        blocks: [
          {
            kind: "p",
            text: "The `activity` commands drive the Activity API end to end. Address an activity by the returned ID or by your own `--key`, and pick a layout with `--style`.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell activity start --key deploy --replace --style ring \\
  --title "Deploy #184" --status "Building" --progress 0.1

pagewell activity update deploy --status "Testing" --progress 0.6 --if-sequence 0

pagewell activity end deploy --status "Shipped" --progress 1 --dismiss-after 45s`,
          },
          {
            kind: "bullets",
            items: [
              "`--replace` takes the device slot and the key, ending whatever blocks them, so a fixed-key start works on every run.",
              "`--if-sequence` rejects stale writes: the update only applies if the activity is still at that sequence.",
              "`--style` selects `standard`, `ring`, `hero`, `terminal`, or `steps`, and can change mid-flight on `update`.",
              "`activity get <id|key>` reads current state; `activity list` shows recent activities.",
            ],
          },
        ],
      },
      {
        id: "cli-scripting",
        blocks: [
          {
            kind: "p",
            text: "Every successful command prints exactly one JSON object to stdout (`apps` commands print readable lines unless you pass `--json`); diagnostics go to stderr. Exit codes make answers branchable without parsing:",
          },
          {
            kind: "bullets",
            items: [
              "`0` — success, approved, yes, or replied",
              "`4` — timed out, canceled, or expired",
              "`5` — denied or no",
              "`7` — no device accepted the push",
              "`1` API error · `2` usage error · `3` authentication or scope error · `6` network error",
            ],
          },
          {
            kind: "code",
            language: "bash",
            code: `if pagewell notify ask "Deploy to production?" --approval --wait --timeout 10m; then
  ./deploy.sh && pagewell notify "Deployed" --title "Deploybot"
else
  echo "Not approved" >&2
fi`,
          },
        ],
      },
    ],
  },
  {
    id: "web-apps",
    lead: "Open any HTTPS site you control full-screen in the Pagewell iPhone app. Pagewell hands the page a short-lived signed Pagewell pass, so your site can identify the viewer without building its own login.",
    subsections: [
      {
        id: "apps-register",
        blocks: [
          {
            kind: "p",
            text: "Register an app with `pagewell apps create`. Registering the same URL again updates its name, icon, or project. Apps appear in the Pagewell iPhone app, which asks you to approve sign-in the first time one opens; you can revoke that approval or choose whether your name and email are shared at any time.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell apps create --name "Ops dashboard" \
  --url https://ops.example.com --icon https://ops.example.com/icon.png

pagewell apps list
pagewell apps remove app_...`,
          },
          {
            kind: "p",
            text: "Launch URLs must use HTTPS; plain HTTP is accepted only for `localhost` development servers. Accounts hold up to 100 apps. Agent tokens need the `apps:read` and `apps:write` scopes; sign in again if your login predates them.",
          },
        ],
      },
      {
        id: "apps-verify",
        blocks: [
          {
            kind: "steps",
            items: [
              "Inside the Pagewell app, your page calls `await window.pagewell.getToken()`, which resolves to a pass string. `window.pagewell` exists only in Pagewell; `window.pagewell.close()` returns to the app.",
              "The page sends the pass to your server, which verifies it as an ES256 JWT against [the Pagewell JWKS](https://pagewell.xyz/.well-known/jwks.json) — for example with `jwtVerify` from `jose`.",
              "Require issuer `https://pagewell.xyz` (passes keep this issuer after the move to pagewell.xyz), audience equal to your app's origin, `typ` `pagewell-pass+jwt`, and algorithm `ES256`, then start your own session.",
            ],
          },
          {
            kind: "table",
            variant: "field",
            caption: "Pagewell pass claims",
            rows: [
              {
                name: "sub",
                type: "string",
                detail:
                  "Stable user ID for your origin (`hk_…`). It differs for every other origin, so apps cannot correlate users.",
              },
              {
                name: "aud",
                type: "string",
                detail: "Your app's origin, e.g. `https://app.example.com`.",
              },
              {
                name: "iat / exp",
                type: "number",
                detail: "Passes expire two minutes after issue.",
              },
              {
                name: "jti",
                type: "string",
                detail: "Unique per pass; reject reused values to block replay.",
              },
              {
                name: "app_id",
                type: "string",
                detail: "The Pagewell app ID the pass was issued for.",
              },
              {
                name: "name / email",
                type: "string",
                detail:
                  "Present only when the owner shares them. Name is shared by default; email is not.",
              },
              {
                name: "team_id / team_role",
                type: "string",
                detail:
                  "Present for [team apps](#teams-apps): the viewer's team and their current role (`owner`, `admin`, or `member`).",
              },
            ],
          },
          {
            kind: "note",
            text: "Never trust a pass you have not verified, and never treat it as a long-lived credential: verify once, then rely on your own session.",
          },
        ],
      },
      {
        id: "apps-notify",
        blocks: [
          {
            kind: "p",
            text: "Pass `appId` on a webhook (or `--app` to `pagewell notify`) to open the app when the notification is tapped. Add `url` to deep-link within it; it must share the app's origin.",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "body": "Nightly report is ready",
  "appId": "app_...",
  "url": "https://ops.example.com/reports/latest"
}`,
          },
        ],
      },
    ],
  },
  {
    id: "teams",
    lead: "A team shares web apps and on-call groups between Pagewell accounts. Teams are free, with any number of members. Everyone keeps their own phone, inbox, and sign-in decisions; the team only decides what is shared.",
    subsections: [
      {
        id: "teams-roles",
        blocks: [
          {
            kind: "p",
            text: "Create a team in the dashboard or with `pagewell teams create`. You become its owner. Each member has one role:",
          },
          {
            kind: "table",
            variant: "field",
            caption: "Team roles",
            rows: [
              {
                name: "owner",
                type: "one per team",
                detail:
                  "Everything an admin can do, plus deleting the team and transferring ownership. The owner must transfer ownership before leaving.",
              },
              {
                name: "admin",
                type: "role",
                detail:
                  "Renames the team, invites and removes members, changes roles, removes any team app, and creates and edits on-call groups.",
              },
              {
                name: "member",
                type: "role",
                detail:
                  "Uses and adds team apps, raises and acknowledges pages, and schedules overrides for themselves.",
              },
            ],
          },
          {
            kind: "p",
            text: "Transferring ownership (setting someone's role to `owner`) makes the previous owner an admin. Removing a member takes effect immediately: they stop receiving Pagewell passes for the team's apps and leave every rotation. Services of theirs that page the team's on-call groups pass to the team owner, so alerts keep arriving.",
          },
        ],
      },
      {
        id: "teams-invites",
        blocks: [
          {
            kind: "p",
            text: "Owners and admins create invite links. Each link joins one person, expires after seven days, and can be revoked. Add an email to also push the invite to an existing Pagewell user with that address.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell teams invite team_... --email teammate@example.com --role member
# { "invite": { ... }, "code": "…", "url": "https://pagewell.xyz/join/…" }`,
          },
          {
            kind: "p",
            text: "Opening the link shows the team, who invited you, and the role. Joining requires signing in: agents can create invites but never accept them.",
          },
        ],
      },
      {
        id: "teams-apps",
        blocks: [
          {
            kind: "p",
            text: "Any member can add a [web app](#web-apps) to a team, or move one of their own apps into it with `pagewell apps share app_... --team team_...` (`--personal` moves it back). The other members are notified and see the app next to their own.",
          },
          {
            kind: "bullets",
            items: [
              "Every member approves sign-in and chooses whether their name and email are shared for themselves; nobody approves on someone else's behalf.",
              "Passes for team apps carry the usual pairwise `sub` plus `team_id` and `team_role`, checked at issue time, so your site can authorize by team.",
              "The person who added an app, and team admins, can rename or remove it. Deleting a team returns its apps to the people who added them.",
            ],
          },
        ],
      },
    ],
  },
  {
    id: "oncall",
    lead: "On-call groups page whoever is on call right now, then escalate until someone takes it. Pages arrive with an alarm sound and Acknowledge and Escalate actions on the Lock Screen, and keep ringing until someone acknowledges. On Android a page rings on its own alarm-sound channel and opens full-screen over the lock screen.",
    subsections: [
      {
        id: "oncall-agent-skill",
        blocks: [
          {
            kind: "p",
            text: "Hand your coding agent our standalone skill file at [pagewell.xyz/paging.md](https://pagewell.xyz/paging.md) and it will wire free iOS Critical Alert paging straight into your app. It is a plain Markdown `SKILL.md` that works with Claude Code, Codex, OpenCode, and any other agent.",
          },
          {
            kind: "copy",
            label: "Prompt for your coding agent",
            value: PAGING_AGENT_PROMPT,
          },
          {
            kind: "copy",
            label: "Skill URL",
            value: PAGING_SKILL_URL,
          },
          {
            kind: "steps",
            items: [
              "Checks your existing teams, on-call rotation, and Critical Alerts readiness via MCP or `pagewell`.",
              "Creates a paging webhook source wired to your on-call group and stores the URL in `PAGEWELL_PAGING_WEBHOOK_URL` (never hardcoded or committed).",
              "Adds a zero-dependency TypeScript or Python helper with a 5-second timeout, production-only guard, `dedupKey` repeat merging, and `action: resolve` auto-recovery.",
              "Wires `high` urgency only for real outages (sustained 5xx spikes, failed health checks, database unreachable, payment errors) and skips noisy 4xx traffic.",
              "Verifies delivery with a quiet `low` urgency smoke test and immediate recovery, plus a personal Ring me test on your own phone.",
            ],
          },
          {
            kind: "code",
            language: "bash",
            code: `# Fetch or save as a local agent skill directly
curl -fsSL https://pagewell.xyz/paging.md -o .agents/skills/pagewell-critical-alerts/SKILL.md`,
          },
        ],
      },
      {
        id: "oncall-rotations",
        blocks: [
          {
            kind: "p",
            text: "Team owners and admins create on-call groups. A rotation is an ordered list of team members who hand off daily or weekly at a local time in an IANA time zone. Handoffs follow the local clock across daylight-saving changes, so a 09:00 handoff stays at 09:00.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell oncall create --team team_... --name Primary \\
  --members user_a,user_b,user_c --period weekly \\
  --handoff 09:00 --timezone America/New_York`,
          },
          {
            kind: "p",
            text: "Without `startsAt`, the first member is on call from the latest handoff. Overrides put someone on call for a window (covering a shift, a holiday) and replace the rotation while they last; any member can schedule one for themselves. Each group lists its current shift and the next few.",
          },
        ],
      },
      {
        id: "oncall-paging",
        blocks: [
          {
            kind: "p",
            text: "A page goes first to the person on call. If nobody is on call, the whole group is paged. The group's escalation policy then pages more people, level by level, until someone acknowledges.",
          },
          {
            kind: "p",
            text: "The default policy pages the next person in the rotation after 5 minutes, then the whole group 10 minutes later. Pages with the same `dedupKey` merge into the open page (its `repeatCount` grows) instead of paging again.",
          },
          {
            kind: "p",
            text: "Each page has an `urgency`. `high` (the default) rings until someone acknowledges and follows the escalation policy. `low` sends one ordinary alert (default sound, never critical) to whoever is on call, with no repeats and no escalation; if a person escalates it, it becomes `high` and rings from there. Use `low` for things that can wait until morning.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell page ocg_... "API error rate above 20%" \\
  --body "5xx since 14:02" --dedup-key api-5xx

# Can wait until morning: one quiet alert, no ringing or escalation
pagewell page ocg_... "Cert expires in 20 days" --urgency low`,
          },
        ],
      },
      {
        id: "oncall-escalation",
        blocks: [
          {
            kind: "p",
            text: "An escalation policy is a list of levels. Level 0 is always whoever is on call (or the whole group when nobody is). Each entry in `escalation` adds the next level, up to 5, and says how long the level before it has to acknowledge:",
          },
          {
            kind: "table",
            variant: "field",
            caption: "Escalation levels",
            rows: [
              {
                name: "afterMinutes",
                type: "integer",
                detail:
                  "The previous level's acknowledgement timeout, 1 to 1440: how long it rings before this level starts.",
              },
              {
                name: "target",
                type: "next | oncall | people | group | team",
                detail:
                  "`next`: the next person in the rotation. `oncall`: whoever is on call in this group, or in `groupId`. `people`: everyone in `userIds` at once. `group`: every member of the group. `team`: every member of the team.",
              },
              {
                name: "userIds",
                type: "string[]",
                detail: "Required for `people`: 1 to 20 team members.",
              },
              {
                name: "groupId",
                type: "string",
                detail: "Optional for `oncall`: another on-call group in the same team.",
              },
            ],
          },
          {
            kind: "table",
            variant: "field",
            caption: "Policy fields",
            rows: [
              {
                name: "escalationMode",
                type: "fan_out | hand_off",
                detail:
                  "`fan_out` (default): earlier levels keep ringing as new ones join. `hand_off`: a new level silences the levels before it.",
              },
              {
                name: "escalationLoops",
                type: "integer",
                detail:
                  "Run the policy again from level 0 this many times, 0 to 3 (default 0). The last level waits as long as the first before a loop starts.",
              },
              {
                name: "escalationFinal",
                type: "none | group | team",
                detail:
                  "Paged once after the last level and any loops (default `none`), again after the first level's timeout.",
              },
            ],
          },
          {
            kind: "p",
            text: "Ringing at every level follows the group's ring-until-acknowledged settings. Levels can only name members and groups of the same team. This policy pages whoever is on call, then Ben and Cal 5 minutes later, then whoever is on call in the Ops group, runs once more, and finally pages the whole team:",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "escalation": [
    { "afterMinutes": 5, "target": "people", "userIds": ["user_ben", "user_cal"] },
    { "afterMinutes": 10, "target": "oncall", "groupId": "ocg_ops" }
  ],
  "escalationMode": "fan_out",
  "escalationLoops": 1,
  "escalationFinal": "team"
}`,
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell oncall update ocg_... \\
  --escalation 5:people=user_ben+user_cal,10:oncall=ocg_ops \\
  --escalation-mode fan_out --escalation-loops 1 --escalation-final team`,
          },
          {
            kind: "p",
            text: "Send these fields to `POST /api/agent/teams/:id/oncall` or `PATCH /api/agent/oncall/:groupId`, or edit the policy on the team page in the dashboard. A group's summary reads like `On call → 5 min → Ben, Cal → 10 min → on call in Ops; fan out; loops 1×; then the whole team after 5 min`.",
          },
          {
            kind: "p",
            text: "Each page carries a `timeline`: who was paged at which `level` and `loop`, who escalated by hand (`escalatedBy`), and who acknowledged and resolved it. The dashboard shows it under each page, and `pagewell pages get page_... --timeline` prints it.",
          },
        ],
      },
      {
        id: "oncall-ringing",
        blocks: [
          {
            kind: "p",
            text: "A page keeps ringing until someone acknowledges it. Whoever is being paged gets the alert again on the group's interval, up to its repeat limit. Each escalation level rings the people it pages; with `fan_out` earlier levels keep ringing too, with `hand_off` they stop. Acknowledging or resolving the page stops all ringing at once.",
          },
          {
            kind: "table",
            variant: "field",
            caption: "Group ringing fields",
            rows: [
              {
                name: "ringIntervalSeconds",
                type: "integer",
                detail: "Seconds between repeat alerts, 30 to 300. Default 60.",
              },
              {
                name: "ringMaxRepeats",
                type: "integer",
                detail:
                  "Repeat alerts per person after the first, 0 to 30. Default 10; `0` alerts once.",
              },
            ],
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell oncall update ocg_... --ring-interval 120 --ring-repeats 5`,
          },
          {
            kind: "p",
            text: "Every page uses Pagewell's alarm sound and one notification per page: a repeat replaces the alert on the phone instead of stacking, and still plays the sound. Repeats do not count against your notification rate limit. A page's `ringing` list shows who is still being re-alerted, with `ringCount` and `nextRingAt`. `reached` counts the people whose phones accepted at least one alert. When no phone accepts a `high` page, it escalates to the next level at once instead of after the level's delay, and the response says in `message` that nobody was reached.",
          },
          {
            kind: "p",
            text: "Each person sets their own paging preferences, which apply in every group: `ringUntilAcknowledged` (default on; off alerts once per page) and `ringIntervalSeconds` (a personal interval, or `null` for each group's). Change them on the team page in the dashboard, in the app, or with `GET` and `PATCH /api/oncall/settings`. Agents use `/api/agent/oncall/settings` (`oncall:read` / `oncall:write`), `pagewell oncall settings`, or the `oncall_settings_get` and `oncall_settings_update` tools. `/api/oncall/me` includes the same `settings`.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell oncall settings
pagewell oncall settings set --ring-until-ack on --ring-interval group`,
          },
          {
            kind: "p",
            text: "If a high urgency page's push goes unanswered, Pagewell can also reach each person another way: an email to the account address (after 2 minutes by default), a text to a verified phone (5), and a call that reads the page and says to open Pagewell (10). Each person sets the minutes per channel, or turns a channel off, in the app (On call, Fallback) or the dashboard (`GET` and `PATCH /api/oncall/fallback`). A phone is used only after its owner enters the 6 digit code texted to it (`PUT /api/oncall/fallback/phone`, then `POST /api/oncall/fallback/phone/verify`), and each message is sent once and never after the page is acknowledged or resolved. Low urgency pages never use fallback. Each attempt shows on the page timeline as a `fallback` entry with the channel and whether it was sent. SMS and calls are capped per person and per team each day, and only run on servers that have a sending number set up.",
          },
          {
            kind: "p",
            text: "Verifying a phone, editing contacts and changing the rule are signed-in actions only. Agents can read them: `GET /api/agent/oncall/fallback` (`oncall:read`), `pagewell oncall fallback`, or the `oncall_fallback_get` tool report the rule and whether a phone is verified, never the number. Team owners and admins see which members have a verified fallback with `GET /api/agent/teams/{id}/oncall-fallback`, `pagewell oncall fallback-coverage --team <id>`, or `oncall_fallback_coverage`.",
          },
          {
            kind: "table",
            variant: "field",
            caption: "Critical Alerts status (per iPhone)",
            rows: [
              {
                name: "authorized",
                type: "state",
                detail:
                  "Pages arrive as critical alerts that ring through the silent switch and Focus.",
              },
              {
                name: "denied",
                type: "state",
                detail:
                  "Critical Alerts are off in Settings. Pages are time-sensitive with the alarm sound.",
              },
              {
                name: "notDetermined",
                type: "state",
                detail: "The app has not asked yet. Pages are time-sensitive with the alarm sound.",
              },
              {
                name: "unavailable",
                type: "state",
                detail:
                  "This build of the app does not have Critical Alerts yet. Pages are time-sensitive with the alarm sound.",
              },
            ],
          },
          {
            kind: "p",
            text: "To check that pages reach you, send yourself a test page from the dashboard or the app. It rings only your own devices, the way a real page does, and nobody else on the team sees it. It never escalates: acknowledge it to finish, or it closes itself after 15 minutes.",
          },
          {
            kind: "note",
            text: "Critical Alerts are live on iOS in Pagewell 1.4+. Enable them under On Call → Critical Alerts (and choose from 8 built-in alarm sounds) so high-urgency pages ring through Silent and Focus; when off, pages deliver as time-sensitive alerts.",
          },
        ],
      },
      {
        id: "oncall-sources",
        blocks: [
          {
            kind: "p",
            text: "Connect a service to an on-call group and every request to its webhook URL pages whoever is on call, so a monitoring tool needs nothing but the URL. Add one under the team's Sources in the dashboard, or with `pagewell`. The service's owner must belong to the group's team.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell services create --title "Grafana" --oncall ocg_...

# Or connect a service you already have; --no-oncall goes back to notifying you
pagewell services update svc_... --oncall ocg_...`,
          },
          {
            kind: "p",
            text: "Paste the webhook URL into the tool. Pagewell recognises what these send, with no template or glue code:",
          },
          {
            kind: "bullets",
            items: [
              "Grafana Alerting: a contact point of type Webhook.",
              "Prometheus Alertmanager: a receiver with `webhook_configs`.",
              "Datadog: the Webhooks integration. Its default payload works; the payload below adds a link, the monitor's priority, and a key that stays the same from trigger to recovery.",
              "Sentry: an internal integration's webhook, for metric alerts, issue alerts, and issues.",
              "Amazon CloudWatch: an SNS topic with an HTTPS subscription to the URL. Pagewell confirms the subscription itself. Add the topic to the alarm's OK action as well, so a recovery resolves the page.",
              "Anything that can send PagerDuty Events API payloads (v1 or v2) to a URL you choose. `acknowledge` events are ignored, because a person acknowledges a Pagewell page.",
              "Anything else: Pagewell reads other JSON, form posts, and plain text for a title, a state, and a link on a best-effort basis.",
            ],
          },
          { kind: "code", language: "json", code: DATADOG_PAYLOAD_TEMPLATE },
          {
            kind: "p",
            text: "A report opens a page, repeats of the same problem merge into the open page, and the tool's recovery report resolves it; the page records which service resolved it in `resolvedVia`. Critical and error alerts ring like any `high` page, while warnings and informational alerts arrive once, as `low`. A tool's own test notification arrives as `low` with a `Test:` title, so trying the connection wakes nobody.",
          },
          {
            kind: "p",
            text: "The response says what Pagewell recognised and did: `format`, `action` (`trigger` or `resolve`), `pageId`, `deduplicated` when the report merged into an open page, and `resolved` on a recovery. A request that carries several alerts is handled up to the first 20. `pagewell services received svc_...` lists what arrived, newest first, with the format and the outcome.",
          },
          {
            kind: "note",
            text: "A service that is not connected to a group reads the same formats and delivers them to your own devices as ordinary notifications.",
          },
        ],
      },
      {
        id: "oncall-webhook",
        blocks: [
          {
            kind: "p",
            text: "From your own code, send Pagewell's JSON. A service connected to a group pages that group. Any other service pages when the payload names a group with `oncall`; the service owner must belong to the group's team. A request that pages cannot carry `deviceIds` or `response`.",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "title": "Checkout API",
  "body": "Error rate above 20% for 5 minutes",
  "oncall": "ocg_...",
  "urgency": "high",
  "dedupKey": "checkout-5xx"
}`,
          },
          {
            kind: "p",
            text: 'Give the problem a `dedupKey` (up to 200 characters): requests with the same key merge into the open page, and the `Idempotency-Key` header is used when it is absent. Send `"action": "resolve"` with the same key when the problem is over and Pagewell resolves the open page; `resolved` in the response says whether one was found.',
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "body": "Error rate back to normal",
  "oncall": "ocg_...",
  "action": "resolve",
  "dedupKey": "checkout-5xx"
}`,
          },
          {
            kind: "p",
            text: "`urgency` is optional (`high` or `low`, default `high`). `urgency`, `action`, and `dedupKey` are only valid on a request that pages. The response carries `pageId` and `delivered`, plus a `message` when no phone accepted the page. Page bodies are limited to 2,000 characters. Agents page with `pagewell page` or `pagewell notify --oncall`.",
          },
        ],
      },
      {
        id: "oncall-acknowledge",
        blocks: [
          {
            kind: "p",
            text: "Anyone on the team can acknowledge a page from the Lock Screen, the app, or the website. Acknowledging claims the page, and the first acknowledgement wins: escalation stops, everyone else's ringing stops, their alert is replaced by a quiet \"Claimed by\" notice with the claimer's name, and later acknowledgements are refused. Escalate jumps to the next level right away and records who escalated; past the last level it pages the whole group (or the team when that is the final step).",
          },
          {
            kind: "note",
            text: "Acknowledge from the Lock Screen needs Face ID or your passcode. Escalate always opens the app, where you confirm it, because it changes who gets woken up.",
          },
          {
            kind: "note",
            text: "Acknowledging and escalating are human-only. An acknowledgement tells the team a person is on it, so agents can raise, read, and resolve pages but have no route to acknowledge or escalate them.",
          },
          {
            kind: "p",
            text: 'Resolve a page when the incident is over, from the website or with `pagewell pages resolve page_... --note "Rolled back"`. Resolving an unacknowledged page also stops its escalation. A page opened by a monitoring tool resolves itself when the tool reports the recovery.',
          },
        ],
      },
    ],
  },
  {
    id: "alarms",
    lead: "Schedule personal phone alarms from an agent, CLI, or REST request. By default alarms fire as iOS Critical Alerts so they ring through Silent mode and Focus on authorized devices, with Dismiss and Snooze actions right on the Lock Screen.",
    subsections: [
      {
        id: "alarms-schedule",
        blocks: [
          {
            kind: "p",
            text: "Create an alarm with `POST /api/agent/alarms` (`notifications:send`), the `alarms_create` MCP tool, or `pagewell alarms create`. Pass `fireAt` as an ISO-8601 timestamp with a timezone offset (or `--in` with a relative duration in the CLI). Alarms reuse your existing `notifications:send` and `inbox:read` scopes, so connected agents can schedule alarms without reconnecting.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell alarms create "Flight check-in" --in 1h30m \\
  --body "Open airline app and grab seat 4A" \\
  --repeat 5 --max-rings 6 --key flight-ua123 --source calendar`,
          },
          {
            kind: "code",
            language: "bash",
            code: `curl -X POST https://pagewell.xyz/api/agent/alarms \\
  -H "Authorization: Bearer pagewell_your_token" \\
  -H "Content-Type: application/json" \\
  -d '{
    "title": "Flight check-in",
    "body": "Open airline app and grab seat 4A",
    "fireAt": "2026-12-08T17:00:00Z",
    "urgency": "critical",
    "sound": "beacon",
    "repeatEveryMinutes": 5,
    "maxRings": 6,
    "key": "flight-ua123",
    "source": "calendar"
  }'`,
          },
          {
            kind: "table",
            variant: "field",
            caption: "Alarm request fields",
            rows: [
              { name: "title", type: "string", detail: "Required. 1 to 160 characters." },
              {
                name: "fireAt",
                type: "datetime",
                detail: "Required. ISO-8601 timestamp with timezone offset, within 1 year.",
              },
              {
                name: "body",
                type: "string | null",
                detail: "Optional note, up to 500 characters.",
              },
              {
                name: "url",
                type: "string | null",
                detail: "Optional public `https://` URL opened on tap.",
              },
              {
                name: "urgency",
                type: "string",
                detail: "`critical` (default), `time_sensitive`, or `active`.",
              },
              {
                name: "sound",
                type: "string | null",
                detail:
                  "Bundled tone (`classic`, `beacon`, `pager`, `sonar`, `radar`, `klaxon`, `chime_rise`, `wind_chimes`), or `null` to use your paging tone.",
              },
              {
                name: "volume",
                type: "number | null",
                detail: "Critical Alert volume override from `0.2` to `1`.",
              },
              {
                name: "repeatEveryMinutes",
                type: "integer | null",
                detail:
                  "Repeat interval (`1`, `2`, `3`, `5`, `10`, or `15`), or `null` for one-shot.",
              },
              {
                name: "maxRings",
                type: "integer",
                detail: "Maximum rings for a repeating alarm (`1` to `12`, default `6`).",
              },
              {
                name: "key",
                type: "string | null",
                detail:
                  "Idempotent upsert key (up to 120 characters). Updates an existing `scheduled` or `snoozed` alarm in place (`upserted: true`); returns `409` if currently `ringing`.",
              },
              {
                name: "source",
                type: "string | null",
                detail:
                  "Optional short label such as `calendar` or `deploy` (up to 60 characters).",
              },
            ],
          },
          {
            kind: "p",
            text: "The response returns `{ alarm, upserted, deviceCount, criticalAlertsAuthorizedCount }`. If `criticalAlertsAuthorizedCount` is `0`, devices fall back to a `time-sensitive` alert until Critical Alerts are allowed in the Pagewell iOS app.",
          },
        ],
      },
      {
        id: "alarms-manage",
        blocks: [
          {
            kind: "table",
            variant: "route",
            caption: "Alarm agent routes",
            rows: [
              {
                method: "GET",
                path: "/api/agent/alarms",
                detail:
                  "List alarms (`status`: `upcoming`, `ringing`, `history`, `all`; `limit` 1 to 100). `inbox:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/alarms",
                detail: "Schedule or upsert an alarm by `key`. `notifications:send`.",
              },
              {
                method: "GET",
                path: "/api/agent/alarms/:id",
                detail: "Read one alarm. `inbox:read`.",
              },
              {
                method: "PATCH",
                path: "/api/agent/alarms/:id",
                detail: "Update a `scheduled` or `snoozed` alarm. `notifications:send`.",
              },
              {
                method: "DELETE",
                path: "/api/agent/alarms/:id",
                detail: "Cancel a `scheduled` or `snoozed` alarm. `notifications:send`.",
              },
            ],
          },
          {
            kind: "p",
            text: "In MCP, call `alarms_create`, `alarms_list`, `alarms_get`, `alarms_update`, and `alarms_cancel`. Unknown keys in write payloads are rejected strictly.",
          },
          {
            kind: "p",
            text: "Every alarm carries `lastRing`, how its most recent ring went: `accepted` with the number of phones whose push service took it, `retrying` while no phone has accepted it yet (Pagewell tries again for about nine minutes), or `failed` when it did not ring on any phone, with `reason` `no_devices` or `push_failed`. It is `null` before the first ring.",
          },
          {
            kind: "note",
            text: "Agents can only edit or cancel future `scheduled` or `snoozed` alarms. Once an alarm is `ringing`, `DELETE /api/agent/alarms/:id` returns `409`: only you can dismiss or snooze a ringing alarm from the Lock Screen, iPhone app, or dashboard.",
          },
          {
            kind: "note",
            text: "Dismiss and Snooze on the Lock Screen need Face ID or your passcode. If one can't be sent, Pagewell keeps it for up to 30 minutes, retries when the app is open, and tells you with a notification. On Android the full-screen alarm also has Snooze 5 and 15 minute buttons.",
          },
        ],
      },
    ],
  },
  {
    id: "quiet",
    lead: "The person receiving notifications can quiet a noisy sender without losing anything: a quieted notification is still stored and appears in the inbox, and only its push is muted, held, or softened.",
    subsections: [
      {
        id: "quiet-controls",
        blocks: [
          {
            kind: "bullets",
            items: [
              "**Mute** a service or a project, forever or until a time. No push is sent; the notification is in the inbox.",
              "**Snooze** all ordinary notifications for a duration or until a time (up to 7 days). When the snooze ends, one summary push says how many notifications arrived and from which services.",
              "**Quiet hours** are a daily window in your time zone (daylight saving changes are followed, and the window may cross midnight). Ordinary notifications are delivered, not held, but arrive without sound or banner: on iOS with the passive interruption level, on Android on a low-importance channel.",
              "**Digest** limits one service to at most one push every N minutes (5 to 1440). The first notification in a window is delivered at once. Later ones are held and delivered as one summary push when the window closes.",
            ],
          },
          {
            kind: "note",
            text: "Pages, alarms, and prompts that wait for an answer (approvals, yes/no, replies, and asks) are never muted, snoozed, held, or softened, because a person or an agent is waiting on them. There is no setting that quiets them, so an agent cannot unmute them either.",
          },
          {
            kind: "p",
            text: "Precedence for an ordinary notification: a mute wins, then a snooze, then the service's digest window, then quiet hours. Muted notifications are never counted in a summary. A summary push is itself softened if quiet hours are active when it is sent. Everything is decided on the server, so mute, snooze, and digest behave the same on iPhone and Android; only the quiet hours styling differs, as described above. Summaries are sent once: they are claimed in the database before sending, so a restart cannot send one twice, and a crash mid-send can lose that one summary (the notifications stay in the inbox).",
          },
          {
            kind: "p",
            text: "The sender is never misled: the webhook and agent notification responses stay successful and carry `quiet` (`muted`, `snoozed`, `digest`, or `quiet_hours`) next to `delivered` or `accepted`. `pagewell notify` exits 0 in that case. Agent notifications have no service, so they follow project mutes, snooze, and quiet hours but not service mutes or digests.",
          },
        ],
      },
      {
        id: "quiet-api",
        blocks: [
          {
            kind: "p",
            text: "Change them in the iPhone and Android app under Settings, Quiet controls, or with `GET` and `PATCH /api/quiet` (signed in). Agents use `/api/agent/quiet` (`quiet:read` to read, `quiet:write` to change), `pagewell quiet`, or the `quiet_get` and `quiet_update` MCP tools. One `PATCH` can carry `snooze`, `quietHours`, `mute`, `unmute`, and `digest`.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell quiet
pagewell quiet snooze 2h
pagewell quiet snooze off
pagewell quiet hours 22:00 07:00 --timezone Europe/London
pagewell quiet mute service svc_... --for 1d
pagewell quiet mute project prj_...
pagewell quiet unmute project prj_...
pagewell quiet digest svc_... 30`,
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "snooze": { "minutes": 120 },
  "quietHours": { "start": "22:00", "end": "07:00", "timezone": "Europe/London" },
  "mute": { "kind": "service", "targetId": "svc_...", "until": "2026-07-01T00:00:00Z" },
  "digest": { "serviceId": "svc_...", "intervalMinutes": 30 }
}`,
          },
          {
            kind: "p",
            text: "Send `snooze: null`, `quietHours: null`, or `digest: { serviceId, intervalMinutes: null }` to turn one off. Ending a snooze early or turning a digest off sends the pending summary within seconds.",
          },
        ],
      },
    ],
  },
  {
    id: "heartbeats",
    lead: "A heartbeat is a dead man's switch. Your job pings a secret URL every time it runs, and Pagewell alerts you when the pings stop, then again when they return. Use it for cron jobs, backups, and workers whose silence is the failure.",
    subsections: [
      {
        id: "heartbeats-create",
        blocks: [
          {
            kind: "p",
            text: "Register one with `POST /api/agent/heartbeats` (`notifications:send`), the `heartbeats_create` MCP tool, or `pagewell heartbeats create`. The response holds `pingUrl` and `failUrl`, which are secrets shown only once. Put them in the job's secret store.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell heartbeats create "Nightly backup" --period 1d --grace 15m

# In the job, when it succeeds:
curl -fsS --retry 3 "$PAGEWELL_HEARTBEAT_URL" > /dev/null
# ...or when it fails (alerts at once):
curl -fsS "$PAGEWELL_HEARTBEAT_URL/fail?msg=disk%20full" > /dev/null`,
          },
          {
            kind: "table",
            variant: "field",
            caption: "Heartbeat request fields",
            rows: [
              {
                name: "name",
                type: "string",
                detail: "Required. Unique per account, up to 80 characters.",
              },
              {
                name: "periodSeconds",
                type: "integer",
                detail: "Required. How often the job pings, from 60 seconds to 31 days.",
              },
              {
                name: "graceSeconds",
                type: "integer",
                detail: "Extra time before alerting, up to 7 days. Default 300.",
              },
              {
                name: "alertIfNeverPinged",
                type: "boolean",
                detail:
                  "Alert when the first ping never arrives. Off by default: a new heartbeat stays quiet until its first ping.",
              },
              {
                name: "oncall",
                type: "string | null",
                detail:
                  "An on-call group ID to page instead of notifying you. Needs `oncall:write`, and you must belong to the group's team.",
              },
              { name: "urgency", type: "high | low", detail: "Page urgency with `oncall`." },
              { name: "paused", type: "boolean", detail: "Create it paused." },
            ],
          },
          {
            kind: "p",
            text: 'The ping URL is `https://pagewell.xyz/hooks/ping/hbt_…`. It takes GET or POST and answers `200 {"ok":true}`. An optional `?msg=` or POST body (up to 200 characters) is kept as the status text. Each heartbeat accepts 12 pings a minute (`429` after that), and an unknown or rotated URL answers `404`.',
          },
        ],
      },
      {
        id: "heartbeats-alerts",
        blocks: [
          {
            kind: "bullets",
            items: [
              "No ping within `periodSeconds + graceSeconds` sends one notification to your devices.",
              "While it stays down, Pagewell repeats at 30 minutes, 2 hours, 6 hours, and 24 hours after the first alert, then stops.",
              "A ping to the `/fail` URL alerts at once with its message.",
              "The first ping after an alert sends one recovery notification.",
              "With `oncall`, Pagewell raises a single page (dedup key `heartbeat:<id>`) that escalates on its own schedule, and resolves it when a ping returns.",
            ],
          },
          {
            kind: "note",
            text: "A heartbeat created without `alertIfNeverPinged` stays quiet until its first ping, so a job you have not wired up yet never alerts.",
          },
        ],
      },
      {
        id: "heartbeats-manage",
        blocks: [
          {
            kind: "table",
            variant: "route",
            caption: "Heartbeat agent routes",
            rows: [
              {
                method: "GET",
                path: "/api/agent/heartbeats",
                detail: "List heartbeats. `inbox:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/heartbeats",
                detail: "Register a heartbeat. `notifications:send`.",
              },
              {
                method: "GET",
                path: "/api/agent/heartbeats/:id",
                detail: "Read one. `inbox:read`.",
              },
              {
                method: "PATCH",
                path: "/api/agent/heartbeats/:id",
                detail:
                  "Update, or pause and resume with `paused`. Resuming starts a fresh window. `services:write`, because pausing silences the monitor.",
              },
              {
                method: "POST",
                path: "/api/agent/heartbeats/:id/rotate",
                detail: "Replace the secret URL; the old one stops working. `services:write`.",
              },
              {
                method: "DELETE",
                path: "/api/agent/heartbeats/:id",
                detail: "Delete, resolving its open page. `services:write`.",
              },
            ],
          },
          {
            kind: "p",
            text: 'In MCP, call `heartbeats_create`, `heartbeats_list`, `heartbeats_get`, `heartbeats_update`, `heartbeats_rotate`, and `heartbeats_delete`. While paused, pings answer `{"ok":true,"paused":true}` and change nothing.',
          },
        ],
      },
    ],
  },
  {
    id: "scheduled-sends",
    lead: "Send a plain notification later, once or on a recurrence. It goes out through the same path as `notify`, so it lands in your inbox like any other. Alarms ring loudly; scheduled notifications do not.",
    subsections: [
      {
        id: "scheduled-sends-create",
        blocks: [
          {
            kind: "p",
            text: "Create one with `POST /api/agent/scheduled-sends` (`notifications:send`), the `scheduled_sends_create` MCP tool, or `pagewell scheduled create`. Pass `sendAt` as an ISO-8601 timestamp with a timezone offset, within 1 year. It sends as the token that created it, so revoking that token fails the schedule.",
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell scheduled create "Stand up and stretch" --in 2h --title Stretch

curl -X POST https://pagewell.xyz/api/agent/scheduled-sends \\
  -H "Authorization: Bearer pagewell_your_token" \\
  -H "Content-Type: application/json" \\
  -d '{
    "title": "Weekly report",
    "body": "The weekly report is due today.",
    "sendAt": "2026-12-08T09:00:00-05:00",
    "recurrence": { "kind": "weekly", "at": "09:00", "timezone": "America/New_York", "days": ["mon"] },
    "key": "weekly-report"
  }'`,
          },
          {
            kind: "p",
            text: "The notification fields are the ones `POST /api/agent/notifications` takes: `body`, `title`, `url`, `imageUrl`, `project`, `summary`, `bodyFormat`, `appId`, and `deviceIds`. `key` replaces an upcoming schedule with the same key in place (`200`, `upserted: true`). An account can hold 100 upcoming schedules (`409` after that).",
          },
        ],
      },
      {
        id: "scheduled-sends-recurrence",
        blocks: [
          {
            kind: "table",
            variant: "field",
            caption: "Recurrence",
            rows: [
              {
                name: "interval",
                type: "{ everyMinutes }",
                detail: "A fixed spacing from `sendAt`, 15 minutes to 30 days.",
              },
              {
                name: "daily",
                type: "{ at, timezone }",
                detail: "Every day at a local `HH:MM` in an IANA time zone.",
              },
              {
                name: "weekly",
                type: "{ at, timezone, days }",
                detail: "On the listed weekdays (`mon` to `sun`) at a local `HH:MM`.",
              },
              { name: "endsAt", type: "datetime", detail: "No sends after this time." },
              {
                name: "maxRuns",
                type: "integer",
                detail: "No more than this many sends, up to 1000.",
              },
            ],
          },
          {
            kind: "bullets",
            items: [
              "`sendAt` is always the first send; later sends are the next matching times after it.",
              "Daily and weekly sends stay at the same local time across daylight saving changes. A time the clocks skip fires once, later that day; a repeated time fires once, at its first occurrence.",
              "A send that was due while the server was down is delivered once on catch-up. The series then continues from the next slot after now, not once per missed slot.",
            ],
          },
        ],
      },
      {
        id: "scheduled-sends-manage",
        blocks: [
          {
            kind: "table",
            variant: "route",
            caption: "Scheduled notification agent routes",
            rows: [
              {
                method: "GET",
                path: "/api/agent/scheduled-sends",
                detail:
                  "List (`status`: `upcoming`, `history`, `all`; `limit` 1 to 100). `inbox:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/scheduled-sends",
                detail: "Schedule or upsert by `key`. `notifications:send`.",
              },
              {
                method: "GET",
                path: "/api/agent/scheduled-sends/:id",
                detail: "Read one. `inbox:read`.",
              },
              {
                method: "PATCH",
                path: "/api/agent/scheduled-sends/:id",
                detail:
                  "Update an upcoming schedule; setting `sendAt` restarts the series. `notifications:send`.",
              },
              {
                method: "DELETE",
                path: "/api/agent/scheduled-sends/:id",
                detail: "Cancel an upcoming schedule. `notifications:send`.",
              },
            ],
          },
          {
            kind: "p",
            text: "In MCP, call `scheduled_sends_create`, `scheduled_sends_list`, `scheduled_sends_get`, `scheduled_sends_update`, and `scheduled_sends_cancel`.",
          },
        ],
      },
    ],
  },
  {
    id: "agent-api",
    lead: "Everything you can do in the dashboard or the phone inbox is also available to a scoped agent token, except the few decisions only you should make. `pagewell` wraps every route.",
    subsections: [
      {
        id: "agent-api-auth",
        blocks: [
          {
            kind: "p",
            text: "Send `Authorization: Bearer pagewell_…` with a token from `pagewell auth login` or the dashboard's Agent connections. Each route requires the scopes listed below; a missing scope returns `403` with `required` naming them. Every resource is scoped to the token's account, and other accounts' IDs return `404`.",
          },
          {
            kind: "bullets",
            items: [
              "Default `pagewell` logins request every scope except `events:read` and `tokens:manage`; add those with `--scope`.",
              "`devices:write`, `inbox:read`, `inbox:write`, `billing:read`, and `tokens:manage` were added with this API, and `teams:read`, `teams:write`, `oncall:read`, and `oncall:write` with teams, and `quiet:read` and `quiet:write` with quiet controls; older logins must sign in again to use them.",
              "Agent reads of services never include webhook URLs. Only create and rotate return a URL, once.",
            ],
          },
        ],
      },
      {
        id: "agent-api-routes",
        blocks: [
          {
            kind: "table",
            variant: "route",
            caption: "Agent API routes",
            rows: [
              {
                method: "GET",
                path: "/api/agent/auth/status",
                detail: "Describe the calling token. Any scope.",
              },
              {
                method: "POST",
                path: "/api/agent/auth/revoke",
                detail: "Revoke the calling token. Any scope.",
              },
              {
                method: "POST",
                path: "/api/agent/notifications",
                detail:
                  "Send a push. `callback` reports delivered and opened; `recipient` sends it to teammates and also needs `teams:write`. `notifications:send`.",
              },
              {
                method: "POST",
                path: "/api/agent/notifications/:id/withdraw",
                detail:
                  "Remove a sent agent push from Notification Center and mark it read. `notifications:send`.",
              },
              {
                method: "GET",
                path: "/api/agent/notifications/:id/delivery",
                detail:
                  "How far a notification you sent got: accepted, delivered, opened, with times. `events:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/interactions",
                detail: "Pending prompts from every source on the account. `interactions:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/interactions",
                detail: "Ask a question. `interactions:create` and `notifications:send`.",
              },
              {
                method: "GET",
                path: "/api/agent/interactions/:id",
                detail:
                  "Read a prompt this token created; `/wait` long-polls it. `interactions:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/interactions/:id/cancel",
                detail: "Cancel a prompt this token created. `interactions:create`.",
              },
              {
                method: "GET",
                path: "/api/agent/inbox/projects",
                detail: "Inbox projects with unread counts. `inbox:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/inbox/notifications",
                detail: "Inbox page: `limit`, `project`, `unread`, `cursor`. `inbox:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/inbox/notifications/:id",
                detail: "One notification with its full body. `inbox:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/inbox/notifications/:id/read",
                detail: "Mark read; `/unread` reverses it. `inbox:write`.",
              },
              {
                method: "POST",
                path: "/api/agent/inbox/notifications/read-all",
                detail: "Mark read up to a list response's `readThroughToken`. `inbox:write`.",
              },
              {
                method: "GET",
                path: "/api/agent/activity-feed",
                detail: "Account activity history: `filter`, `page`. `events:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/events",
                detail: "Recent webhook deliveries. `events:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/services",
                detail: "List services, or `/:id` for one, without webhook URLs. `services:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/services",
                detail:
                  "Create a service, optionally one that pages an on-call group (`oncallGroupId`); the webhook URL is returned once. `services:write`.",
              },
              {
                method: "PATCH",
                path: "/api/agent/services/:id",
                detail:
                  "Change title, avatar, tap URL, or on-call group; `DELETE` removes it. `services:write`.",
              },
              {
                method: "POST",
                path: "/api/agent/services/:id/rotate",
                detail:
                  "Replace the webhook token; the new URL is returned once. `services:write`.",
              },
              {
                method: "GET",
                path: "/api/agent/services/:id/received",
                detail:
                  "What the service's webhook URL received, newest first: `limit`. `services:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/devices",
                detail: "Registered devices. `devices:read`.",
              },
              {
                method: "DELETE",
                path: "/api/agent/devices/:id",
                detail: "Remove a device until Pagewell next opens on it. `devices:write`.",
              },
              {
                method: "GET",
                path: "/api/agent/apps",
                detail: "List apps, or `/:id` for one. `apps:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/apps",
                detail: "Register an app; an existing URL is updated. `apps:write`.",
              },
              {
                method: "PATCH",
                path: "/api/agent/apps/:id",
                detail: "Change name, URL, icon, or project; `DELETE` removes it. `apps:write`.",
              },
              {
                method: "POST",
                path: "/api/agent/apps/:id/revoke",
                detail: "Sign the app out until the owner approves it again. `apps:write`.",
              },
              {
                method: "POST",
                path: "/api/agent/apps/:id/share",
                detail: "Move an app you added into a team, or back. `apps:write`.",
              },
              {
                method: "POST",
                path: "/api/agent/apps/preview",
                detail:
                  "Read a site's name and icon from its URL before registering it. `apps:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/teams",
                detail:
                  "Your teams, or `/:id` for one with its members. `teams:read`; `POST`, `PATCH`, and `DELETE` need `teams:write`.",
              },
              {
                method: "POST",
                path: "/api/agent/teams/:id/invites",
                detail: "Create a join link; `GET` lists them. `teams:write` / `teams:read`.",
              },
              {
                method: "PATCH",
                path: "/api/agent/teams/:id/members/:userId",
                detail: "Change a role; `DELETE` removes the member. `teams:write`.",
              },
              {
                method: "GET",
                path: "/api/agent/teams/:id/services",
                detail:
                  "The services that page the team's on-call groups, without webhook URLs. `oncall:read` and `services:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/teams/:id/oncall",
                detail:
                  "The team's on-call groups; `POST` creates one. `oncall:read` / `oncall:write`.",
              },
              {
                method: "PATCH",
                path: "/api/agent/oncall/:groupId",
                detail: "Edit a group, its `/overrides`, or raise `/pages`. `oncall:write`.",
              },
              {
                method: "GET",
                path: "/api/agent/oncall/settings",
                detail:
                  "Your paging preferences and each iPhone's Critical Alerts status; `PATCH` changes them. `oncall:read` / `oncall:write`.",
              },
              {
                method: "GET",
                path: "/api/agent/quiet",
                detail:
                  "Your mutes, snooze, quiet hours, and digests for ordinary notifications; `PATCH` changes them. `quiet:read` / `quiet:write`.",
              },
              {
                method: "GET",
                path: "/api/agent/oncall/fallback",
                detail:
                  "Your fallback rule (email, SMS, call minutes) and whether your phone is verified, never the number. Read only. `oncall:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/teams/:id/oncall-fallback",
                detail:
                  "Which members can be reached by email, SMS or call when a push goes unanswered (admin or owner). `oncall:read`.",
              },
              {
                method: "GET",
                path: "/api/agent/teams/:id/pages",
                detail: "The team's pages: `status`, `cursor`, `limit`. `oncall:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/pages/:id/resolve",
                detail: "Resolve a page; `GET /api/agent/pages/:id` reads one. `oncall:write`.",
              },
              {
                method: "GET",
                path: "/api/agent/activities",
                detail:
                  "Live Activities this token started; full CRUD under `/:identifier`. `activities:read` / `activities:write`.",
              },
              {
                method: "GET",
                path: "/api/agent/alarms",
                detail:
                  "Scheduled alarms (`status`: `upcoming`, `ringing`, `history`, `all`). `inbox:read`; `POST`, `PATCH`, and `DELETE` need `notifications:send`.",
              },
              {
                method: "GET",
                path: "/api/agent/billing",
                detail: "Rate limits and features, the same for everyone. `billing:read`.",
              },
              {
                method: "POST",
                path: "/api/agent/feedback",
                detail:
                  "Report a Pagewell bug or send a request to the Pagewell team: `kind` (`bug`, `feature`, `question`, `other`), `message`, optional `context`. Any agent token; 5 an hour and 20 a day per account.",
              },
              {
                method: "GET",
                path: "/api/agent/tokens",
                detail: "The account's tokens, never their secrets. `tokens:manage`.",
              },
              {
                method: "DELETE",
                path: "/api/agent/tokens/:id",
                detail: "Revoke another token of the account. `tokens:manage`.",
              },
            ],
          },
          {
            kind: "code",
            language: "bash",
            code: `pagewell inbox list --unread --limit 20
pagewell inbox read-all --project unfiled
pagewell interaction list
pagewell notify withdraw anot_...
pagewell notify delivery anot_...
pagewell notify "Deploy done" --team team_... --user user_...
pagewell services rotate svc_...
pagewell apps update app_... --name "Ops board"
pagewell billing
pagewell feedback "notify returns 500 for a 7,000-character body" --context "pagewell 0.10.0, notify --stdin"
pagewell tokens list   # needs --scope tokens:manage at login`,
          },
        ],
      },
      {
        id: "agent-api-human-only",
        blocks: [
          {
            kind: "p",
            text: "Some actions have no agent route on purpose. An agent may reduce access, but only a person on their phone or signed in to the dashboard can grant it.",
          },
          {
            kind: "bullets",
            items: [
              "Answering prompts: an approval means a human approved, so agents can list and cancel prompts but never respond to them.",
              "Creating API tokens: a token that could mint tokens could grant itself any scope and outlive its own revocation. Agents can list and revoke tokens with `tokens:manage`.",
              "App sign-in: approving sign-in, issuing Pagewell passes, and choosing whether your name and email are shared stay on the phone. Moving an app's URL to a new origin clears its approval.",
              "Registering devices, which needs the iPhone's push token.",
              "Accepting a team invite: joining a team is your decision.",
              "Acknowledging or escalating a page: an acknowledgement tells the team a person is on it.",
              "Dismissing or snoozing a ringing alarm: agents can only cancel future scheduled or snoozed alarms.",
            ],
          },
        ],
      },
      {
        id: "agent-api-openapi",
        blocks: [
          {
            kind: "p",
            text: "A public OpenAPI 3.1 document describes every agent route, its scopes (`x-pagewell-scopes`), request schema, and response shape. Request schemas are generated from the same validators the server uses.",
          },
          { kind: "copy", label: "OpenAPI document", value: AGENT_OPENAPI_URL },
        ],
      },
    ],
  },
  {
    id: "mcp",
    lead: "Pagewell is also a remote MCP server, so Claude, OpenCode, Cursor, and other MCP clients can use every agent API operation as a tool. It signs in with OAuth: there is no token to paste.",
    subsections: [
      {
        id: "mcp-connect",
        blocks: [
          {
            kind: "p",
            text: "Add the server URL to your MCP client. It uses the Streamable HTTP transport.",
          },
          { kind: "copy", label: "MCP server URL", value: MCP_SERVER_URL },
          {
            kind: "p",
            text: "OpenCode reads remote servers from `opencode.json`:",
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "pagewell": { "type": "remote", "url": "${MCP_SERVER_URL}" }
  }
}`,
          },
          {
            kind: "p",
            text: "Claude Code adds it from the terminal, and Cursor reads `~/.cursor/mcp.json`:",
          },
          {
            kind: "code",
            language: "bash",
            code: `claude mcp add --transport http pagewell ${MCP_SERVER_URL}`,
          },
          {
            kind: "code",
            language: "json",
            code: `{
  "mcpServers": {
    "pagewell": { "url": "${MCP_SERVER_URL}" }
  }
}`,
          },
        ],
      },
      {
        id: "mcp-oauth",
        blocks: [
          {
            kind: "steps",
            items: [
              "Your client calls the server, gets `401` with a `resource_metadata` pointer, and registers itself with Pagewell (dynamic client registration).",
              "Your browser opens Pagewell's consent page. Sign in with Apple or Google if needed.",
              "Review what the client asks for, untick anything you do not want, and approve. Pagewell remembers your answer for that client and set of permissions.",
              "The client receives a one-hour access token for `/mcp`, plus a refresh token if you left Stay connected ticked.",
            ],
          },
          {
            kind: "p",
            text: "OAuth scopes are the agent API scopes one to one, plus `offline_access` for Stay connected. A client that asks for no scope, or for the scope `/mcp` advertises, is offered everything except `tokens:manage`: sending and reading start ticked, and permissions that delete, rotate, reconfigure, or silence start unticked. A client that names its scopes sees them all ticked. Consents and tokens granted earlier keep their scopes. PKCE (S256) is required, and tokens are only valid for the `/mcp` resource.",
          },
          {
            kind: "table",
            variant: "field",
            caption: "Consent screen defaults",
            rows: [
              {
                name: "`notifications:send`, `interactions:create`, `activities:write`",
                type: "Ticked",
                detail: "Send notifications, prompts, asks, alarms, and Live Activities.",
              },
              {
                name: "`interactions:read`, `activities:read`, `services:read`, `devices:read`, `events:read`, `apps:read`, `inbox:read`, `billing:read`, `teams:read`, `oncall:read`, `quiet:read`",
                type: "Ticked",
                detail:
                  "Read answers, services, devices, history, apps, inbox, limits, teams, on-call, and quiet settings.",
              },
              {
                name: "`inbox:write`",
                type: "Ticked",
                detail: "Mark inbox items read or unread. Nothing is deleted.",
              },
              {
                name: "`services:write`",
                type: "Unticked",
                detail:
                  "Edit, rotate, and delete webhook services, and pause, rotate, and delete heartbeats.",
              },
              {
                name: "`devices:write`",
                type: "Unticked",
                detail: "Remove devices, which stops their pushes.",
              },
              {
                name: "`apps:write`",
                type: "Unticked",
                detail: "Edit, share, and remove web apps, and revoke their sign-in.",
              },
              {
                name: "`teams:write`",
                type: "Unticked",
                detail: "Notify teammates, remove members, change roles, and delete teams.",
              },
              {
                name: "`oncall:write`",
                type: "Unticked",
                detail: "Edit schedules and overrides, resolve pages, and change on-call settings.",
              },
              {
                name: "`quiet:write`",
                type: "Unticked",
                detail: "Mute, snooze, and batch the person's own notifications.",
              },
              {
                name: "`tokens:manage`",
                type: "Not offered",
                detail: "Only when the client asks for it by name.",
              },
            ],
          },
          {
            kind: "note",
            text: "An `Insufficient scope` error names the missing permission. Reconnect Pagewell's MCP server and tick it on the consent screen.",
          },
          {
            kind: "p",
            text: 'Connected clients are listed on the dashboard; Disconnect revokes their access and refresh tokens at once. With `tokens:manage`, agents see them as `kind: "oauth"` entries from `GET /api/agent/tokens` and can revoke them too.',
          },
          {
            kind: "table",
            variant: "route",
            caption: "Discovery documents",
            rows: [
              {
                method: "GET",
                path: "/.well-known/oauth-protected-resource/mcp",
                detail: "Protected resource metadata (RFC 9728) for the MCP server.",
              },
              {
                method: "GET",
                path: "/.well-known/oauth-authorization-server",
                detail:
                  "Authorization server metadata (RFC 8414): authorize, token, and registration endpoints.",
              },
            ],
          },
        ],
      },
      {
        id: "mcp-tools",
        blocks: [
          {
            kind: "p",
            text: "There is one tool per agent API route, and each runs through that route's handler, so validation, scopes, and limits are identical. A tool the connection was not granted a scope for returns an error naming the missing scope.",
          },
          {
            kind: "bullets",
            items: [
              "`notify` sends a push (to teammates with `recipient`); `notification_withdraw` removes it; `notification_delivery` reports whether it was delivered and opened.",
              "`ask` sends an approval, yes/no, or reply prompt and waits up to ten minutes for your answer, sending progress updates while it waits. `interactions_create`, `interactions_wait`, `interactions_get`, `interactions_list`, and `interactions_cancel` split that up.",
              "`activities_start`, `activities_update`, `activities_end`, `activities_get`, and `activities_list` drive Live Activities.",
              "`services_*`, `devices_*`, `events_list`, `activity_feed`, `inbox_*`, `apps_*`, `billing_get`, and `tokens_*` manage the account.",
              "`teams_*`, `oncall_*`, and `pages_*` manage teams, rotations, and pages.",
              "`alarms_list`, `alarms_create`, `alarms_get`, `alarms_update`, and `alarms_cancel` schedule and manage personal Critical Alert alarms.",
              "`quiet_get` and `quiet_update` read and change your mutes, snooze, quiet hours, and digests. Pages, alarms, and questions are never quieted.",
              "`heartbeats_*` register and manage dead man's switches; `scheduled_sends_*` send notifications later or on a recurrence.",
              "`auth_status` shows the connection's scopes; `auth_revoke` disconnects the client.",
            ],
          },
          {
            kind: "note",
            text: "The human-only actions above are never tools: answering prompts, acknowledging or escalating pages, accepting invites, approving app sign-in, changing sharing or issuing passes, and creating tokens. Webhook URLs and join links in tool results are shown once and flagged as secrets.",
          },
        ],
      },
    ],
  },
];
