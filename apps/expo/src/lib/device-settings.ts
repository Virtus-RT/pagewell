import * as SecureStore from "expo-secure-store";
import { Platform, Settings } from "react-native";

/**
 * Per-install flags that outlive a screen and persist across launches,
 * mirroring what `react-native`'s `Settings` gives iOS.
 *
 * iOS keeps them in the app's user defaults (deleted with the app, not the
 * keychain). Android's `Settings` module is a warning-only stub, so values
 * are persisted in Android's encrypted SharedPreferences via `expo-secure-store`
 * (which is also deleted with the app on uninstall), with an in-memory mirror
 * for tests and fallback.
 */
const memory = new Map<string, string | number>();

function androidStoreKey(key: string): string {
  return `pw_pref_${key.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
}

export const deviceSettings = {
  get(key: string): unknown {
    if (Platform.OS === "ios") return Settings.get(key);
    if (memory.has(key)) return memory.get(key) ?? null;
    try {
      const raw = SecureStore.getItem(androidStoreKey(key));
      if (raw === null) return null;
      const parsed = raw === "1" ? 1 : raw === "0" ? 0 : raw;
      memory.set(key, parsed);
      return parsed;
    } catch {
      return null;
    }
  },
  set(values: Record<string, string | number>): void {
    if (Platform.OS === "ios") {
      Settings.set(values);
      return;
    }
    for (const [key, value] of Object.entries(values)) {
      const storeKey = androidStoreKey(key);
      if (value === "") {
        memory.delete(key);
        try {
          void SecureStore.deleteItemAsync(storeKey);
        } catch {
          // Ignore in non-native environments.
        }
      } else {
        memory.set(key, value);
        try {
          SecureStore.setItem(storeKey, String(value));
        } catch {
          // Ignore in non-native environments.
        }
      }
    }
  },
};
