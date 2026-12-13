# Pagewell

Pagewell turns webhooks into clean, source-branded iPhone and Android notifications. Connect CI jobs, agents,
scripts, monitoring tools, or anything else that can send an HTTP request.

[Website](https://pagewell.xyz) | [Documentation](https://pagewell.xyz/docs)

## Quick Start

Requires [Node.js 22 or newer](https://nodejs.org/).

1. Install the CLI:

   ```sh
   npm install -g pagewell
   ```

2. Authenticate it with your Pagewell account:

   ```sh
   pagewell auth login
   ```

3. Ask your agent:

   ```text
   What can Pagewell do?
   ```

Your agent can now notify your phone, request approvals or text replies, show task progress with
Live Activities, and create webhook services for external systems.

MCP clients can skip the CLI: add `https://pagewell.xyz/mcp` and sign in with OAuth. Agents can read
everything at [pagewell.xyz/agents.md](https://pagewell.xyz/agents.md), and the token API is described at
[pagewell.xyz/api/agent/openapi.json](https://pagewell.xyz/api/agent/openapi.json). Report problems in
[GitHub issues](https://github.com/Virtus-RT/pagewell/issues).

## What Pagewell Does

- Sends rich iOS and Android notifications from a simple webhook.
- Gives each service its own name, avatar, destination URL, and secret endpoint.
- Tracks delivery attempts and registered devices in a web dashboard.
- Supports approvals and text replies for agent workflows.
- Shows stateful task progress with Live Activities on the Lock Screen and Dynamic Island, and
  as Live Updates on Android.
- Shows unread notifications, prompts waiting for you, and on-call status in Home Screen and Lock Screen widgets (counts only, never notification text).
- Shares web apps and on-call paging with your team.
- Watches your jobs with heartbeats: a secret ping URL that alerts you when pings stop.
- Schedules notifications for later, once or on a recurrence that follows your time zone.

Pagewell is free.

## Webhook Setup

1. Sign in at [pagewell.xyz](https://pagewell.xyz).
2. Register your phone in the Pagewell app ([iPhone](https://pagewell.xyz) or [Android](#android)).
3. Create a service and copy its secret webhook URL.
4. Send it a JSON request.

## Send a Notification

```sh
curl -X POST 'https://pagewell.xyz/hooks/whk_your_token' \
  -H 'Content-Type: application/json' \
  -d '{
    "title": "GitHub",
    "body": "Production deployed successfully.",
    "url": "https://github.com/acme/app/actions"
  }'
```

Only `body` is required.

| Field | Description |
| --- | --- |
| `body` | Notification text, up to 8,000 characters (16 KiB of UTF-8). |
| `title` | Optional sender-name override. |
| `imageUrl` | Optional public HTTPS avatar URL. |
| `url` | Optional web URL, app deep link, or Shortcuts URL opened when tapped. |
| `deviceIds` | Optional routing to specific devices. |
| `project` | Optional project name that groups the notification in the app inbox. |
| `summary` | Optional short digest used for the push banner and list previews. |
| `bodyFormat` | Optional `text` or `markdown` metadata for the stored body. |
| `priority` | Optional `now`, `soon` (default), or `later`: time-sensitive with a sound, an ordinary alert, or a quiet delivery. Android maps `now` and `later` to an urgent and a quiet notification channel. Critical is not available; it stays reserved for pages and alarms. |
| `key` | Optional update key (up to 200 characters). A later notification with the same key from the same service replaces the earlier one on the device and in the inbox. Unlike `Idempotency-Key`, which only dedupes retries of one request. |
| `pictureUrl` | Optional public HTTPS picture shown inside the notification (`imageUrl` stays the sender avatar). The phone downloads it, never Pagewell. iPhone attaches JPEG, PNG or GIF up to 5 MB; Android shows it as a big picture; the app detail screen shows it too. |

Successful requests return an event ID and the number of push requests the push service (Expo) accepted. `delivered` is not a device receipt: Apple or Google can still reject a push, which Pagewell learns from Expo's receipts shortly afterwards.

```json
{
  "ok": true,
  "eventId": "evt_...",
  "delivered": 1
}
```

Use an `Idempotency-Key` header when retrying requests to prevent duplicate notifications. A retry with the same key after a failed delivery (`502`) delivers the notification again. When the push service is unreachable, Pagewell answers `202` with `delivered: 0` and retries for up to an hour.

### Withdraw a Delivered Notification

Use the returned event ID to request removal of a notification from registered phones:

```sh
curl -X POST \
  'https://pagewell.xyz/hooks/whk_your_token/events/evt_your_event/withdraw'
```

Pagewell sends a silent background command to each active device and cancels any pending interactive
response for the event. iOS treats background delivery as best effort, so a withdrawal can be
delayed or skipped by the system.

### Know When It Was Delivered and Opened

A notification moves from `accepted` (Expo took it) to `delivered` (a device reported receiving it)
to `opened` (its recipient opened it in the Pagewell app), each with a time. Poll it, or have
Pagewell call you:

```sh
curl 'https://pagewell.xyz/hooks/whk_your_token/events/evt_your_event/delivery'
pagewell notify delivery anot_...        # agent notifications
```

Add `"callback": { "url": "https://…", "token": "…" }` to a request, or set a default callback on a
service (`pagewell services update <id> --callback-url https://…`, token in
`PAGEWELL_CALLBACK_TOKEN`), and Pagewell POSTs `notification.delivered` (once per device) and
`notification.opened` (once) with `Authorization: Bearer <token>`, using the same HTTPS-only,
public-address-only, five-attempt delivery as prompt callbacks. Callbacks name only your own
devices. Delivery receipts follow Expo's, so `delivered` can lag. iOS and Android report the same
signals; tapping a notification that goes straight to a link does not count as opened.

### Notify Teammates

Add `"recipient": { "teamId": "team_…", "userId": "…" }` to a plain notification to send it to one
member of a team you belong to, or (without `userId`) to every other member. It lands in their
inbox named for you and the team, as an ordinary alert that never rings like a page. The response
says how many members were reached. Both sides must be current members; prompts, pages, callbacks,
and per-team and per-sender rate limits apply as described in the docs. On the agent API it needs
`teams:write` as well as `notifications:send`: `pagewell notify "Deploy done" --team team_… --user …`.

Tap destinations support HTTPS universal links, custom app schemes such as
`your-app://incidents/INC-42`, and Apple Shortcuts:

```text
shortcuts://run-shortcut?name=Deployment%20Follow-up&input=text&text=production%20deployed
```

Names and input must be URL-encoded. iOS opens the destination only after the recipient taps the
notification; delivery alone does not launch an app or run a shortcut.

## Live Activities

Start a stateful Live Activity using the same service webhook token:

```sh
curl -X POST 'https://pagewell.xyz/hooks/whk_your_token/live-activities' \
  -H 'Content-Type: application/json' \
  -d '{
    "title": "Deploy #184",
    "status": "Building",
    "progress": 0.25,
    "symbol": "build",
    "accentColor": "#FF9F0A"
  }'
```

The response includes an `activityId`. Use it to update or end the activity:

```text
PATCH /hooks/:token/live-activities/:activityId
POST  /hooks/:token/live-activities/:activityId/end
```

Updates accept partial state such as `status`, `detail`, `progress`, `symbol`, and `accentColor`.
Pagewell allows one active task Live Activity per device; pass `replace: true` on start to silently end
whatever task occupies the device and take the slot. Interactive approval activities may coexist
with that task. Starting an activity may alert the user, but progress updates are silent by default.
High-priority updates control delivery speed, not sound or haptics.

To contribute a genuinely new Live Activity layout, including no-simulator testing and every public
API, widget, CLI, and docs touchpoint, see
[Contributing a Live Activity template](./CONTRIBUTING_LIVE_ACTIVITY_TEMPLATES.md).

## iPhone Widgets

The app ships one widget, **Pagewell**, in the same widget extension and app group as the Live Activity
(`expo-widgets`, registered in `apps/expo/app.config.ts`). Each size shows the same three facts:
unread notifications, prompts waiting for your answer, and whether you are on call now.

| Size | Where | Shows |
| --- | --- | --- |
| Small | Home Screen | Unread and waiting counts, on-call status. Tap opens the Inbox, or the on-call screen when you are on call with nothing waiting. |
| Medium | Home Screen | The three facts as three tap targets: Unread and Waiting open the Inbox, On call opens the on-call screen. |
| Circular | Lock Screen | Unread count with the waiting count underneath; the top icon changes while you are on call. |
| Rectangular | Lock Screen | Three lines: unread, waiting, on call. |

Widgets carry counts only, never notification text, so a locked screen reveals nothing private. The app
writes the counts whenever it loads its directory (launch, foreground, a push while open, reading or
answering something); the on-call answer comes from your shift schedule, so it flips at the start and
end of a shift without the app. Counts older than six hours show a dash and "Open to refresh", because
the app is the only thing that updates them. The data shaping is in `apps/expo/src/widgets/status/`.

### Apple Watch

Notifications already mirror to a paired Apple Watch with their action buttons. The app also includes a
small watch app (`apps/expo/targets/watch-app`) and a watch face complication
(`apps/expo/targets/watch-complication`) that show the same three facts as the widgets: unread
notifications, prompts waiting, and on-call status. The complication comes in circular, rectangular,
corner and inline shapes.

The iPhone sends the widget's timeline to the watch over WatchConnectivity
(`apps/expo/modules/pagewell-watch-sync`), so the watch shows what the iPhone last knew and flips the
on-call answer at shift boundaries. Open Pagewell on the iPhone to refresh it. Set `PAGEWELL_WATCH=0` at
build time to leave the watch app out. The store build profile leaves it out until the watch app has
been tried on a watch and its two bundle IDs are registered.

## Web Apps

Open any HTTPS site you control full-screen in the Pagewell iPhone app. Pagewell hands the page a
short-lived signed **Pagewell pass**, so the site can identify the viewer without its own login.

```sh
pagewell apps create --name "Ops dashboard" --url https://app.example.com
pagewell notify "Nightly report is ready" --app app_... --url https://app.example.com/reports
```

Registering the same URL again updates the app. The app appears in Pagewell on your iPhone; the first
time it opens, you approve sign-in and choose whether your name (shared by default) and email (not
shared by default) are included. Notifications sent with `--app` (or `appId` in a webhook payload)
open the app when tapped; `url`, when given, must be on the app's origin.

Inside Pagewell, the page calls `await window.pagewell.getToken()` to get a pass (`window.pagewell` exists only
in the Pagewell app; `window.pagewell.close()` returns to Pagewell), sends it to its server, and verifies it:

```js
import { createRemoteJWKSet, jwtVerify } from "jose";

const jwks = createRemoteJWKSet(new URL("https://pagewell.xyz/.well-known/jwks.json"));
const { payload } = await jwtVerify(token, jwks, {
  issuer: "https://pagewell.xyz", // the pass issuer stays on the original domain
  audience: "https://app.example.com",
  typ: "pagewell-pass+jwt",
  algorithms: ["ES256"],
});
// payload.sub is the stable per-app user ID; payload.name / payload.email only if the owner shares them
```

Passes expire after two minutes, so verify once and then store your own session. `sub` is pairwise:
stable for your origin and different for every other app. Optionally reject a reused `jti` to block
replay.

## Teams and On-Call

Create a team to share web apps and page whoever is on call. Roles are owner, admin, and member.
Teams are free, with any number of members.

```sh
pagewell teams create "Acme"
pagewell teams invite team_... --email teammate@example.com   # returns a 7-day join link
pagewell apps share app_... --team team_...
pagewell oncall create --team team_... --name Primary --members user_a,user_b --period weekly
pagewell page ocg_... "API error rate above 20%" --dedup-key api-5xx
pagewell services create --title "Grafana" --oncall ocg_...   # a webhook URL that pages the group
```

Every member approves sign-in to a team app for themselves; the Pagewell pass then includes `team_id`
and `team_role`, and removing someone from the team stops their passes immediately. A page goes to
the person on call (rotations hand off at a local time and follow DST), then escalates to the next
person and the whole group until someone acknowledges from the lock screen or the website.

Connect a service to an on-call group and paste its webhook URL into Grafana, Alertmanager, Datadog,
Sentry, CloudWatch (through SNS), or anything that sends PagerDuty events: an alert opens a page and
the tool's recovery report resolves it. Other JSON, form posts, and plain text are read on a
best-effort basis. Your own code pages by adding `"oncall": "ocg_..."` to the payload; add
`"urgency": "low"` for a single quiet alert with no ringing or escalation (the default, `high`, rings
until acknowledged). Acknowledging is human-only; agents can raise and resolve pages. If a high
urgency page's push goes unanswered, Pagewell can also email the account address, text a verified
phone and call it, on each person's own timing (see [docs/paging.md](docs/paging.md), "Fallback
channels"). See the
[Teams](https://pagewell.xyz/docs#teams) and [On-call](https://pagewell.xyz/docs#oncall) docs.

## Quiet Controls

The person receiving notifications can quiet a noisy sender. A quieted notification is still stored and
appears in the inbox; only its push is muted, held, or softened.

```sh
pagewell quiet snooze 2h                       # hold ordinary pushes, then one summary push
pagewell quiet hours 22:00 07:00 --timezone Europe/London   # arrive without sound or banner
pagewell quiet mute service svc_... --for 1d   # or: mute project prj_...
pagewell quiet digest svc_... 30               # at most one push every 30 minutes
```

Quiet hours follow daylight saving time and deliver (iOS passive interruption level, a
low-importance channel on Android). Mutes, snoozes, and digests send no push now, so the sender's
response stays successful and carries `quiet` (`muted`, `snoozed`, `digest`, or `quiet_hours`) next to
`delivered`. A snooze or digest ends with one summary push. On-call pages, alarms, and prompts that
wait for an answer (approvals, yes/no, replies, asks) are never quieted. Agents use `quiet:read` and
`quiet:write` (`/api/agent/quiet`, `quiet_get`, `quiet_update`); people use Settings, Quiet controls
in the app.

## Agent Workflows

The [`pagewell`](./packages/pagewellctl) CLI can send one-shot notifications, ask for approvals or short
replies, and manage Live Activities from scripts or AI agents.

```sh
pagewell auth login
pagewell notify "Deploy finished ✅" --title "Deploy bot"
pagewell notify ask "Deploy production?" --approval --wait
pagewell notify ask "Send the email?" --approval --live-activity \
  --primary-label Send --secondary-label Deny --wait
pagewell activity start --title "Release" --status "Building" --progress 0.1
```

`pagewell` can route permission requests from Claude Code, Codex, OpenCode V1, and OpenCode V2 to
Pagewell with one setup command:

```sh
npm install --global pagewell
pagewell auth login --client-name "Coding agent permissions"
pagewell permissions setup all
```

See the [coding-agent permission setup guide](https://pagewell.xyz/docs#cli-permissions) for
Claude Code, Codex, OpenCode V1, and OpenCode V2 details.

Only an explicit phone approval allows a request. Other outcomes deny it, and raw commands, patches,
prompts, file contents, and absolute paths are not sent to Pagewell.

## MCP

Pagewell runs a remote [MCP](https://modelcontextprotocol.io) server at `https://pagewell.xyz/mcp`
(Streamable HTTP). Add the URL to your client; it signs in with OAuth, so there is no token to
paste.

OpenCode (`opencode.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "pagewell": { "type": "remote", "url": "https://pagewell.xyz/mcp" }
  }
}
```

Claude Code:

```sh
claude mcp add --transport http pagewell https://pagewell.xyz/mcp
```

Cursor (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "pagewell": { "url": "https://pagewell.xyz/mcp" }
  }
}
```

The first tool call opens a browser: sign in to Pagewell, review the permissions the client asks for
(untick any you do not want), and approve. Under the hood this is OAuth 2.1 per the MCP
authorization spec: protected resource metadata at `/.well-known/oauth-protected-resource/mcp`,
authorization server metadata at `/.well-known/oauth-authorization-server`, dynamic client
registration for public clients, PKCE (S256) required, tokens bound to the `/mcp` resource,
one-hour access tokens, and refresh tokens when you allow "Stay connected". Pagewell remembers your
consent per client and permission set. Connected clients are listed on the dashboard, where
**Disconnect** revokes their access and refresh tokens immediately; agents with `tokens:manage` see
them as `kind: "oauth"` entries in `GET /api/agent/tokens`.

OAuth scopes are the [agent API](#agent-api) scopes one to one (`notifications:send`,
`interactions:create`, `interactions:read`, `activities:read`/`write`, `services:read`/`write`,
`devices:read`/`write`, `events:read`, `apps:read`/`write`, `inbox:read`/`write`,
`billing:read`, `tokens:manage`, `teams:read`/`write`, `oncall:read`/`write`,
`quiet:read`/`write`) plus `offline_access`.

A client that requests no scope, or the scope `/mcp` advertises, is offered every scope except
`tokens:manage`. The consent screen starts sending and reading ticked and the permissions that
delete, rotate, reconfigure, or silence unticked. A client that names its scopes sees them all
ticked. Consents and tokens granted before this default keep their scopes, and a reconnect keeps
any opt-in permission the person already granted that client ticked.

| Scope | On the consent screen | Why |
| --- | --- | --- |
| `notifications:send`, `interactions:create`, `activities:write` | Ticked | Sending: notifications, prompts, asks, alarms, Live Activities |
| `interactions:read`, `activities:read`, `services:read`, `devices:read`, `events:read`, `apps:read`, `inbox:read`, `billing:read`, `teams:read`, `oncall:read`, `quiet:read` | Ticked | Reading |
| `inbox:write` | Ticked | Marks items read or unread; deletes nothing |
| `services:write` | Unticked | Edits, rotates, and deletes webhook services; pauses, rotates, and deletes heartbeats |
| `devices:write` | Unticked | Removes devices, which stops their pushes |
| `apps:write` | Unticked | Edits, shares, and removes web apps; revokes their sign-in |
| `teams:write` | Unticked | Notifies teammates, removes members, changes roles, deletes teams |
| `oncall:write` | Unticked | Edits schedules and overrides, resolves pages, changes on-call settings |
| `quiet:write` | Unticked | Mutes, snoozes, and batches the person's own notifications |
| `tokens:manage` | Not offered | Only when the client requests it by name |

An `Insufficient scope` error names the missing permission. Reconnect and tick it.

There is one tool per agent API operation, from `notify` and `activities_*` to services, the
inbox, web apps, teams, on-call, and pages, plus `ask`, which sends a prompt and waits up to ten
minutes for your answer, with progress updates. Each tool runs through the same handler, validation,
and scope check as its `/api/agent` route. Human-only actions are never tools: answering prompts,
acknowledging or escalating pages, accepting team invites, approving app sign-in, changing app
sharing or issuing Pagewell passes, and creating tokens.

## Agent API

Everything you can do in the dashboard or the phone inbox is also available to a scoped agent token
(`Authorization: Bearer pagewell_…`) under `/api/agent`, and through `pagewell`: services (get, update,
rotate, remove), devices, the project inbox (list, read, unread, read-all), the activity feed,
pending prompts, notification withdrawal, web app metadata and sign-out, billing, token
list/revoke, teams, on-call groups, pages, heartbeats, and scheduled notifications.

```sh
pagewell inbox list --unread
pagewell interaction list
pagewell notify withdraw anot_...
pagewell notify delivery anot_...
pagewell services rotate svc_...
```

### Heartbeats and Scheduled Notifications

A heartbeat is a dead man's switch. Register one, give the job its secret ping URL, and Pagewell
alerts you when the pings stop and again when they return:

```sh
pagewell heartbeats create "Nightly backup" --period 1d --grace 15m
# in the job: curl -fsS "$PAGEWELL_HEARTBEAT_URL" || true   (add /fail when the job fails)
pagewell heartbeats pause hb_...
```

Pings accept GET or POST with an optional `?msg=` status text. A missed ping alerts once, repeats
at 30 minutes, 2 hours, 6 hours and 24 hours, then stops; `--oncall <group_id>` pages a team group
instead and resolves the page on recovery. A new heartbeat stays quiet until its first ping.

`pagewell scheduled` sends a plain notification later, once or on a recurrence, and it lands in the
inbox like any other:

```sh
pagewell scheduled create "Stand up" --in 2h
pagewell scheduled create "Weekly report" --at 2026-12-08T09:00:00-05:00 \
  --weekly 09:00 --days mon --timezone America/New_York
```

A few actions stay human-only on purpose: answering prompts, creating API tokens, approving app
sign-in or changing what an app may see, registering devices, accepting team
invites, and acknowledging or escalating pages. Every route,
its scopes, and its request and response schemas are described by the public OpenAPI document at
[`/api/agent/openapi.json`](https://pagewell.xyz/api/agent/openapi.json); see the
[Agent API docs](https://pagewell.xyz/docs#agent-api).

## Android

The Android app is built from the same Expo source as the iPhone app (`apps/expo`) and receives
pushes through Firebase Cloud Messaging. Production builds go to Google Play's internal testing
track (`apps/expo/eas.json`). The server sends every notification, ask, page, alarm, and Live
Activity to active iOS and Android devices alike.

- Notifications, approvals, yes/no questions, replies, and on-call pages carry the same action
  buttons as on iPhone.
- On-call pages and alarms use their own channels with the chosen alarm sound and ask Android to
  let them through Do Not Disturb. Pages and critical alarms open a full-screen alert over the lock
  screen. Critical Alerts themselves are iOS-only.
- Live Activities show as Live Updates on Android 16 and later, and as an ongoing progress
  notification on earlier releases.
- Silent commands clear withdrawn notifications, closed asks, claimed pages, and cleared alarms
  from the notification shade.
- A home-screen widget shows a running activity, ringing pages, or the unread count.

## Authentication & Deployment

Pagewell runs on an independent AWS stack (`infra/`) behind a Cloudflare Tunnel at
[pagewell.xyz](https://pagewell.xyz), with production deploys authenticated via GitHub Actions OIDC.

- **Workspace SSO (SAML 2.0 / OIDC)**: Public Google social sign-in is disabled. Set `SSO_DOMAIN`
  along with either `SSO_SAML_ISSUER` / `SSO_SAML_ENTRY_POINT` / `SSO_SAML_CERT` (Google Workspace
  Custom SAML App) or `SSO_OIDC_*` so workspace members auto-provision on first SSO sign-in.
- **Sign in with Apple**: Set `APPLE_REQUIRE_ALLOWLIST=1` and `APPLE_ALLOWED_EMAILS` so Apple
  sign-in is restricted to existing approved accounts and explicitly allowlisted addresses.
- **App Store Review Account**: Public email/password self-registration is disabled. Setting
  `REVIEW_ACCOUNT_EMAIL` and `REVIEW_ACCOUNT_PASSWORD` idempotently provisions a single reviewer
  account on startup.

See [`infra/README.md`](./infra/README.md) and [`.env.example`](./.env.example) for full setup and
operations documentation.

## License

Pagewell is open source under the [MIT License](./LICENSE) (original upstream copyright preserved).
