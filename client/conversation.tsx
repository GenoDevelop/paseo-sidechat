import React, { memo, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View, type ScrollView as Scroll } from "react-native";
import { Icon, Markdown, ScrollView, StreamedText } from "@getpaseo/plugin/client/ui";
import type { Tab } from "./launch";
import type { Chat } from "../shared/rpc";
import { Button, Copy, usePanel } from "./ui";
import { Photos } from "./photos";

function stageLabel(stage: string | undefined, pl: boolean) {
  switch (stage) {
    case "Compacting context":
      return pl ? "Skracam kontekst" : "Compacting context";
    case "Retrying connection":
      return pl ? "Wznawiam połączenie" : "Reconnecting";
    case "Reasoning":
      return pl ? "Analizuję" : "Reasoning";
    case "Receiving answer":
      return pl ? "Piszę odpowiedź" : "Writing";
    case "Waiting for Claude":
      return pl ? "Czekam na odpowiedź Claude" : "Waiting for Claude";
    case "Submitting message":
      return pl ? "Wysyłam" : "Sending";
    default:
      return pl ? "Czekam na odpowiedź" : "Waiting for Codex";
  }
}
function Activity({ tab }: { tab: Tab }) {
  const { c, tr, small, pl } = usePanel();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const d = tab.chat?.diagnostics;
  const seconds = d?.startedAt ? Math.floor((Date.now() - d.startedAt) / 1000) : 0;
  const label =
    tab.progress !== undefined && tab.progress < 100
      ? tr("Wysyłam zdjęcia", "Uploading images") + " · " + tab.progress + "%"
      : tab.chat?.phase === "running"
        ? stageLabel(d?.stage, pl)
        : tr("Przygotowuję rozmowę", "Preparing sidechat");
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <ActivityIndicator size="small" color={c.accent} />
      <Text
        accessibilityLiveRegion="polite"
        style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: small }}
      >
        {label}
        {seconds > 0 && tab.chat?.phase === "running" ? " · " + seconds + " s" : ""}
      </Text>
    </View>
  );
}
const Message = memo(function Message({
  item,
  tab,
  streaming,
  locked,
}: {
  item: Chat["messages"][number];
  tab: Tab;
  streaming: boolean;
  locked: boolean;
}) {
  const { c, store, pl, body, small, tr } = usePanel();
  const user = item.role === "user";
  return (
    <View
      style={{
        alignSelf: user ? "flex-end" : "stretch",
        maxWidth: user ? "94%" : "100%",
        gap: 4,
        minWidth: 0,
      }}
    >
      {!user && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Bot" size={16} color={c.foregroundMuted} />
          <Text style={{ fontWeight: "600", color: c.foregroundMuted, fontSize: small }}>
            {store.claude ? "Claude" : "Codex"}
          </Text>
        </View>
      )}
      <View
        style={
          user
            ? {
                paddingHorizontal: 13,
                paddingVertical: 10,
                borderRadius: 15,
                borderBottomRightRadius: 5,
                backgroundColor: c.surface2,
                gap: 8,
              }
            : { minWidth: 0 }
        }
      >
        {!!item.photos?.length && (
          <Photos items={item.photos} resolve={(p) => store.resolve(tab, p)} colors={c} pl={pl} />
        )}
        {!!item.text &&
          (user ? (
            <Text
              selectable
              style={{ fontSize: body, lineHeight: Math.round(body * 1.52), color: c.foreground }}
            >
              {item.text}
            </Text>
          ) : streaming ? (
            <StreamedText
              text={item.text}
              phase="streaming"
              selectable
              style={{ fontSize: body, lineHeight: Math.round(body * 1.55), color: c.foreground }}
            />
          ) : (
            <Markdown>{item.text}</Markdown>
          ))}
      </View>
      {!!item.text && !streaming && (
        <View
          style={{
            alignSelf: user ? "flex-end" : "flex-start",
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
          }}
        >
          <Copy text={item.text} />
          {user && !locked && (
            <Button
              icon="Pencil"
              size={25}
              label={tr("Wstaw tekst do szkicu", "Insert text into draft")}
              onPress={() => {
                tab.text = [tab.text, item.text].filter(Boolean).join("\n");
                store.notify();
              }}
            />
          )}
        </View>
      )}
    </View>
  );
});

export function Conversation({ tab }: { tab: Tab }) {
  const { tr, c, store, small } = usePanel();
  const chat = tab.chat,
    messages = chat?.messages ?? [];
  const scroll = useRef<Scroll>(null);
  const [following, follow] = useState(tab.follow);
  const restored = useRef(false);
  const running = chat?.phase === "running";
  const busy = running || tab.sending || chat?.phase === "opening";
  let last = messages.length - 1;
  while (last >= 0 && messages[last]?.role !== "assistant") last--;
  const stream = running && chat?.diagnostics?.firstTextMs != null ? last : -1;
  const end = () => scroll.current?.scrollToEnd({ animated: false });
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={50}
        contentContainerStyle={{ paddingHorizontal: 15, paddingVertical: 16, gap: 14, flexGrow: 1 }}
        onLayout={() => {
          if (tab.follow) end();
        }}
        onContentSizeChange={() => {
          if (tab.follow) end();
          else if (!restored.current) scroll.current?.scrollTo({ y: tab.scroll, animated: false });
          restored.current = true;
        }}
        onScroll={({ nativeEvent: e }) => {
          if (!restored.current) return;
          tab.scroll = e.contentOffset.y;
          tab.follow = e.contentSize.height - tab.scroll - e.layoutMeasurement.height < 44;
          follow(tab.follow);
        }}
      >
        {!messages.length && !busy && (
          <View style={{ flexGrow: 1, justifyContent: "center", alignItems: "center", gap: 10, padding: 12 }}>
            <View style={{ padding: 13, borderRadius: 16, backgroundColor: c.surface2 }}>
              <Icon name="MessagesSquare" color={c.foregroundMuted} size={25} />
            </View>
            <Text style={{ fontSize: 17, fontWeight: "600", color: c.foreground, textAlign: "center" }}>
              {tr("Pytanie na boku", "Ask on the side")}
            </Text>
            <Text
              style={{
                fontSize: small + 1,
                color: c.foregroundMuted,
                textAlign: "center",
                lineHeight: 20,
                maxWidth: 310,
              }}
            >
              {store.claude
                ? tr(
                    "Claude odpowie na podstawie zapisanej rozmowy z chwili pierwszego pytania oraz 20 ostatnich wymian w tej karcie. Tylko tekst, bez narzędzi.",
                    "Claude uses the saved conversation at first send and the last 20 exchanges in this tab. Text only, without tools.",
                  )
                : tr(
                    "Pierwsza wiadomość pobierze zapisany kontekst głównej rozmowy. Codex odpowie tutaj, bez edycji plików.",
                    "Your first message takes a snapshot of the main conversation. Codex answers here without editing files.",
                  )}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Icon name="LockKeyhole" size={12} color={c.foregroundMuted} />
              <Text style={{ fontSize: small, color: c.foregroundMuted }}>
                {tr("Historia tylko w pamięci", "History stays in memory")}
              </Text>
            </View>
          </View>
        )}
        {messages.map((m, i) => (
          <Message
            key={m.opId || m.id || i}
            tab={tab}
            item={m}
            streaming={i === stream}
            locked={tab.sending || !!chat?.expired}
          />
        ))}
        {busy && <Activity tab={tab} />}
        {!busy && chat?.outcome === "interrupted" && (
          <Text style={{ color: c.foregroundMuted, fontSize: small }}>
            {tr("Przerwano odpowiedź", "Response stopped")}
          </Text>
        )}
        {!!chat?.error && !running && (
          <Text selectable style={{ color: c.statusDanger, fontSize: small }}>
            {chat.error}
          </Text>
        )}
        {chat?.expired && (
          <Text style={{ color: c.foregroundMuted, fontSize: small }}>
            {chat.expired === "failure"
              ? tr("Utracono połączenie z sesją.", "Lost the session connection.")
              : chat.expired === "capacity"
                ? tr(
                    "Sesja zwolniła miejsce dla nowej rozmowy.",
                    "Session released to make room for a new conversation.",
                  )
                : tr("Sesja zakończona.", "Session ended.")}{" "}
            {tr("Historia jest dostępna do odczytu.", "History is read-only.")}
          </Text>
        )}
      </ScrollView>
      {!following && (
        <View
          style={{
            position: "absolute",
            bottom: 8,
            alignSelf: "center",
            borderRadius: 18,
            backgroundColor: c.surface1,
            borderWidth: 1,
            borderColor: c.border,
          }}
        >
          <Button
            icon="ArrowDown"
            text={tr("Na dół", "Latest")}
            label={tr("Na dół", "Jump to latest")}
            onPress={() => {
              tab.follow = true;
              follow(true);
              end();
            }}
          />
        </View>
      )}
    </View>
  );
}
