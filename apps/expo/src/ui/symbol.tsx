import {
  type AndroidSymbol,
  SymbolView as ExpoSymbolView,
  type SymbolViewProps,
} from "expo-symbols";
import { Platform, View } from "react-native";
import { androidSymbolFor } from "./symbol-map";

export type { SFSymbol } from "expo-symbols";

/**
 * `expo-symbols`' `SymbolView` that also draws on Android.
 *
 * The app names every icon with an SF Symbol. On iOS that name goes straight
 * through; on Android (and web) it is looked up in `symbol-map` for the
 * Material Symbols equivalent (`expo-symbols` needs `{ ios, android }` to
 * render, a bare SF name otherwise renders nothing). Unmapped names keep the
 * layout: they draw an empty box of the requested size, or `fallback` when a
 * caller provides one.
 */
export function SymbolView({ name, fallback, size, ...rest }: SymbolViewProps) {
  if (Platform.OS === "ios") {
    return <ExpoSymbolView name={name} size={size} fallback={fallback} {...rest} />;
  }
  const dimension = size ?? 24;
  const androidName =
    typeof name === "string"
      ? androidSymbolFor(name)
      : (name.android ?? (name.ios ? androidSymbolFor(name.ios) : null));
  return (
    <ExpoSymbolView
      {...rest}
      name={
        androidName
          ? { android: androidName as AndroidSymbol, web: androidName as AndroidSymbol }
          : {}
      }
      size={size}
      fallback={fallback ?? <View style={{ width: dimension, height: dimension }} />}
    />
  );
}
