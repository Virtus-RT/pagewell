import type { QuietMuteKind, QuietSettingsDto } from "@pagewell/contracts";
import { Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { api } from "../../src/lib/api";
import { alertFailure } from "../../src/lib/haptics";
import { DIGEST_PRESETS, findMute, MUTE_PRESETS, muteUntil, muteValue } from "../../src/lib/quiet";
import { ErrorState, isNetworkError, LoadingState } from "../../src/ui/empty-state";
import { ActionRow, List, Row, Section } from "../../src/ui/list";
import { SymbolView } from "../../src/ui/symbol";
import { colors } from "../../src/ui/tokens";

/**
 * One service or project inside Quiet Controls: mute it for a while or until
 * turned back on, and for a service, limit it to one push every so often.
 * Muted and held notifications are still stored and in the inbox.
 */
export default function QuietSourceScreen() {
  const params = useLocalSearchParams<{ kind?: string; id?: string; name?: string }>();
  const kind: QuietMuteKind = params.kind === "project" ? "project" : "service";
  const id = typeof params.id === "string" ? params.id : "";
  const name =
    typeof params.name === "string" ? params.name : kind === "project" ? "Project" : "Service";
  const [settings, setSettings] = useState<QuietSettingsDto | null>(null);
  const [failure, setFailure] = useState<"network" | "other" | null>(null);
  const [saving, setSaving] = useState(false);
  const loadedRef = useRef(false);

  const load = useCallback(async () => {
    try {
      setSettings((await api.getQuietSettings()).settings);
      loadedRef.current = true;
      setFailure(null);
    } catch (cause) {
      if (!loadedRef.current) setFailure(isNetworkError(cause) ? "network" : "other");
    }
  }, []);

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

  const mute = settings ? findMute(settings, kind, id) : undefined;
  const digest = settings?.digests.find((entry) => entry.serviceId === id);
  const check = (
    <SymbolView name="checkmark" size={17} tintColor={colors.accent} weight="semibold" />
  );

  return (
    <>
      <Stack.Screen options={{ title: name }} />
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
              footer="A muted source sends no push. Its notifications are still in your inbox."
              title="Mute"
            >
              {mute ? <Row symbol="bell.slash" title="Muted" value={muteValue(mute)} /> : null}
              {MUTE_PRESETS.map((preset) => (
                <ActionRow
                  disabled={saving}
                  key={preset.label}
                  onPress={() =>
                    void change({
                      mute: { kind, targetId: id, until: muteUntil(preset, new Date()) },
                    })
                  }
                  title={`Mute ${preset.label}`}
                />
              ))}
              {mute ? (
                <ActionRow
                  disabled={saving}
                  onPress={() => void change({ unmute: { kind, targetId: id } })}
                  title="Unmute"
                />
              ) : null}
            </Section>

            {kind === "service" ? (
              <Section
                footer="The first notification is delivered at once. Later ones are held and arrive as one summary when the interval ends."
                title="Digest"
              >
                <Row
                  accessibilityState={{ selected: !digest }}
                  onPress={() => void change({ digest: { serviceId: id, intervalMinutes: null } })}
                  title="Every Notification"
                  trailing={digest ? null : check}
                />
                {DIGEST_PRESETS.map((preset) => (
                  <Row
                    accessibilityState={{ selected: digest?.intervalMinutes === preset.minutes }}
                    key={preset.minutes}
                    onPress={() =>
                      void change({ digest: { serviceId: id, intervalMinutes: preset.minutes } })
                    }
                    title={preset.label}
                    trailing={digest?.intervalMinutes === preset.minutes ? check : null}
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
