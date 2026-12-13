import {
  FALLBACK_CHANNELS,
  FALLBACK_DEFAULT_DELAYS,
  type FallbackChannel,
  type OncallFallbackDto,
  type OncallFallbackUpdateInput,
} from "@pagewell/contracts";
import { Stack } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { RowMenu } from "../../../src/components/teams/row-menu";
import { api } from "../../../src/lib/api";
import { alertFailure } from "../../../src/lib/haptics";
import { Button } from "../../../src/ui/button";
import { ErrorState, isNetworkError, LoadingState } from "../../../src/ui/empty-state";
import { List, Row, Section } from "../../../src/ui/list";
import { SymbolView } from "../../../src/ui/symbol";
import { colors, space } from "../../../src/ui/tokens";

const CHANNEL_TITLES: Record<FallbackChannel, string> = {
  email: "Email",
  sms: "Text Message",
  voice: "Phone Call",
};

const DELAY_MINUTES = [1, 2, 3, 5, 10, 15, 30, 60];

function delayLabel(minutes: number | null): string {
  if (minutes === null) return "Off";
  return minutes === 60 ? "After 1 hour" : `After ${minutes} min`;
}

/**
 * Pushed from On Call › Paging: how Pagewell reaches you by email, text and
 * call when a high urgency page's push goes unanswered, and the phone number
 * it may use (only after you enter the code texted to it).
 */
export default function FallbackScreen() {
  const [view, setView] = useState<OncallFallbackDto | null>(null);
  const [failure, setFailure] = useState<"network" | "other" | null>(null);
  const [number, setNumber] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setView((await api.getOncallFallback()).fallback);
      setFailure(null);
    } catch (cause) {
      setFailure(isNetworkError(cause) ? "network" : "other");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<{ fallback: OncallFallbackDto }>): Promise<boolean> => {
    setBusy(true);
    try {
      setView((await action()).fallback);
      return true;
    } catch (cause) {
      alertFailure("Couldn’t Save", cause);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const setDelay = (channel: FallbackChannel, minutes: number | null) =>
    run(() => api.updateOncallFallback({ [channel]: minutes } as OncallFallbackUpdateInput));

  if (!view) {
    return (
      <>
        <Stack.Screen options={{ title: "Fallback" }} />
        <List>
          {failure ? (
            <ErrorState
              network={failure === "network"}
              onRetry={() => {
                setFailure(null);
                void load();
              }}
              title="Couldn’t Load Fallback"
            />
          ) : (
            <LoadingState />
          )}
        </List>
      </>
    );
  }

  const smsAvailable = view.serverChannels.sms;
  return (
    <>
      <Stack.Screen options={{ title: "Fallback" }} />
      <List>
        <Section
          footer="If a high urgency page isn’t acknowledged, Pagewell also reaches you here. You still acknowledge in the app or on the website."
          prominent
          title="Reach Me By"
        >
          {FALLBACK_CHANNELS.map((channel) => {
            const available = view.serverChannels[channel];
            const minutes = view.rule[channel];
            const choices = [
              ...new Set([...DELAY_MINUTES, FALLBACK_DEFAULT_DELAYS[channel], minutes ?? 0]),
            ]
              .filter((value) => value > 0)
              .sort((a, b) => a - b);
            const detail = !available
              ? "Not set up on this server"
              : channel === "email"
                ? view.email.address
                : view.phone.status === "verified"
                  ? (view.phone.masked ?? "")
                  : "Add and verify a phone below";
            if (!available) {
              return <Row key={channel} subtitle={detail} title={CHANNEL_TITLES[channel]} />;
            }
            return (
              <RowMenu
                anchor="trailing"
                hint="Chooses how long to wait before this channel is used"
                items={[
                  {
                    label: "Off",
                    selected: minutes === null,
                    onPress: () => void setDelay(channel, null),
                  },
                  ...choices.map((value) => ({
                    label: delayLabel(value),
                    selected: minutes === value,
                    onPress: () => void setDelay(channel, value),
                  })),
                ]}
                key={channel}
                label={CHANNEL_TITLES[channel]}
                value={delayLabel(minutes)}
              >
                <Row
                  subtitle={detail}
                  title={CHANNEL_TITLES[channel]}
                  trailing={
                    <SymbolView
                      name="chevron.up.chevron.down"
                      size={13}
                      tintColor={colors.placeholder}
                      weight="semibold"
                    />
                  }
                  value={delayLabel(minutes)}
                />
              </RowMenu>
            );
          })}
        </Section>

        {smsAvailable ? (
          <Section
            footer="Pagewell only texts or calls a number after you enter the code it sends there. Use the international format, like +14155550123."
            prominent
            title="Your Phone"
          >
            {view.phone.status === "verified" ? (
              <>
                <Row title="Verified" value={view.phone.masked ?? ""} />
                <View style={styles.actions}>
                  <Button
                    busy={busy}
                    onPress={() => void run(() => api.removeOncallFallbackPhone())}
                    title="Remove Phone"
                    variant="destructive"
                  />
                </View>
              </>
            ) : (
              <>
                <View style={styles.field}>
                  <TextInput
                    accessibilityLabel="Phone number"
                    autoComplete="tel"
                    keyboardType="phone-pad"
                    onChangeText={setNumber}
                    placeholder="+14155550123"
                    placeholderTextColor={colors.tertiaryLabel}
                    style={styles.input}
                    textContentType="telephoneNumber"
                    value={number}
                  />
                </View>
                <View style={styles.actions}>
                  <Button
                    busy={busy}
                    disabled={number.trim() === ""}
                    onPress={() => void run(() => api.startOncallFallbackPhone(number))}
                    title={view.phone.status === "pending" ? "Send a New Code" : "Send Code"}
                    variant="prominent"
                  />
                </View>
                {view.phone.status === "pending" ? (
                  <>
                    <View style={styles.field}>
                      <TextInput
                        accessibilityLabel={`Code sent to ${view.phone.masked ?? "your phone"}`}
                        autoComplete="one-time-code"
                        keyboardType="number-pad"
                        maxLength={6}
                        onChangeText={setCode}
                        placeholder="6-digit code"
                        placeholderTextColor={colors.tertiaryLabel}
                        style={styles.input}
                        textContentType="oneTimeCode"
                        value={code}
                      />
                    </View>
                    <View style={styles.actions}>
                      <Button
                        busy={busy}
                        disabled={code.trim().length !== 6}
                        onPress={async () => {
                          if (await run(() => api.verifyOncallFallbackPhone(code))) {
                            setCode("");
                            setNumber("");
                          }
                        }}
                        title="Verify"
                        variant="prominent"
                      />
                    </View>
                  </>
                ) : null}
              </>
            )}
          </Section>
        ) : null}
      </List>
    </>
  );
}

const styles = StyleSheet.create({
  field: {
    paddingHorizontal: space.m,
    paddingVertical: space.s,
  },
  input: {
    color: colors.label,
    fontSize: 17,
    minHeight: 44,
  },
  actions: {
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    alignItems: "flex-start",
  },
});
