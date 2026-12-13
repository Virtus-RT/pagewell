# On-call paging: how pages ring

A page should keep ringing until a person acknowledges it, like PagerDuty. This note covers how
Pagewell does that, the flags involved, and why it doesn't use AlarmKit.

## What happens when a page is raised

1. The server sends the paged person a page push (`buildPagePushMessages` in
   `apps/website/src/server/lib/push.ts`):
   - the bundled alarm sound `pagewell-page.caf` (28 s, generated, royalty-free; in
     `apps/expo/assets/sounds/`). Builds without the file fall back to the default sound.
   - `interruptionLevel: "time-sensitive"`, which breaks through Focus but not the silent switch.
   - `collapseId: pagewell-page-<pageId>` (APNs `apns-collapse-id`), so repeats replace the alert on
     screen instead of stacking. The notification service extension also removes any earlier alert
     for the same page.
2. While the page is `triggered`, the on-call worker (every 5 s, in `lib/oncall.ts`) sends the
   same alert again every `ringIntervalSeconds` (group setting, 30–300 s, default 60), up to
   `ringMaxRepeats` times (0–30, default 10). Each repeat plays the sound again.
3. Ringing stops at once on acknowledge or resolve. If a repeat was already in flight, the server
   sends another silent `page.claimed` to clear it.
4. Each escalation level rings the people it pages. With `escalationMode: "fan_out"` (default)
   earlier levels keep ringing; with `"hand_off"` a new level silences them. See below.

The state lives in `oncall_page_recipient.next_ring_at` / `ring_count`. Each repeat is claimed by
ring count and due time, so repeats are idempotent and survive restarts. Repeats are bounded by the
30 s interval floor and the 30-repeat cap, and the page-creation rate limits still apply.

Each person can turn off "Ring until acknowledged" (pages then alert once) or set their own
interval (`GET/PATCH /api/oncall/settings`, MCP `oncall_settings_get` / `oncall_settings_update`,
the app's On call screen, and the dashboard).

## Escalation policy

A group's policy is level 0 plus up to 5 levels in `escalation` (contracts:
`oncallEscalationStepSchema`; runtime: `plannedStep` and `escalatePage` in `lib/oncall.ts`).

- **Level 0** is whoever is on call, or the whole group when nobody is.
- **Levels 1..n** are `{ afterMinutes, target, userIds?, groupId? }`. `afterMinutes` (1–1440) is
  the previous level's acknowledgement timeout. `target` is `next` (next in the rotation),
  `oncall` (whoever is on call here, or in `groupId`, another group in the same team), `people`
  (`userIds`, 1–20 team members, all at once), `group`, or `team`. Create and update reject IDs
  outside the team.
- **`escalationMode`**: `fan_out` (default) keeps earlier levels ringing; `hand_off` silences them
  when a new level starts. Older groups that only had `next` steps used to hand off; they now fan
  out unless set to `hand_off`.
- **`escalationLoops`** (0–3): after the last level, run the policy again from level 0. The last
  level waits as long as the first (`escalation[0].afterMinutes`) before a loop starts.
- **`escalationFinal`** (`none` / `group` / `team`): paged once after the last level and loops,
  after the same wait.
- **Claim = acknowledge.** The status compare-and-set lets only the first acknowledgement win.
  Everyone else's ringing stops and their alert is replaced (same collapse ID) by a passive,
  silent "Claimed by <name>" notice carrying `page.claimed`.
- **Manual Escalate** jumps to the next level now and records who escalated; past the end it pages
  the group (or the team when `escalationFinal` is `team`), at most twice per page and no more
  than once per repeat interval. Acknowledge and escalate stay
  human-only: no agent route or MCP tool.
- **Timeline.** `oncall_page_event` rows become `OncallPageDto.timeline`: `paged` (with `level`,
  `loop`, the people, and `escalatedBy` for manual escalation), `acknowledged`, and `resolved`.
  Pages from before the table fall back to their recipients.

Escalation runs off `oncall_page.escalationStep` and `nextEscalationAt`, claimed by
compare-and-set on the step number, so timers are idempotent and survive restarts. Re-paging
someone already notified (a loop, or a later level naming them) sends a fresh alert and restarts
their repeats.

## Urgency

Pages carry `urgency` (webhooks, agent notifications, the on-call API, MCP `pages_create`,
`pagewell page --urgency` / `notify --oncall --urgency`). `high` (default) is everything above.
`low` sends one ordinary alert (default sound, `active`, never critical) to whoever is on call,
with no repeats and no scheduled escalation. A person escalating a low page upgrades it to
`high`, so it rings and escalates from then on.

## Fallback channels

The push is the only way a page reaches a person. When the phone is off, offline, or the push
service fails, the first person is never reached another way. Fallback channels fix that for
`high` urgency pages (low urgency pages and a person's own test pages never use them).

| Channel | Goes to | Needs |
| --- | --- | --- |
| `email` | the account email | `FALLBACK_EMAIL_FROM` (Amazon SES) |
| `sms` | a verified phone | `FALLBACK_SMS_ORIGINATION_IDENTITY` (AWS End User Messaging) |
| `voice` | a verified phone, a call that reads the page text and says to open Pagewell | `FALLBACK_VOICE_ORIGINATION_IDENTITY` |

A channel is off until its setting is present. With none present nothing changes: no worker work,
no rows, no timeline entries. Email is expected to go live first; SMS and voice ship complete but
stay off until the owner has an AWS sending number.

**The rule.** Each person has minutes without an acknowledgement per channel, counted from when
the push went to them: email 2, SMS 5, voice 10 by default (1–60, or off). A person edits it in the
app (On call, Fallback) or the dashboard (`GET/PATCH /api/oncall/fallback`). Agents get read-only
access (`GET /api/agent/oncall/fallback`, MCP `oncall_fallback_get`, `pagewell oncall fallback`):
verifying a phone and editing contacts or the rule are signed-in human actions.

**Contacts.** Email uses the account address at once. A phone is usable only after the person
enters a one-time code texted to it (`PUT /api/oncall/fallback/phone`, then
`POST .../phone/verify`): the code is 6 digits, expires in 10 minutes, allows 5 tries, and at most
5 codes a day go out per person and 3 a day to one number, 30 seconds apart. A number belongs to
one account. Without SMS configured, phones cannot be verified, so no SMS or call can be sent.
A team admin sees only whether each member has a verified fallback and which channels will fire
(`GET /api/teams/:id/oncall-fallback`, MCP `oncall_fallback_coverage`, `pagewell oncall
fallback-coverage`), never a number.

**Sending.** `lib/fallback.ts` runs a worker every 5 s on the database, like the alarm worker. When
a recipient's delay is over it writes one `oncall_page_fallback` row per page, person and channel
(a unique key), then claims it with a conditional update that also requires the page to still be
`triggered`, `high` and not a test. So each message is sent at most once, never after an
acknowledgement or resolve, and a restart resumes. A failure is recorded and not retried: the next
channel is the retry. A claim older than 10 minutes is marked `failed` (`interrupted`), not resent.
Each attempt shows on the page timeline as a `fallback` entry with the channel, `sent`, `failed` or
`skipped`, and a short reason (`no_verified_phone`, `daily_cap_user`, `provider_error`), never the
number or provider text.

**Limits.** SMS and calls together are capped at `FALLBACK_DAILY_CAP_PER_USER` (10) per person and
`FALLBACK_DAILY_CAP_PER_TEAM` (50) per team in 24 hours; email has no cap.

**Starting at once.** `startFallbackNow(pageId, userId)` in `lib/fallback.ts` is for a recipient no
device could be reached for: their first enabled channel goes now and the others keep their rule's
spacing.

Messages hold the group, the page text and a link to `/dashboard/teams/<team>/pages/<page>`.
Acknowledging stays in the app or the signed-in site; there is no reply or keypress acknowledge.

### Cost

Amazon SES is about $0.10 per 1,000 emails. SMS and voice are priced per message or minute by
destination country, plus a monthly fee for the sending number; read the current figures on the
AWS End User Messaging pricing page before turning them on, and size the daily caps to what you
are willing to spend. The caps bound the worst case: users times `FALLBACK_DAILY_CAP_PER_USER`.

### Operator setup

1. Pick the sender: an address or a domain you control, in the SES region (`FALLBACK_AWS_REGION`,
   default `us-east-1`). In SES, create and verify that identity (for a domain, add the DKIM
   records to its DNS).
2. A new SES account is in the sandbox and can only send to verified addresses. Request production
   access in the SES console before relying on it.
3. Set `FALLBACK_EMAIL_FROM` (for example `Pagewell <pages@example.com>`). Email is now live.
4. For SMS: in AWS End User Messaging SMS, request an origination number (a toll-free number or a
   10DLC number for the US) and complete its registration, which can take days to weeks. New
   accounts are in the SMS sandbox, which only reaches verified destinations: ask AWS to move the
   account out of it. Set `FALLBACK_SMS_ORIGINATION_IDENTITY` to the number, its pool, or a sender
   ID (id or ARN).
5. For calls: the number must be voice capable. Set `FALLBACK_VOICE_ORIGINATION_IDENTITY`.
6. Credentials: the app container cannot reach the EC2 instance role by design
   (`infra/README.md`, "Page fallback"). Create the `pagewell-fallback` IAM user that the stack
   defines, store its key in SSM as `FALLBACK_AWS_ACCESS_KEY_ID` / `FALLBACK_AWS_SECRET_ACCESS_KEY`
   with `infra/scripts/put-env.sh`, and run Production Update.
7. Verify with your own account: add your phone in the app, enter the code, set the rule's email
   to 1 minute, raise a high urgency page to yourself with push off, and check the timeline.

## Time Sensitive Notifications

`interruptionLevel: "time-sensitive"` only breaks through Focus when the app has the
`com.apple.developer.usernotifications.time-sensitive` entitlement (Time Sensitive Notifications
capability on the `xyz.pagewell.app` App ID). Without it iOS delivers pages as ordinary alerts. The
entitlement is in `app.config.ts`; it needs no Apple approval, only the capability enabled on the
App ID (EAS capability sync does this on the next build).

## Critical Alerts

A critical alert plays at full volume through the silent switch and every Focus. It needs the
`com.apple.developer.usernotifications.critical-alerts` entitlement, which Apple grants on request.
Apple grants it for each App ID. The App Store profile Apple issues for `xyz.pagewell.app` does
not carry it (checked 2026-12-13), so store builds leave it out until Apple grants it and the
capability is enabled on the App ID.

It sits behind a build flag:

- **`PAGEWELL_CRITICAL_ALERTS=1`** (build-time env, read in `apps/expo/app.config.ts`) adds the
  entitlement and sets `extra.criticalAlerts`. The development profiles in `apps/expo/eas.json`
  set it. The `production` profile sets `0`, because a store build that asks for the entitlement
  fails to sign. A build made without it leaves the entitlement out.
- With the flag on, the app's On call screen shows a Critical Alerts row that opens an
  explanation screen (`app/critical-alerts.tsx`). That screen asks iOS for `allowCriticalAlerts`.
  With the flag off, the app never asks and reports `unavailable`.
- The app reports the permission (`authorized`, `denied`, `notDetermined`, `unavailable`) when
  it registers and whenever the On call screen loads (`POST /api/devices/alert-settings`).
- The server sends `interruptionLevel: "critical"` and
  `sound: { critical: true, name: "pagewell-page.caf", volume: 1 }` only to devices that reported
  `authorized`. Every other device gets time-sensitive plus the alarm sound. No server flag is
  needed.

### The first build with it on

1. Enabling the capability invalidated the `xyz.pagewell.app` provisioning profiles (App Store and
   ad hoc). The first build of each kind has to regenerate its profile: run `eas build`
   interactively and sign in to Apple when it asks. If signing reports a missing critical-alerts
   entitlement, the build used an old profile.
2. Build, install, open On call › Critical Alerts › Allow, and send a test page with the phone on
   silent.

## Android

Android has no Critical Alerts, time-sensitive level, or APNs collapse ID. The server sends Android
devices the same page over FCM with the channel `pagewell-pages-<sound>` (`androidSoundChannelId`
in `lib/push.ts`; a `low` page uses `pagewell-messages`), and the app's native code in
`apps/expo/plugins/android/notifications/` does the rest:

- `PagewellChannels.kt` creates one high-importance channel per page sound, because Android fixes a
  channel's sound when it creates the channel. The sound plays as an alarm, and the channel asks to
  bypass Do Not Disturb, which Android allows only once the user grants it.
- `PagewellFirebaseMessagingService.kt` posts every page alert with the tag `pagewell-page-<pageId>`,
  so a repeat replaces the previous alert like the iOS collapse ID. A silent `page.claimed` cancels
  that entry.
- `PagewellNotificationsService.kt` adds a full-screen intent (`PagewellAlertActivity`,
  `USE_FULL_SCREEN_INTENT`), so a page opens over the lock screen.
- Critical Alerts stay iOS-only. The app never shows the Critical Alerts row on Android and reports
  `unavailable`, and the server never sends an Android device a critical alert.

## Why not AlarmKit

AlarmKit (iOS 26+) alarms do break through silent mode and Focus without a special entitlement.
They only need `NSAlarmKitUsageDescription` and the user's permission. But AlarmKit can't be
triggered reliably from a push, so Pagewell doesn't use it:

- There is no push type or push-to-start token for alarms. `AlarmManager.schedule` can only be
  called from the app's own process.
  ([AlarmManager](https://developer.apple.com/documentation/alarmkit/alarmmanager))
- A Notification Service Extension only rewrites content, and AlarmKit isn't documented as usable
  from extensions. A Live Activity push runs no app code. Silent background pushes are throttled,
  are never guaranteed to arrive (Apple DTS), and stop entirely after the user force-quits the app.
  ([forum thread 835645](https://developer.apple.com/forums/thread/835645),
  [background updates](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app))
- Apple positions alarms for countdowns and scheduled alerts, "not a replacement for … critical
  alerts or time-sensitive notifications."
  ([WWDC25 "Wake up to the AlarmKit API"](https://developer.apple.com/videos/play/wwdc2025/230/))
  A pager built on it is a review risk.
- Developers report alarms firing late or not at all on locked devices on iOS 26, and more
  issues in the iOS 27 betas.

An alarm that only rings when iOS happens to wake the app would be worse than a dependable
time-sensitive alert, so Critical Alerts is the path for ringing through silent mode. PushKit and
CallKit "fake calls" are not used either: App Review rejects them for anything other than VoIP.
