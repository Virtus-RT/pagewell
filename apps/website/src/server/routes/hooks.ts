import { createHash, createHmac } from "node:crypto";
import {
  DEVICE_PLATFORMS,
  INBOUND_FORMATS,
  type InboundFormat,
  isPushPlatform,
  QUIET_PUSH_OUTCOMES,
  type WebhookRequest,
  type WebhookResponse,
  webhookRequestSchema,
} from "@pagewell/contracts";
import { and, count, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db";
import {
  device,
  event,
  interaction,
  liveActivity,
  liveActivityOperation,
  oncallGroup,
  service as serviceTable,
  user as userTable,
} from "../db/schema";
import { env } from "../env";
import { failureBucket, track } from "../lib/analytics";
import { resolveNotificationApp } from "../lib/apps";
import { getBilling } from "../lib/billing";
import { claimEventRedrive } from "../lib/event-delivery";
import { newId } from "../lib/id";
import { looksNative, recognizeGeneric, recognizeVendor, toInboundRequest } from "../lib/inbound";
import { notificationDelivery, registerFeedbackTarget } from "../lib/notification-feedback";
import { supersedeEarlierEvents } from "../lib/notification-updates";
import { idempotentPageConflict, memberGroup } from "../lib/oncall";
import { resolveProjectForDelivery } from "../lib/projects";
import {
  buildInteractionPushMessages,
  buildNotificationWithdrawalPushMessages,
  buildPushMessages,
  resolveNotification,
  sendPushMessages,
} from "../lib/push";
import { applyQuiet } from "../lib/quiet";
import { matchesAnyRootSignature } from "../lib/root-keys";
import { sendTeamNotification, teamRecipientConflict } from "../lib/team-notifications";
import { encryptCallbackToken, hashWebhookToken } from "../lib/token";
import { ingestRecognized, recordServiceAlert, resolveFromService } from "./hooks-inbound";
import { raisePageFor } from "./oncall";

type EventRow = typeof event.$inferSelect;

/**
 * Lock-screen response credential for one device. Each device gets its own,
 * so a response is attributed to the device whose push carried the token
 * rather than to whichever device id the caller names.
 */
function deviceResponseToken(secret: string, interactionId: string, deviceId: string): string {
  return createHmac("sha256", secret)
    .update("pagewell:interaction-device-response:v1\0", "utf8")
    .update(interactionId, "utf8")
    .update("\0", "utf8")
    .update(deviceId, "utf8")
    .digest("base64url");
}

export function interactionDeviceResponseToken(interactionId: string, deviceId: string): string {
  return deviceResponseToken(env.BETTER_AUTH_SECRET, interactionId, deviceId);
}

export function verifyInteractionDeviceResponseToken(
  supplied: string,
  interactionId: string,
  deviceId: string,
): boolean {
  return matchesAnyRootSignature(supplied, (secret) =>
    deviceResponseToken(secret, interactionId, deviceId),
  );
}

function hashRequest(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/** What a recognised tool's notification adds to its answer; Pagewell's own JSON adds nothing. */
function notifiedAs(format: string | null): { format?: InboundFormat; action?: "notify" } {
  const known = INBOUND_FORMATS.find((candidate) => candidate === format);
  return known && known !== "pagewell" ? { format: known, action: "notify" } : {};
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Per-minute service and account windows for webhook notifications. Runs
 * synchronously inside the insert's transaction.
 */
function webhookRateLimited(
  tx: Tx,
  svc: typeof serviceTable.$inferSelect,
  billing: Awaited<ReturnType<typeof getBilling>>,
): "service" | "account" | null {
  const since = new Date(Date.now() - 60_000);
  const serviceUsage = tx
    .select({ value: count() })
    .from(event)
    .where(and(eq(event.serviceId, svc.id), gte(event.createdAt, since)))
    .get();
  if ((serviceUsage?.value ?? 0) >= billing.limits.servicePerMinute) return "service";
  const accountEventUsage = tx
    .select({ value: count() })
    .from(event)
    .innerJoin(serviceTable, eq(event.serviceId, serviceTable.id))
    .where(and(eq(serviceTable.userId, svc.userId), gte(event.createdAt, since)))
    .get();
  const accountInteractionUsage = tx
    .select({ value: count() })
    .from(interaction)
    .where(and(eq(interaction.userId, svc.userId), gte(interaction.createdAt, since)))
    .get();
  const accountActivityUsage = tx
    .select({ value: count() })
    .from(liveActivityOperation)
    .innerJoin(liveActivity, eq(liveActivity.id, liveActivityOperation.activityId))
    .where(and(eq(liveActivity.userId, svc.userId), gte(liveActivityOperation.createdAt, since)))
    .get();
  if (
    (accountEventUsage?.value ?? 0) +
      (accountInteractionUsage?.value ?? 0) +
      (accountActivityUsage?.value ?? 0) >=
    billing.limits.accountPerMinute
  ) {
    return "account";
  }
  return null;
}

function replayResponse(row: EventRow): {
  body: WebhookResponse;
  status: 200 | 202 | 502;
} {
  if (row.status === "processing") {
    return {
      body: {
        ok: true,
        eventId: row.id,
        delivered: row.deliveredCount,
        idempotent: true,
        message: "The original request is still processing.",
        ...notifiedAs(row.format),
      },
      status: 202,
    };
  }
  if (row.status === "failed") {
    return {
      body: {
        ok: false,
        error: row.error ?? "Push delivery failed",
      },
      status: 502,
    };
  }
  const quiet = QUIET_PUSH_OUTCOMES.find((outcome) => outcome === row.status);
  return {
    body: {
      ok: true,
      eventId: row.id,
      delivered: row.deliveredCount,
      idempotent: true,
      ...(row.status === "no_devices"
        ? { message: "No active iOS or Android devices are registered for this account." }
        : {}),
      ...(quiet ? { quiet } : {}),
      ...notifiedAs(row.format),
    },
    status: 200,
  };
}

export const hooksRoute = new Hono()
  .post("/:token", async (c) => {
    const token = c.req.param("token");
    const [match] = await db
      .select({ service: serviceTable, owner: userTable })
      .from(serviceTable)
      .innerJoin(userTable, eq(serviceTable.userId, userTable.id))
      .where(eq(serviceTable.tokenHash, hashWebhookToken(token)))
      .limit(1);
    if (!match) {
      return c.json<WebhookResponse>({ ok: false, error: "Unknown webhook" }, 404);
    }
    const svc = match.service;

    // One URL takes Pagewell's own JSON, what a monitoring tool Pagewell knows posts,
    // and anything else on a best-effort basis. Pagewell's own JSON keeps its
    // strict validation, so a mistake in it is reported instead of delivered.
    const rawBody = await c.req.text();
    const inbound = toInboundRequest(c.req.raw.headers, rawBody);
    const native = webhookRequestSchema.safeParse(inbound.body);
    const invalid = () =>
      c.json<WebhookResponse>(
        { ok: false, error: "Invalid payload", issues: native.success ? [] : native.error.issues },
        400,
      );
    let recognized = recognizeVendor(inbound);
    if (!recognized && !native.success) {
      // Broken JSON, or a near miss of Pagewell's own format, is the sender's bug.
      const brokenJson = inbound.body === undefined && /^[[{]/.test(rawBody.trim());
      if (brokenJson || looksNative(inbound.body)) return invalid();
      recognized = recognizeGeneric(inbound);
      if (recognized.result.kind === "ignored") return invalid();
    }
    let format: InboundFormat = "pagewell";
    let data: WebhookRequest;
    if (recognized) {
      const outcome = await ingestRecognized(svc, recognized);
      if (outcome.kind === "response") {
        if (!outcome.body.ok && outcome.body.retryAfterSeconds) {
          c.header("Retry-After", String(outcome.body.retryAfterSeconds));
        }
        return c.json<WebhookResponse>(outcome.body, outcome.status);
      }
      // The service notifies its owner: the rest of the handler delivers it.
      const converted = webhookRequestSchema.safeParse(outcome.request);
      if (!converted.success) return invalid();
      format = outcome.format;
      data = converted.data;
    } else if (native.success) {
      data = native.data;
    } else {
      return invalid();
    }
    const parsed = { data };

    const rawIdempotencyKey = c.req.header("Idempotency-Key");
    const idempotencyKey = rawIdempotencyKey?.trim() || undefined;
    if (rawIdempotencyKey !== undefined && (!idempotencyKey || idempotencyKey.length > 200)) {
      return c.json<WebhookResponse>(
        { ok: false, error: "Idempotency-Key must contain between 1 and 200 characters" },
        400,
      );
    }

    // A request pages when it names a group or its service pages one. (A
    // recognised tool's request to such a service was handled above.)
    // An explicit `recipient` overrides the service's paging default.
    const groupId =
      parsed.data.oncall ??
      (format === "pagewell" && !parsed.data.recipient ? svc.oncallGroupId : null);
    if (parsed.data.urgency && !groupId) {
      return c.json<WebhookResponse>({ ok: false, error: "urgency needs oncall" }, 400);
    }
    if ((parsed.data.action || parsed.data.dedupKey) && !groupId) {
      return c.json<WebhookResponse>({ ok: false, error: "action and dedupKey need oncall" }, 400);
    }
    if (
      (parsed.data.priority || parsed.data.key || parsed.data.pictureUrl) &&
      (groupId || parsed.data.response)
    ) {
      return c.json<WebhookResponse>(
        {
          ok: false,
          error: "priority, key and pictureUrl apply to plain notifications, not pages or prompts",
        },
        400,
      );
    }
    if (parsed.data.callback && (groupId || parsed.data.response)) {
      return c.json<WebhookResponse>(
        {
          ok: false,
          error: groupId
            ? "callback cannot be combined with oncall"
            : "callback is for plain notifications; use response.callback on a prompt",
        },
        400,
      );
    }
    if (parsed.data.recipient) {
      const conflict = teamRecipientConflict(parsed.data);
      if (conflict) return c.json<WebhookResponse>({ ok: false, error: conflict }, 400);
      let serviceTeamId: string | null = null;
      if (svc.oncallGroupId) {
        const [group] = await db
          .select({ teamId: oncallGroup.teamId })
          .from(oncallGroup)
          .where(eq(oncallGroup.id, svc.oncallGroupId))
          .limit(1);
        serviceTeamId = group?.teamId ?? null;
      }
      const sent = await sendTeamNotification({
        sender: { userId: svc.userId, ref: svc.id, serviceTitle: svc.title, serviceTeamId },
        recipient: parsed.data.recipient,
        content: {
          title: parsed.data.title ?? svc.title,
          body: parsed.data.body,
          ...(parsed.data.url ? { url: parsed.data.url } : {}),
          ...(parsed.data.summary !== undefined ? { summary: parsed.data.summary } : {}),
          ...(parsed.data.bodyFormat ? { bodyFormat: parsed.data.bodyFormat } : {}),
        },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (!sent.ok) {
        if (sent.retryAfterSeconds) c.header("Retry-After", String(sent.retryAfterSeconds));
        return c.json<WebhookResponse>(
          {
            ok: false,
            error: sent.error,
            ...(sent.retryAfterSeconds ? { retryAfterSeconds: sent.retryAfterSeconds } : {}),
          },
          sent.status,
        );
      }
      return c.json<WebhookResponse>(
        {
          ok: true,
          eventId: sent.body.id,
          delivered: sent.body.accepted,
          team: sent.body.team,
          reached: sent.body.reached,
          ...(sent.body.idempotent ? { idempotent: true } : {}),
          ...(sent.body.message ? { message: sent.body.message } : {}),
        },
        sent.status,
      );
    }
    if (groupId) {
      if (parsed.data.deviceIds || parsed.data.response) {
        return c.json<WebhookResponse>(
          { ok: false, error: "oncall cannot be combined with deviceIds or response" },
          400,
        );
      }
      const dedupKey = parsed.data.dedupKey ?? idempotencyKey;
      if (parsed.data.action === "resolve") {
        if (!dedupKey) {
          return c.json<WebhookResponse>({ ok: false, error: "resolve needs dedupKey" }, 400);
        }
        if (!(await memberGroup(groupId, svc.userId))) {
          return c.json<WebhookResponse>({ ok: false, error: "On-call group not found" }, 404);
        }
        const resolved = await resolveFromService(svc, groupId, {
          key: dedupKey,
          dedupKey,
          title: parsed.data.title ?? svc.title,
          format: "pagewell",
        });
        return c.json<WebhookResponse>(resolved.body, resolved.status);
      }
      // Pages merge on their dedup key, so an Idempotency-Key retry folds into
      // the open page instead of paging again. A retry with a different
      // payload is a client error, as on the non-paging path; a `dedupKey`
      // says the sender wants the merge whatever the payload.
      const pageInput = {
        title: parsed.data.title ?? svc.title,
        body: parsed.data.body,
        ...(parsed.data.url ? { url: parsed.data.url } : {}),
        ...(parsed.data.appId ? { appId: parsed.data.appId } : {}),
        ...(dedupKey ? { dedupKey } : {}),
        ...(parsed.data.urgency ? { urgency: parsed.data.urgency } : {}),
      };
      if (
        idempotencyKey &&
        !parsed.data.dedupKey &&
        (await idempotentPageConflict(svc.userId, groupId, pageInput))
      ) {
        return c.json<WebhookResponse>(
          { ok: false, error: "Idempotency-Key was already used with a different payload" },
          409,
        );
      }
      const paged = await raisePageFor(svc.userId, groupId, pageInput, svc.title);
      if (!paged.ok) {
        const retryAfterSeconds =
          "retryAfterSeconds" in paged ? paged.retryAfterSeconds : undefined;
        if (retryAfterSeconds) c.header("Retry-After", String(retryAfterSeconds));
        return c.json<WebhookResponse>(
          {
            ok: false,
            error: paged.error,
            ...("code" in paged && paged.code ? { code: paged.code } : {}),
            ...("issues" in paged ? { issues: paged.issues } : {}),
            ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
          },
          paged.status,
        );
      }
      track({
        name: "webhook_received",
        userId: svc.userId,
        serviceId: svc.id,
        outcome: "oncall",
      });
      await recordServiceAlert({
        serviceId: svc.id,
        format: "pagewell",
        action: "trigger",
        key: dedupKey ?? "",
        title: pageInput.title,
        severity: null,
        outcome: paged.body.deduplicated ? "merged" : "paged",
        pageId: paged.body.page.id,
        test: false,
      });
      return c.json<WebhookResponse>(
        {
          ok: true,
          eventId: paged.body.page.id,
          pageId: paged.body.page.id,
          delivered: paged.body.accepted,
          ...(paged.body.message ? { message: paged.body.message } : {}),
          ...(paged.body.deduplicated ? { deduplicated: true } : {}),
          format: "pagewell",
          action: "trigger",
        },
        paged.status,
      );
    }

    const requestHash = hashRequest(parsed.data);
    let redrive: EventRow | null = null;
    if (idempotencyKey) {
      const [existing] = await db
        .select()
        .from(event)
        .where(and(eq(event.serviceId, svc.id), eq(event.idempotencyKey, idempotencyKey)))
        .limit(1);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          return c.json<WebhookResponse>(
            { ok: false, error: "Idempotency-Key was already used with a different payload" },
            409,
          );
        }
        // A failed delivery, or one that died before sending, is delivered again.
        redrive = await claimEventRedrive(existing);
        if (!redrive) {
          const [current] = await db.select().from(event).where(eq(event.id, existing.id)).limit(1);
          const replay = replayResponse(current ?? existing);
          return c.json(replay.body, replay.status);
        }
      }
    }

    if (parsed.data.appId) {
      if (parsed.data.response) {
        return c.json<WebhookResponse>(
          { ok: false, error: "appId cannot be combined with response" },
          400,
        );
      }
      const appResolution = await resolveNotificationApp(
        svc.userId,
        parsed.data.appId,
        parsed.data.url,
      );
      if (!appResolution.ok) {
        return c.json<WebhookResponse>({ ok: false, error: appResolution.error }, 400);
      }
    }

    const billing = getBilling();
    track({
      name: "webhook_received",
      userId: svc.userId,
      serviceId: svc.id,
      plan: billing.plan,
    });

    let targetedDevices: (typeof device.$inferSelect)[] | undefined;
    if (parsed.data.deviceIds) {
      const selected = await db
        .select()
        .from(device)
        .where(and(eq(device.userId, svc.userId), inArray(device.id, parsed.data.deviceIds)));
      if (selected.length !== parsed.data.deviceIds.length) {
        return c.json<WebhookResponse>({ ok: false, error: "Invalid device selection" }, 400);
      }
      targetedDevices = selected.filter(
        (registeredDevice) => registeredDevice.active && isPushPlatform(registeredDevice.platform),
      );
    }

    // Resolved after the idempotency replay checks above and before the
    // insert below, so replays keep their originally stored project and a
    // full account never fails the delivery.
    const projectResolution = redrive
      ? { projectId: redrive.projectId }
      : parsed.data.project
        ? await resolveProjectForDelivery(svc.userId, parsed.data.project)
        : { projectId: null };

    const resolved = resolveNotification(svc, parsed.data);
    // An app notification opens the app (at `url` when given); the service's
    // default URL may point elsewhere, so it never applies here.
    if (parsed.data.appId) {
      if (parsed.data.url) resolved.url = parsed.data.url;
      else delete resolved.url;
    }
    const eventId = redrive?.id ?? newId("evt");
    const createdAt = new Date();
    const eventValues: typeof event.$inferInsert = {
      id: eventId,
      serviceId: svc.id,
      title: resolved.title,
      body: resolved.body,
      imageUrl: resolved.imageUrl ?? null,
      url: resolved.url ?? null,
      status: "processing",
      deliveredCount: 0,
      error: null,
      idempotencyKey: idempotencyKey ?? null,
      requestHash: idempotencyKey ? requestHash : null,
      projectId: projectResolution.projectId,
      bodyFormat: parsed.data.bodyFormat ?? null,
      summary: parsed.data.summary ?? null,
      appId: parsed.data.appId ?? null,
      format: format === "pagewell" ? null : format,
      updateKey: parsed.data.key ?? null,
      pictureUrl: parsed.data.pictureUrl ?? null,
      createdAt,
    };

    let limited: "service" | "account" | null;
    try {
      // Count and insert in one synchronous transaction: no other request
      // can run between them, so a concurrent burst cannot all pass the
      // count before any of them has inserted.
      limited = redrive
        ? null
        : db.transaction((tx) => {
            const reason = webhookRateLimited(tx, svc, billing);
            if (!reason) tx.insert(event).values(eventValues).run();
            return reason;
          });
    } catch (error) {
      if (idempotencyKey) {
        const [existing] = await db
          .select()
          .from(event)
          .where(and(eq(event.serviceId, svc.id), eq(event.idempotencyKey, idempotencyKey)))
          .limit(1);
        if (existing?.requestHash === requestHash) {
          const replay = replayResponse(existing);
          return c.json(replay.body, replay.status);
        }
        // A concurrent request with the same key but another payload won.
        if (existing) {
          return c.json<WebhookResponse>(
            { ok: false, error: "Idempotency-Key was already used with a different payload" },
            409,
          );
        }
      }
      throw error;
    }
    if (limited) {
      c.header("Retry-After", "60");
      track({
        name: "webhook_rate_limited",
        userId: svc.userId,
        serviceId: svc.id,
        plan: billing.plan,
        outcome: limited,
      });
      return c.json<WebhookResponse>(
        {
          ok: false,
          error:
            limited === "service" ? "Service rate limit exceeded" : "Account rate limit exceeded",
          retryAfterSeconds: 60,
        },
        429,
      );
    }

    if (!parsed.data.response) {
      await registerFeedbackTarget({
        notificationId: eventId,
        userId: svc.userId,
        ...(parsed.data.callback ? { callback: parsed.data.callback } : {}),
        fallback:
          svc.feedbackCallbackUrl && svc.feedbackCallbackTokenCiphertext
            ? { url: svc.feedbackCallbackUrl, tokenCiphertext: svc.feedbackCallbackTokenCiphertext }
            : null,
      });
    }

    let devices: (typeof device.$inferSelect)[];
    if (targetedDevices) {
      devices = targetedDevices;
    } else {
      devices = await db
        .select()
        .from(device)
        .where(
          and(
            eq(device.userId, svc.userId),
            eq(device.active, true),
            inArray(device.platform, DEVICE_PLATFORMS),
          ),
        )
        .orderBy(desc(device.lastSeenAt));
    }

    let interactionId: string | undefined;
    let interactionActionDigest: string | undefined;
    let interactionExpiresAt: Date | undefined;
    const [redriven] =
      redrive && parsed.data.response
        ? await db.select().from(interaction).where(eq(interaction.eventId, redrive.id)).limit(1)
        : [];
    if (redriven) {
      // A re-driven event resends the interaction it already has.
      devices = devices.filter(
        (registeredDevice) => registeredDevice.interactionSchemaVersion === 1,
      );
      interactionId = redriven.id;
      interactionActionDigest = redriven.actionDigest;
      interactionExpiresAt = redriven.expiresAt;
    } else if (parsed.data.response) {
      devices = devices.filter(
        (registeredDevice) => registeredDevice.interactionSchemaVersion === 1,
      );
      const response = parsed.data.response;
      interactionId = newId("int");
      interactionExpiresAt = new Date(Date.now() + response.expiresInSeconds * 1000);
      const kind = response.type === "text" ? "reply" : response.type;
      const choices =
        kind === "approval" ? ["approve", "deny"] : kind === "yes_no" ? ["yes", "no"] : ["reply"];
      interactionActionDigest = hashRequest({
        interactionId,
        title: resolved.title,
        prompt: resolved.body,
        kind,
        choices,
        url: resolved.url ?? null,
      });
      await db.insert(interaction).values({
        id: interactionId,
        userId: svc.userId,
        requesterServiceId: svc.id,
        eventId,
        title: resolved.title,
        prompt: resolved.body,
        kind,
        status: "pending",
        choices,
        url: resolved.url ?? null,
        imageUrl: resolved.imageUrl ?? null,
        correlationId: response.correlationId ?? null,
        actionDigest: interactionActionDigest,
        callbackUrl: response.callback?.url ?? null,
        callbackTokenCiphertext: response.callback
          ? encryptCallbackToken(response.callback.token)
          : null,
        callbackStatus: response.callback ? "pending" : null,
        callbackNextAttemptAt: response.callback ? new Date() : null,
        expiresAt: interactionExpiresAt,
        createdAt: new Date(),
      });
    }

    if (devices.length === 0) {
      await db.update(event).set({ status: "no_devices" }).where(eq(event.id, eventId));
      if (parsed.data.key) {
        await supersedeEarlierEvents(svc.id, parsed.data.key, { id: eventId, createdAt });
      }
      track({
        name: "webhook_delivered",
        userId: svc.userId,
        serviceId: svc.id,
        plan: billing.plan,
        outcome: "no_devices",
      });
      return c.json<WebhookResponse>({
        ok: true,
        eventId,
        delivered: 0,
        ...(parsed.data.response
          ? {
              response: {
                status: "pending",
                expiresAt: (interactionExpiresAt as Date).toISOString(),
              },
            }
          : {}),
        message: [
          "No active iOS or Android devices are registered for this account.",
          projectResolution.message,
        ]
          .filter(Boolean)
          .join(" "),
        ...notifiedAs(format),
      });
    }

    const interactionResponse = parsed.data.response;
    const quiet = interactionResponse
      ? undefined
      : await applyQuiet({
          userId: svc.userId,
          serviceId: svc.id,
          projectId: projectResolution.projectId,
          notification: { kind: "event", id: eventId, sourceName: resolved.title },
        });
    if (quiet?.skipPush) {
      return c.json<WebhookResponse>({
        ok: true,
        eventId,
        delivered: 0,
        quiet: quiet.outcome,
        message: quiet.message,
        ...notifiedAs(format),
      });
    }
    const messages = interactionResponse
      ? devices.flatMap((registeredDevice) =>
          buildInteractionPushMessages({
            to: [registeredDevice.expoPushToken],
            interactionId: interactionId as string,
            eventId,
            kind: interactionResponse.type === "text" ? "reply" : interactionResponse.type,
            title: resolved.title,
            prompt: resolved.body,
            actionDigest: interactionActionDigest as string,
            responseToken: interactionDeviceResponseToken(
              interactionId as string,
              registeredDevice.id,
            ),
            imageUrl: resolved.imageUrl,
            url: resolved.url,
          }),
        )
      : buildPushMessages({
          to: devices.map((registeredDevice) => registeredDevice.expoPushToken),
          eventId,
          serviceId: svc.id,
          ...(projectResolution.projectId ? { projectId: projectResolution.projectId } : {}),
          ...(parsed.data.appId ? { appId: parsed.data.appId } : {}),
          ...(parsed.data.key ? { updateKey: parsed.data.key } : {}),
          resolved,
        });
    const result = await sendPushMessages(quiet ? quiet.shape(messages) : messages);

    if (result.staleTokens.length > 0) {
      await db
        .update(device)
        .set({ active: false })
        .where(inArray(device.expoPushToken, result.staleTokens));
      track({
        name: "device_deactivated_stale",
        userId: svc.userId,
        plan: billing.plan,
        outcome: "webhook",
        value: result.staleTokens.length,
      });
    }

    const status =
      result.accepted === messages.length
        ? "accepted"
        : result.accepted > 0
          ? "partial"
          : result.retrying
            ? "processing"
            : "failed";
    const pushError = result.errors.length > 0 ? result.errors.join("; ").slice(0, 1000) : null;

    await db
      .update(event)
      .set({ status, deliveredCount: result.accepted, error: pushError })
      .where(eq(event.id, eventId));
    if (interactionId) {
      await db
        .update(interaction)
        .set({ acceptedCount: result.accepted })
        .where(eq(interaction.id, interactionId));
    }

    if (result.accepted === 0 && result.retrying) {
      return c.json<WebhookResponse>(
        {
          ok: true,
          eventId,
          delivered: 0,
          ...(parsed.data.response
            ? {
                response: {
                  status: "pending",
                  expiresAt: (interactionExpiresAt as Date).toISOString(),
                },
              }
            : {}),
          message: "The push service is unavailable. Pagewell retries delivery for up to an hour.",
          ...notifiedAs(format),
        },
        202,
      );
    }

    if (result.accepted === 0) {
      track({
        name: "webhook_failed",
        userId: svc.userId,
        serviceId: svc.id,
        plan: billing.plan,
        outcome: failureBucket(result.errors[0]),
        metadata: { targets: messages.length },
      });
      // Provider errors can embed the recipient push token, so they stay in the
      // owner-only event log rather than the webhook caller's response.
      return c.json<WebhookResponse>({ ok: false, error: "Push delivery failed" }, 502);
    }

    // A failed send leaves the earlier notification on the devices, so the
    // inbox keeps showing it until an update actually goes out.
    if (parsed.data.key) {
      await supersedeEarlierEvents(svc.id, parsed.data.key, { id: eventId, createdAt });
    }

    track({
      name: "webhook_delivered",
      userId: svc.userId,
      serviceId: svc.id,
      plan: billing.plan,
      outcome: status,
      value: result.accepted,
      metadata: { targets: messages.length },
    });
    track({
      name: "notification_sent",
      userId: svc.userId,
      serviceId: svc.id,
      plan: billing.plan,
      outcome: "webhook",
      value: result.accepted,
    });

    return c.json<WebhookResponse>({
      ok: true,
      eventId,
      delivered: result.accepted,
      ...(parsed.data.response
        ? {
            response: {
              status: "pending",
              expiresAt: (interactionExpiresAt as Date).toISOString(),
            },
          }
        : {}),
      ...(projectResolution.message ? { message: projectResolution.message } : {}),
      ...(quiet?.outcome ? { quiet: quiet.outcome } : {}),
      ...notifiedAs(format),
    });
  })
  .get("/:token/events/:eventId", async (c) => {
    const [row] = await db
      .select({ interaction })
      .from(interaction)
      .innerJoin(serviceTable, eq(interaction.requesterServiceId, serviceTable.id))
      .where(
        and(
          eq(serviceTable.tokenHash, hashWebhookToken(c.req.param("token"))),
          eq(interaction.eventId, c.req.param("eventId")),
        ),
      )
      .limit(1);
    if (!row) return c.json({ ok: false, error: "Event response not found" }, 404);
    const item = await expireIfNeededForWebhook(row.interaction);
    return c.json({
      ok: true,
      event: {
        id: c.req.param("eventId"),
        response: {
          status: item.status,
          action: item.kind === "reply" ? (item.response ? "reply" : null) : item.response,
          text: item.kind === "reply" ? item.response : null,
          correlationId: item.correlationId,
          respondedAt: item.respondedAt?.toISOString() ?? null,
          expiresAt: item.expiresAt.toISOString(),
        },
      },
    });
  })
  .get("/:token/events/:eventId/delivery", async (c) => {
    const [owner] = await db
      .select({ userId: serviceTable.userId })
      .from(event)
      .innerJoin(serviceTable, eq(event.serviceId, serviceTable.id))
      .where(
        and(
          eq(event.id, c.req.param("eventId")),
          eq(serviceTable.tokenHash, hashWebhookToken(c.req.param("token"))),
        ),
      )
      .limit(1);
    const delivery = owner && (await notificationDelivery(owner.userId, c.req.param("eventId")));
    if (!delivery) return c.json({ ok: false, error: "Event not found" }, 404);
    return c.json({ ok: true, delivery });
  })
  .post("/:token/events/:eventId/cancel", async (c) => {
    const [row] = await db
      .update(interaction)
      .set({ status: "canceled", canceledAt: new Date() })
      .where(
        and(
          eq(interaction.eventId, c.req.param("eventId")),
          eq(interaction.status, "pending"),
          inArray(
            interaction.requesterServiceId,
            db
              .select({ id: serviceTable.id })
              .from(serviceTable)
              .where(eq(serviceTable.tokenHash, hashWebhookToken(c.req.param("token")))),
          ),
        ),
      )
      .returning();
    if (!row) return c.json({ ok: false, error: "Pending event response not found" }, 404);
    return c.json({ ok: true, eventId: c.req.param("eventId"), status: "canceled" });
  })
  .post("/:token/events/:eventId/withdraw", async (c) => {
    const eventId = c.req.param("eventId");
    const [match] = await db
      .select({ event, service: serviceTable })
      .from(event)
      .innerJoin(serviceTable, eq(event.serviceId, serviceTable.id))
      .where(
        and(
          eq(event.id, eventId),
          eq(serviceTable.tokenHash, hashWebhookToken(c.req.param("token"))),
        ),
      )
      .limit(1);
    if (!match) return c.json({ ok: false, error: "Event not found" }, 404);

    if (match.event.status === "processing" || match.event.status === "withdraw_processing") {
      return c.json({ ok: false, error: "Event is still processing" }, 409);
    }
    if (match.event.status === "withdrawn" || match.event.status === "withdraw_partial") {
      return c.json({
        ok: true,
        eventId,
        status: match.event.status,
        accepted: 0,
        idempotent: true,
      });
    }

    const [claimed] = await db
      .update(event)
      .set({ status: "withdraw_processing" })
      .where(and(eq(event.id, eventId), eq(event.status, match.event.status)))
      .returning({ id: event.id });
    if (!claimed) return c.json({ ok: false, error: "Withdrawal already in progress" }, 409);

    try {
      const result = await pushWithdrawalCommand(match.service.userId, eventId);

      if (result.targets === 0) {
        await markEventWithdrawn(eventId, "withdrawn");
        return c.json({ ok: true, eventId, status: "withdrawn", accepted: 0 });
      }

      if (result.accepted === 0) {
        await restoreEventAfterFailedWithdrawal(eventId, match.event.status);
        return c.json({ ok: false, error: "Withdrawal delivery failed" }, 502);
      }

      const status = result.accepted === result.targets ? "withdrawn" : "withdraw_partial";
      await markEventWithdrawn(eventId, status);
      return c.json({ ok: true, eventId, status, accepted: result.accepted });
    } catch (error) {
      await restoreEventAfterFailedWithdrawal(eventId, match.event.status);
      throw error;
    }
  });

/**
 * Sends the silent `notification.withdraw` command for `notificationId` to
 * every active iOS and Android device of `userId`, deactivating tokens Expo reports as
 * stale. Shared by webhook and agent-token withdrawals.
 */
export async function pushWithdrawalCommand(
  userId: string,
  notificationId: string,
): Promise<{ targets: number; accepted: number }> {
  const devices = await db
    .select()
    .from(device)
    .where(
      and(
        eq(device.userId, userId),
        eq(device.active, true),
        inArray(device.platform, DEVICE_PLATFORMS),
      ),
    );
  const messages = buildNotificationWithdrawalPushMessages(
    devices.map((registeredDevice) => registeredDevice.expoPushToken),
    notificationId,
  );
  if (messages.length === 0) return { targets: 0, accepted: 0 };
  const result = await sendPushMessages(messages);
  if (result.staleTokens.length > 0) {
    await db
      .update(device)
      .set({ active: false })
      .where(inArray(device.expoPushToken, result.staleTokens));
  }
  return { targets: messages.length, accepted: result.accepted };
}

async function markEventWithdrawn(eventId: string, status: string): Promise<void> {
  await Promise.all([
    db.update(event).set({ status }).where(eq(event.id, eventId)),
    // A withdrawn notification must not linger as an unread inbox item.
    db
      .update(event)
      .set({ readAt: new Date() })
      .where(and(eq(event.id, eventId), isNull(event.readAt))),
    db
      .update(interaction)
      .set({ status: "canceled", canceledAt: new Date() })
      .where(and(eq(interaction.eventId, eventId), eq(interaction.status, "pending"))),
  ]);
}

async function restoreEventAfterFailedWithdrawal(eventId: string, status: string): Promise<void> {
  await db
    .update(event)
    .set({ status })
    .where(and(eq(event.id, eventId), eq(event.status, "withdraw_processing")));
}

async function expireIfNeededForWebhook(row: typeof interaction.$inferSelect) {
  if (row.status !== "pending" || row.expiresAt > new Date()) return row;
  const [expired] = await db
    .update(interaction)
    .set({ status: "expired" })
    .where(and(eq(interaction.id, row.id), eq(interaction.status, "pending")))
    .returning();
  return expired ?? row;
}
