import {
  FALLBACK_CHANNELS,
  FALLBACK_DEFAULT_DELAYS,
  FALLBACK_DELAY_MAX_MINUTES,
  type FallbackChannel,
  type OncallFallbackCoverageDto,
  type OncallFallbackDto,
} from "@pagewell/contracts";
import { useEffect, useId, useState } from "react";
import { ApiRequestError, api } from "../../lib/api";
import { Badge, Button, Field, FormError, Input, Select } from "../../ui";
import { errorMessage } from "../DashboardKit";

const CHANNEL_LABELS: Record<FallbackChannel, string> = {
  email: "Email",
  sms: "Text message",
  voice: "Phone call",
};

const DELAY_CHOICES = [1, 2, 3, 5, 10, 15, 20, 30, 45, FALLBACK_DELAY_MAX_MINUTES];

/** `ApiRequestError` text for a failed save, or a fallback. */
const failure = (err: unknown, fallback: string) =>
  err instanceof ApiRequestError ? err.message : errorMessage(err, fallback);

/**
 * When a high urgency page's push goes unanswered, Pagewell reaches the person
 * another way. Only the signed-in person sees or edits their own phone.
 */
export function FallbackSettings() {
  const [view, setView] = useState<OncallFallbackDto | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [number, setNumber] = useState("");
  const [code, setCode] = useState("");
  const headingId = useId();
  const numberId = useId();
  const codeId = useId();

  useEffect(() => {
    let cancelled = false;
    api
      .getOncallFallback()
      .then((response) => {
        if (!cancelled) setView(response.fallback);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiRequestError && err.status === 404) setHidden(true);
        else setError(failure(err, "Could not load your fallback settings"));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const run = async (action: () => Promise<{ fallback: OncallFallbackDto }>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      setView((await action()).fallback);
      return true;
    } catch (err) {
      setError(failure(err, message));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (hidden) return null;
  const anyServerChannel = view ? FALLBACK_CHANNELS.some((c) => view.serverChannels[c]) : false;
  if (view && !anyServerChannel) return null;

  return (
    <article
      aria-labelledby={headingId}
      className="mt-4 rounded-card border border-edge bg-band/40 p-4 sm:p-5"
    >
      <h3 className="text-[16px] leading-6 font-medium text-fg" id={headingId}>
        If your phone doesn't answer
      </h3>
      <p className="mt-0.5 text-small text-fg-muted">
        For high urgency pages that nobody has acknowledged, Pagewell can also reach you by email,
        text and call. Acknowledge in the app or on this site.
      </p>
      {view === null ? (
        error ? null : (
          <p className="mt-3 text-small text-fg-muted">Loading…</p>
        )
      ) : (
        <>
          <ul className="mt-4 divide-y divide-edge">
            {FALLBACK_CHANNELS.map((channel) => {
              const minutes = view.rule[channel];
              const available = view.serverChannels[channel];
              const needsPhone = channel !== "email" && view.phone.status !== "verified";
              return (
                <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5" key={channel}>
                  <div className="min-w-0 flex-1">
                    <p className="text-table text-fg">{CHANNEL_LABELS[channel]}</p>
                    <p className="text-small text-fg-muted">
                      {!available
                        ? "Not set up on this server"
                        : channel === "email"
                          ? view.email.address
                          : needsPhone
                            ? "Add and verify a phone below"
                            : view.phone.masked}
                    </p>
                  </div>
                  <div className="w-full sm:w-44">
                    <Select
                      aria-label={`${CHANNEL_LABELS[channel]} after`}
                      className="w-full"
                      disabled={busy || !available}
                      onChange={(event) =>
                        void run(
                          () =>
                            api.updateOncallFallback({
                              [channel]: event.target.value ? Number(event.target.value) : null,
                            }),
                          "Could not save your fallback settings",
                        )
                      }
                      size="sm"
                      value={minutes === null ? "" : String(minutes)}
                    >
                      <option value="">Off</option>
                      {[
                        ...new Set([
                          ...DELAY_CHOICES,
                          FALLBACK_DEFAULT_DELAYS[channel],
                          minutes ?? 0,
                        ]),
                      ]
                        .filter((value) => value > 0)
                        .sort((a, b) => a - b)
                        .map((value) => (
                          <option key={value} value={value}>
                            After {value} min
                          </option>
                        ))}
                    </Select>
                  </div>
                </li>
              );
            })}
          </ul>

          {view.serverChannels.sms ? (
            <div className="mt-4">
              <h4 className="text-body font-medium text-fg">Your phone</h4>
              {view.phone.status === "verified" ? (
                <div className="mt-2 flex items-center gap-3">
                  <Badge tone="ok">Verified</Badge>
                  <span className="text-small text-fg-muted">{view.phone.masked}</span>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run(() => api.removeOncallFallbackPhone(), "Could not remove the phone")
                    }
                    size="sm"
                    variant="ghost"
                  >
                    Remove
                  </Button>
                </div>
              ) : (
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  <Field htmlFor={numberId} label="Phone number">
                    <div className="flex gap-2">
                      <Input
                        autoComplete="tel"
                        id={numberId}
                        inputMode="tel"
                        onChange={(event) => setNumber(event.target.value)}
                        placeholder="+14155550123"
                        value={number}
                      />
                      <Button
                        disabled={busy || number.trim() === ""}
                        onClick={() =>
                          void run(
                            () => api.startOncallFallbackPhone(number),
                            "Could not send the code",
                          )
                        }
                        size="sm"
                      >
                        Send code
                      </Button>
                    </div>
                  </Field>
                  {view.phone.status === "pending" ? (
                    <Field
                      htmlFor={codeId}
                      label={`Code sent to ${view.phone.masked ?? "your phone"}`}
                    >
                      <div className="flex gap-2">
                        <Input
                          autoComplete="one-time-code"
                          id={codeId}
                          inputMode="numeric"
                          maxLength={6}
                          onChange={(event) => setCode(event.target.value)}
                          value={code}
                        />
                        <Button
                          disabled={busy || code.trim().length !== 6}
                          onClick={async () => {
                            if (
                              await run(
                                () => api.verifyOncallFallbackPhone(code),
                                "That code did not work",
                              )
                            ) {
                              setCode("");
                              setNumber("");
                            }
                          }}
                          size="sm"
                        >
                          Verify
                        </Button>
                      </div>
                    </Field>
                  ) : null}
                </div>
              )}
              <p className="mt-2 text-small text-fg-muted">
                Pagewell only texts or calls a number after you enter the code sent to it. Use the
                international format, like +14155550123.
              </p>
            </div>
          ) : null}
        </>
      )}
      <FormError className="mt-3" message={error} />
    </article>
  );
}

/** For team owners and admins: who can be reached another way. Never shows numbers. */
export function FallbackCoverage({ teamId }: { teamId: string }) {
  const [coverage, setCoverage] = useState<OncallFallbackCoverageDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();

  useEffect(() => {
    let cancelled = false;
    api
      .getTeamFallbackCoverage(teamId)
      .then((response) => {
        if (!cancelled) setCoverage(response);
      })
      .catch((err) => {
        if (cancelled || (err instanceof ApiRequestError && err.status === 404)) return;
        setError(failure(err, "Could not load fallback coverage"));
      });
    return () => {
      cancelled = true;
    };
  }, [teamId]);

  if (!coverage && !error) return null;
  return (
    <article
      aria-labelledby={headingId}
      className="mt-4 rounded-card border border-edge bg-band/40 p-4 sm:p-5"
    >
      <h3 className="text-[16px] leading-6 font-medium text-fg" id={headingId}>
        Who can be reached another way
      </h3>
      <ul className="mt-3 divide-y divide-edge">
        {coverage?.members.map((member) => (
          <li className="flex items-center gap-3 py-2.5" key={member.person.userId}>
            <span className="min-w-0 flex-1 truncate text-table text-fg">{member.person.name}</span>
            <Badge tone={member.phoneVerified ? "ok" : "neutral"}>
              {member.phoneVerified ? "Phone verified" : "No verified phone"}
            </Badge>
            <span className="text-small text-fg-muted">
              {member.active.length > 0
                ? member.active.map((channel) => CHANNEL_LABELS[channel]).join(", ")
                : "Push only"}
            </span>
          </li>
        ))}
      </ul>
      <FormError className="mt-3" message={error} />
    </article>
  );
}
