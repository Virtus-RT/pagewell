import type { InboxProjectSummaryDto, QuietSettingsDto, ServiceDto } from "@pagewell/contracts";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { api } from "../../src/lib/api";
import { alertFailure } from "../../src/lib/haptics";
import {
  deviceTimeZone,
  findMute,
  muteValue,
  QUIET_HOURS_PRESETS,
  quietHoursLabel,
  snoozePresets,
  snoozeValue,
} from "../../src/lib/quiet";
import { ErrorState, isNetworkError, LoadingState } from "../../src/ui/empty-state";
import { ActionRow, List, Row, Section, SwitchRow } from "../../src/ui/list";
import { SymbolView } from "../../src/ui/symbol";
import { colors } from "../../src/ui/tokens";

/**
 * Quiet Controls, pushed inside the Settings sheet: snooze, quiet hours, and a
 * way into each service and project to mute it or limit it to a digest. They
 * only quiet ordinary notifications, which stay in the inbox either way.
 * Pages, alarms and questions are never quieted.
 */
export default function QuietScreen() {
  const router = useRouter();
  const [settings, setSettings] = useState<QuietSettingsDto | null>(null);
  const [services, setServices] = useState<ServiceDto[]>([]);
  const [projects, setProjects] = useState<InboxProjectSummaryDto[]>([]);
  const [failure, setFailure] = useState<"network" | "other" | null>(null);
  const [saving, setSaving] = useState(false);
  const loadedRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const [quiet, serviceList, projectList] = await Promise.all([
        api.getQuietSettings(),
        api.listServices().catch(() => ({ services: [] as ServiceDto[] })),
        api.listInboxProjects().catch(() => ({ projects: [] as InboxProjectSummaryDto[] })),
      ]);
      setSettings(quiet.settings);
      setServices(serviceList.services);
      setProjects(projectList.projects.filter((project) => project.projectId !== null));
      loadedRef.current = true;
      setFailure(null);
    } catch (cause) {
      if (!loadedRef.current) setFailure(isNetworkError(cause) ? "network" : "other");
    }
  }, []);

  // Back from a service or project: its mute or digest may have changed.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const change = async (input: Parameters<typeof api.updateQuietSettings>[0]) => {
    if (saving) return;
    setSaving(true);
    try {
      setSettings((await api.updateQuietSettings(input)).settings);
    } catch (cause) {
      alertFailure("Couldn’t Save", cause);
    } finally {
      setSaving(false);
    }
  };

  const check = (
    <SymbolView name="checkmark" size={17} tintColor={colors.accent} weight="semibold" />
  );

  return (
    <>
      <Stack.Screen options={{ title: "Quiet Controls" }} />
      <List>
        {!settings ? (
          failure ? (
            <ErrorState
              network={failure === "network"}
              onRetry={() => {
                setFailure(null);
                void load();
              }}
              title="Couldn’t Load Quiet Controls"
            />
          ) : (
            <LoadingState />
          )
        ) : (
          <>
            <Section
              footer="Quieted notifications are still in your inbox. Pages, alarms and questions are never quieted."
              title="Snooze"
            >
              <Row symbol="moon.zzz" title="Snooze" value={snoozeValue(settings)} />
              {settings.snoozedUntil ? (
                <ActionRow
                  disabled={saving}
                  onPress={() => void change({ snooze: null })}
                  title="End Snooze"
                />
              ) : (
                snoozePresets(new Date()).map((preset) => (
                  <ActionRow
                    disabled={saving}
                    key={preset.label}
                    onPress={() => void change({ snooze: preset.input })}
                    title={`Snooze ${preset.label}`}
                  />
                ))
              )}
            </Section>

            <Section
              footer="Notifications still arrive, without sound or banner. Follows this device's time zone, including daylight saving."
              title="Quiet Hours"
            >
              <SwitchRow
                disabled={saving}
                onValueChange={(on) => {
                  const preset = QUIET_HOURS_PRESETS[1];
                  void change(
                    on && preset
                      ? {
                          quietHours: {
                            start: preset.start,
                            end: preset.end,
                            timezone: deviceTimeZone(),
                          },
                        }
                      : { quietHours: null },
                  );
                }}
                subtitle={settings.quietHours ? quietHoursLabel(settings.quietHours) : undefined}
                title="Quiet Hours"
                value={settings.quietHours !== null}
              />
              {settings.quietHours
                ? QUIET_HOURS_PRESETS.map((preset) => {
                    const hours = settings.quietHours;
                    const selected = hours?.start === preset.start && hours.end === preset.end;
                    return (
                      <Row
                        accessibilityState={{ selected }}
                        key={preset.label}
                        onPress={() =>
                          void change({
                            quietHours: {
                              start: preset.start,
                              end: preset.end,
                              timezone: deviceTimeZone(),
                            },
                          })
                        }
                        title={preset.label}
                        trailing={selected ? check : null}
                      />
                    );
                  })
                : null}
            </Section>

            {services.length > 0 ? (
              <Section
                footer="Mute a service or limit it to one push every so often. A digest delivers the first notification, then one summary."
                title="Services"
              >
                {services.map((service) => {
                  const digest = settings.digests.find((entry) => entry.serviceId === service.id);
                  return (
                    <Row
                      chevron
                      key={service.id}
                      onPress={() =>
                        router.push({
                          pathname: "/settings/quiet-source",
                          params: { kind: "service", id: service.id, name: service.title },
                        })
                      }
                      title={service.title}
                      value={
                        muteValue(findMute(settings, "service", service.id)) ??
                        (digest ? `Every ${digest.intervalMinutes} min` : undefined)
                      }
                    />
                  );
                })}
              </Section>
            ) : null}

            {projects.length > 0 ? (
              <Section title="Projects">
                {projects.map((project) => (
                  <Row
                    chevron
                    key={project.projectId}
                    onPress={() =>
                      router.push({
                        pathname: "/settings/quiet-source",
                        params: {
                          kind: "project",
                          id: project.projectId as string,
                          name: project.name,
                        },
                      })
                    }
                    title={project.name}
                    value={muteValue(findMute(settings, "project", project.projectId as string))}
                  />
                ))}
              </Section>
            ) : null}
          </>
        )}
      </List>
    </>
  );
}
