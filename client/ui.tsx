import React, { createContext, useContext, useState } from "react";
import { Pressable, Text, View, Platform } from "react-native";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import type { Controller, Tab } from "./launch";

export const touch =
  Platform.OS !== "web" ||
  (typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches);

export const Context = createContext<{ store: Controller; theme: PluginTheme } | null>(null);
export function usePanel() {
  const { store, theme } = useContext(Context)!;
  const { pl } = store;
  return {
    store,
    pl,
    c: theme.colors,
    small: theme.fontSize?.sm ?? 12,
    body: theme.fontSize?.content ?? 14,
    tr: (polish: string, english: string) => (pl ? polish : english),
  };
}
export function Button({
  icon,
  label,
  text,
  disabled,
  onPress,
  kind = "plain",
  size = 30,
  active = false,
}: {
  icon?: string;
  label: string;
  text?: string;
  disabled?: boolean;
  onPress: () => unknown;
  kind?: "plain" | "accent" | "danger" | "subtle";
  size?: number;
  active?: boolean;
}) {
  const { c, small } = usePanel();
  const [hover, setHover] = useState(false);
  const primary = kind === "accent";
  const color = primary
    ? c.accentForeground
    : kind === "danger"
      ? c.statusDanger
      : active
        ? c.accent
        : hover || text
          ? c.foreground
          : c.foregroundMuted;
  return (
    <Pressable
      {...(Platform.OS === "web" ? { title: label } : {})}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={() => void onPress()}
      hitSlop={touch ? 2 : 1}
      style={({ pressed }) => ({
        minHeight: touch ? Math.max(42, size) : size,
        minWidth: touch ? Math.max(42, size) : size,
        maxWidth: "100%",
        flexShrink: text ? 1 : 0,
        borderRadius: primary ? size / 2 : 8,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        paddingHorizontal: text ? 8 : 0,
        opacity: disabled ? 0.4 : pressed ? 0.72 : 1,
        backgroundColor: primary
          ? c.accent
          : hover || active || kind === "subtle"
            ? c.surface2
            : "transparent",
      })}
    >
      {icon && <Icon name={icon} color={color} size={size >= 32 ? 17 : 15} />}
      {text && (
        <Text numberOfLines={1} style={{ color, fontSize: small, fontWeight: "500", flexShrink: 1 }}>
          {text}
        </Text>
      )}
    </Pressable>
  );
}
export function Copy({ text }: { text: string }) {
  const { tr } = usePanel();
  const toast = useToast();
  const [copied, set] = useState(false);
  return (
    <Button
      icon={copied ? "Check" : "Copy"}
      size={25}
      label={tr("Kopiuj", "Copy")}
      onPress={async () => {
        try {
          await copyText(text);
          set(true);
          setTimeout(() => set(false), 1300);
        } catch {
          toast.error(tr("Nie udało się skopiować", "Could not copy"));
        }
      }}
    />
  );
}
export function title(t: Tab, pl: boolean) {
  return (
    t.title ||
    t.text.trim().replace(/\s+/g, " ").slice(0, 60) ||
    t.photos[0]?.name ||
    (pl ? "Nowy czat" : "New chat")
  );
}
export function Status({ tab }: { tab: Tab }) {
  const { c } = usePanel();
  return tab.unread ? (
    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.accent }} />
  ) : (
    <Icon
      name={tab.chat?.expired ? "History" : tab.error || tab.chat?.error ? "CircleAlert" : "MessageSquare"}
      color={tab.error || tab.chat?.error ? c.statusWarning : c.foregroundMuted}
      size={13}
    />
  );
}
