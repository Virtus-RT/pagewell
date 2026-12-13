import type { ReactNode } from "react";
import { useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { type SFSymbol, SymbolView } from "../../ui/symbol";
import { Text } from "../../ui/text";
import { colors, radius, space } from "../../ui/tokens";

/**
 * One entry in a row's menu. Same shape as the iOS menu
 * (`row-menu.tsx`); Android draws it in a plain React Native sheet because
 * Android has no equivalent of SwiftUI's `Menu` to overlay on a row.
 */
export interface RowMenuItem {
  label: string;
  icon?: SFSymbol;
  destructive?: boolean;
  disabled?: boolean;
  /** Set for a one-of-a-set choice: the sheet checks the selected item. */
  selected?: boolean;
  onPress: () => void;
}

export interface RowMenuProps {
  label: string;
  hint?: string;
  value?: string;
  disabled?: boolean;
  children: ReactNode;
  items: readonly RowMenuItem[];
  anchor?: "leading" | "trailing";
  style?: StyleProp<ViewStyle>;
}

/**
 * A row or control that opens a menu of actions. Android's closest native
 * behavior is a bottom sheet (the platform convention for a "⋯" menu or a
 * pop-up button); it keeps the same accessibility label and hint as the iOS
 * menu and closes on the backdrop or Back.
 */
export function RowMenu({ label, hint, value, disabled, children, items, style }: RowMenuProps) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <View style={style}>
      {children}
      {items.length > 0 ? (
        <Pressable
          accessibilityHint={hint}
          accessibilityLabel={label}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          accessibilityValue={value ? { text: value } : undefined}
          disabled={disabled}
          onPress={() => setOpen(true)}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <Modal animationType="fade" onRequestClose={close} transparent visible={open}>
        <View style={styles.container}>
          <Pressable accessibilityLabel="Close menu" onPress={close} style={styles.backdrop} />
          <View style={styles.sheet}>
            <Text color="secondaryLabel" style={styles.title} variant="footnote">
              {label}
            </Text>
            <ScrollView bounces={false}>
              {items.map((item) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: item.disabled, selected: item.selected }}
                  disabled={item.disabled}
                  key={item.label}
                  onPress={() => {
                    close();
                    item.onPress();
                  }}
                  style={({ pressed }) => [styles.item, pressed && styles.pressed]}
                >
                  {item.icon ? (
                    <SymbolView
                      name={item.icon}
                      size={20}
                      tintColor={item.destructive ? colors.danger : colors.accent}
                    />
                  ) : null}
                  <Text
                    color={item.destructive ? "danger" : "label"}
                    style={styles.itemLabel}
                    variant="body"
                  >
                    {item.label}
                  </Text>
                  {item.selected ? (
                    <SymbolView name="checkmark" size={17} tintColor={colors.accent} />
                  ) : null}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0, 0, 0, 0.32)",
  },
  sheet: {
    maxHeight: "70%",
    paddingTop: space.s,
    paddingBottom: space.l,
    borderTopLeftRadius: radius.section,
    borderTopRightRadius: radius.section,
    backgroundColor: colors.background,
  },
  title: {
    paddingHorizontal: space.m,
    paddingBottom: space.xs,
  },
  item: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: space.s,
    paddingHorizontal: space.m,
  },
  pressed: {
    backgroundColor: colors.fill,
  },
  itemLabel: {
    flex: 1,
  },
});
