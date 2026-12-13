const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const SCHEDULED_STATUSES = ["upcoming", "history", "all"];

/** Flags only `heartbeats` and `scheduled` take; the parser admits them for those groups alone. */
export const TIMER_VALUE_FLAGS = new Set([
  "at",
  "in",
  "every",
  "daily",
  "weekly",
  "days",
  "max-runs",
  "grace",
]);
export const TIMER_BOOLEAN_FLAGS = new Set(["alert-if-never-pinged", "no-repeat"]);

/**
 * `pagewell heartbeats …` and `pagewell scheduled …`. Helpers come from the
 * CLI entry point so this module holds only what is specific to the two.
 */
export function timerCommands({
  UsageError,
  scopedRequest,
  requireId,
  parseIntegerFlag,
  parseDuration,
}) {
  const result = (body, options, output) => ({
    body,
    exitCode: 0,
    ...(options.json ? {} : { output }),
  });

  const seconds = (value, flag, { min = 0 } = {}) => {
    const total = parseDuration(value);
    if (total < min) throw new UsageError(`--${flag} must be at least ${min} seconds`);
    return total;
  };

  const ago = (iso) => (iso ? iso : "never");

  function formatHeartbeat(heartbeat) {
    const parts = [
      heartbeat.id,
      heartbeat.status,
      heartbeat.name,
      `every=${heartbeat.periodSeconds}s+${heartbeat.graceSeconds}s`,
      `last=${ago(heartbeat.lastPingAt)}`,
    ];
    if (heartbeat.oncallGroupId) parts.push(`pages=${heartbeat.oncallGroupId}`);
    return parts.join("  ");
  }

  function secretOutput(body) {
    return [
      formatHeartbeat(body.heartbeat),
      `ping: ${body.pingUrl}`,
      `fail: ${body.failUrl}`,
      "These URLs are secrets shown only once; store them in the job's environment.",
    ].join("\n");
  }

  async function heartbeats(config, args, options) {
    const [action, second, ...rest] = args;
    const base = "/api/agent/heartbeats";
    switch (action) {
      case "list": {
        const body = await scopedRequest(config, base);
        return result(
          body,
          options,
          body.heartbeats?.length > 0
            ? body.heartbeats.map(formatHeartbeat).join("\n")
            : "No heartbeats",
        );
      }
      case "create": {
        const name = options.name ?? [second, ...rest].filter(Boolean).join(" ").trim();
        if (!name) throw new UsageError("heartbeats create requires <name>");
        if (options.period === undefined) {
          throw new UsageError("heartbeats create requires --period <duration>");
        }
        const payload = {
          name,
          periodSeconds: seconds(options.period, "period", { min: 60 }),
          ...(options.grace !== undefined ? { graceSeconds: seconds(options.grace, "grace") } : {}),
          ...(options.oncall !== undefined ? { oncall: options.oncall } : {}),
          ...(options.urgency !== undefined ? { urgency: options.urgency } : {}),
          ...(options["alert-if-never-pinged"] ? { alertIfNeverPinged: true } : {}),
        };
        const body = await scopedRequest(config, base, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        return result(body, options, secretOutput(body));
      }
      case "get": {
        const body = await scopedRequest(config, `${base}/${requireId(second, "heartbeats get")}`);
        return result(body, options, formatHeartbeat(body.heartbeat));
      }
      case "update":
      case "pause":
      case "resume": {
        const path = `${base}/${requireId(second, `heartbeats ${action}`)}`;
        const payload = {
          ...(action === "pause" ? { paused: true } : {}),
          ...(action === "resume" ? { paused: false } : {}),
          ...(options.name !== undefined ? { name: options.name } : {}),
          ...(options.period !== undefined
            ? { periodSeconds: seconds(options.period, "period", { min: 60 }) }
            : {}),
          ...(options.grace !== undefined ? { graceSeconds: seconds(options.grace, "grace") } : {}),
          ...(options.oncall !== undefined
            ? { oncall: options.oncall === "none" ? null : options.oncall }
            : {}),
          ...(options.urgency !== undefined
            ? { urgency: options.urgency === "none" ? null : options.urgency }
            : {}),
          ...(options["alert-if-never-pinged"] ? { alertIfNeverPinged: true } : {}),
        };
        if (Object.keys(payload).length === 0) {
          throw new UsageError("heartbeats update requires at least one field to change");
        }
        const body = await scopedRequest(config, path, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        return result(body, options, formatHeartbeat(body.heartbeat));
      }
      case "rotate": {
        const body = await scopedRequest(
          config,
          `${base}/${requireId(second, "heartbeats rotate")}/rotate`,
          { method: "POST" },
        );
        return result(body, options, secretOutput(body));
      }
      case "delete": {
        const id = requireId(second, "heartbeats delete");
        const body = await scopedRequest(config, `${base}/${id}`, { method: "DELETE" });
        return result(body, options, `Deleted ${second}`);
      }
      default:
        throw new UsageError("Unknown heartbeats command. Run pagewell --help.");
    }
  }

  function sendAtFrom(options, runtime, required) {
    if (options.at !== undefined && options.in !== undefined) {
      throw new UsageError("--at and --in cannot be used together");
    }
    if (options.at !== undefined) return options.at;
    if (options.in !== undefined) {
      const total = parseDuration(options.in);
      if (total <= 0) throw new UsageError("--in must be a positive duration");
      return new Date(runtime.now() + total * 1000).toISOString();
    }
    if (required) throw new UsageError("scheduled create requires --at <iso> or --in <duration>");
    return undefined;
  }

  function recurrenceFrom(options) {
    const kinds = ["every", "daily", "weekly"].filter((flag) => options[flag] !== undefined);
    if (kinds.length > 1) {
      throw new UsageError("--every, --daily and --weekly cannot be used together");
    }
    if (options["no-repeat"]) {
      if (kinds.length > 0)
        throw new UsageError("--no-repeat cannot be combined with a recurrence");
      return null;
    }
    const kind = kinds[0];
    if (!kind) {
      if (options.days !== undefined || options.timezone !== undefined) {
        throw new UsageError("--days and --timezone need --daily or --weekly");
      }
      return undefined;
    }
    if (kind === "every") {
      if (options.days !== undefined || options.timezone !== undefined) {
        throw new UsageError("--days and --timezone need --daily or --weekly");
      }
      const total = seconds(options.every, "every", { min: 900 });
      if (total % 60 !== 0) throw new UsageError("--every must be a whole number of minutes");
      return { kind: "interval", everyMinutes: total / 60 };
    }
    if (options.timezone === undefined) {
      throw new UsageError(`--${kind} needs --timezone <IANA zone>, such as America/New_York`);
    }
    const at = options[kind];
    if (kind === "daily") {
      if (options.days !== undefined) throw new UsageError("--days needs --weekly");
      return { kind: "daily", at, timezone: options.timezone };
    }
    if (options.days === undefined) throw new UsageError("--weekly needs --days mon,thu");
    const days = options.days.split(",").map((day) => day.trim().toLowerCase());
    for (const day of days) {
      if (!WEEKDAYS.includes(day)) {
        throw new UsageError(`--days must list: ${WEEKDAYS.join(", ")}`);
      }
    }
    return { kind: "weekly", at, timezone: options.timezone, days };
  }

  function formatScheduled(item) {
    const parts = [item.id, item.status, item.nextRunAt ?? item.sendAt, item.title];
    if (item.recurrence) parts.push(`repeat=${describeRecurrence(item.recurrence)}`);
    if (item.maxRuns) parts.push(`runs=${item.runCount}/${item.maxRuns}`);
    return parts.join("  ");
  }

  function describeRecurrence(recurrence) {
    if (recurrence.kind === "interval") return `every ${recurrence.everyMinutes}m`;
    if (recurrence.kind === "daily") return `daily ${recurrence.at} ${recurrence.timezone}`;
    return `${recurrence.days.join(",")} ${recurrence.at} ${recurrence.timezone}`;
  }

  function scheduledFields(options) {
    return {
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.image !== undefined ? { imageUrl: options.image } : {}),
      ...(options.url !== undefined ? { url: options.url } : {}),
      ...(options.project !== undefined ? { project: options.project } : {}),
      ...(options.summary !== undefined ? { summary: options.summary } : {}),
      ...(options.app !== undefined ? { appId: options.app } : {}),
      ...(options.markdown ? { bodyFormat: "markdown" } : {}),
      ...(options["body-format"] !== undefined ? { bodyFormat: options["body-format"] } : {}),
      ...(options["ends-at"] !== undefined ? { endsAt: options["ends-at"] } : {}),
      ...(options["max-runs"] !== undefined
        ? { maxRuns: parseIntegerFlag(options["max-runs"], "max-runs", 1, 1000) }
        : {}),
    };
  }

  async function scheduled(config, args, options, runtime) {
    const [action, second, ...rest] = args;
    const base = "/api/agent/scheduled-sends";
    switch (action) {
      case "list": {
        const query = new URLSearchParams();
        if (options.status !== undefined) {
          if (!SCHEDULED_STATUSES.includes(options.status)) {
            throw new UsageError(`--status must be one of: ${SCHEDULED_STATUSES.join(", ")}`);
          }
          query.set("status", options.status);
        }
        if (options.limit !== undefined) {
          query.set("limit", String(parseIntegerFlag(options.limit, "limit", 1, 100)));
        }
        const suffix = query.size > 0 ? `?${query}` : "";
        const body = await scopedRequest(config, `${base}${suffix}`);
        return result(
          body,
          options,
          body.scheduledSends?.length > 0
            ? body.scheduledSends.map(formatScheduled).join("\n")
            : "No scheduled notifications",
        );
      }
      case "create": {
        const text = options.body ?? [second, ...rest].filter(Boolean).join(" ").trim();
        if (!text) throw new UsageError("scheduled create requires <body>");
        const recurrence = recurrenceFrom(options);
        const payload = {
          body: text,
          sendAt: sendAtFrom(options, runtime, true),
          ...scheduledFields(options),
          ...(recurrence ? { recurrence } : {}),
          ...(options.key !== undefined ? { key: options.key } : {}),
          ...(options.device.length > 0 ? { deviceIds: options.device } : {}),
        };
        const body = await scopedRequest(config, base, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        return result(
          body,
          options,
          `${formatScheduled(body.scheduledSend)}${body.upserted ? " (updated existing)" : ""}`,
        );
      }
      case "get": {
        const body = await scopedRequest(config, `${base}/${requireId(second, "scheduled get")}`);
        return result(body, options, formatScheduled(body.scheduledSend));
      }
      case "update": {
        const path = `${base}/${requireId(second, "scheduled update")}`;
        const recurrence = recurrenceFrom(options);
        const sendAt = sendAtFrom(options, runtime, false);
        const payload = {
          ...(options.body !== undefined ? { body: options.body } : {}),
          ...scheduledFields(options),
          ...(sendAt !== undefined ? { sendAt } : {}),
          ...(recurrence !== undefined ? { recurrence } : {}),
        };
        if (Object.keys(payload).length === 0) {
          throw new UsageError("scheduled update requires at least one field to change");
        }
        const body = await scopedRequest(config, path, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        return result(body, options, formatScheduled(body.scheduledSend));
      }
      case "cancel": {
        const path = `${base}/${requireId(second, "scheduled cancel")}`;
        const body = await scopedRequest(config, path, { method: "DELETE" });
        return result(body, options, `Canceled ${body.scheduledSend.id}`);
      }
      default:
        throw new UsageError("Unknown scheduled command. Run pagewell --help.");
    }
  }

  return { heartbeats, scheduled };
}
