import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Pressable,
  Text,
  View,
  KeyboardAvoidingView,
  Platform,
  type ScrollView as Scroll,
} from "react-native";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import type { Controller, Tab } from "./launch";
import { Button, Context, Status, title, touch, usePanel } from "./ui";
import { Conversation } from "./conversation";
import { Composer } from "./composer";
import { ImagePicker } from "./image-picker";
import { usePhotoInput } from "./photos";

function Tabs({ openHistory }: { openHistory: () => void }) {
  const { store, tr, c, small, pl } = usePanel();
  const scroll = useRef<Scroll>(null);
  const positions = useRef(new Map<string, number>());
  const reveal = () =>
    scroll.current?.scrollTo({
      x: Math.max(0, (positions.current.get(store.active) ?? 0) - 20),
      animated: false,
    });
  useEffect(reveal, [store.active]);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 6,
        gap: 3,
        borderBottomWidth: 1,
        borderColor: c.border,
        paddingVertical: 6,
      }}
    >
      <Button label={tr("Historia rozmów", "Conversation history")} icon="History" onPress={openHistory} />
      <ScrollView
        ref={scroll}
        horizontal
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: 4 }}
        onContentSizeChange={reveal}
      >
        {[...store.tabs.values()]
          .filter((t) => t.open)
          .map((tab) => {
            const active = tab === store.selected;
            const name = title(tab, pl);
            return (
              <View
                key={tab.id}
                onLayout={({ nativeEvent }) => {
                  positions.current.set(tab.id, nativeEvent.layout.x);
                  if (active) reveal();
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingRight: 3,
                  borderWidth: 1,
                  borderColor: active ? c.border : "transparent",
                  backgroundColor: active ? c.surface2 : "transparent",
                  borderRadius: 9,
                  maxWidth: 176,
                }}
              >
                <Pressable
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={name}
                  onPress={() => store.select(tab)}
                  style={{
                    alignItems: "center",
                    flexDirection: "row",
                    paddingLeft: 9,
                    paddingRight: 5,
                    gap: 6,
                    height: touch ? 42 : 31,
                    flexShrink: 1,
                  }}
                >
                  {tab.sending || tab.chat?.phase === "running" ? (
                    <ActivityIndicator size="small" color={c.accent} />
                  ) : (
                    <Status tab={tab} />
                  )}
                  <Text
                    numberOfLines={1}
                    style={{
                      fontWeight: active ? "600" : "400",
                      fontSize: small,
                      color: active ? c.foreground : c.foregroundMuted,
                      flexShrink: 1,
                    }}
                  >
                    {name}
                  </Text>
                </Pressable>
                <Button
                  size={23}
                  label={tr("Zamknij kartę", "Close tab") + " · " + name}
                  icon="X"
                  onPress={() => store.close(tab)}
                />
              </View>
            );
          })}
      </ScrollView>
      <Button label={tr("Nowy czat", "New chat")} icon="Plus" onPress={() => store.newTab()} />
    </View>
  );
}
function History({ close }: { close: () => void }) {
  const { store, tr, c, small, pl } = usePanel();
  const [query, search] = useState("");
  const [editing, edit] = useState<Tab>();
  const [name, rename] = useState("");
  const [deleting, confirm] = useState<Tab>();
  const needle = query.trim().toLocaleLowerCase();
  const matches = (s: string) => s.toLocaleLowerCase().includes(needle);
  const rows = [...store.tabs.values()]
    .reverse()
    .filter((t) => matches(title(t, pl)) || matches(t.text) || t.chat?.messages.some((m) => matches(m.text)))
    .sort((a, b) => (b.chat?.updated ?? Infinity) - (a.chat?.updated ?? Infinity));
  const field = {
    ...(touch ? { fontSize: 16, minHeight: 44 } : {}),
    borderWidth: 1,
    borderRadius: 10,
    borderColor: c.border,
    color: c.foreground,
    padding: 10,
  };
  const find = tr("Szukaj w rozmowach", "Search conversations");
  return (
    <Modal
      title={tr("Historia rozmów", "Conversation history")}
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <Modal.Content>
        <TextInput
          autoFocus
          accessibilityLabel={find}
          placeholder={find}
          placeholderTextColor={c.foregroundMuted}
          value={query}
          onChangeText={search}
          style={field}
        />
        {!rows.length && (
          <Text style={{ color: c.foregroundMuted }}>{tr("Brak rozmów", "No conversations")}</Text>
        )}
        {rows.map((t) => (
          <View
            key={t.id}
            style={{ paddingVertical: 5, borderBottomWidth: 1, borderColor: c.border, gap: 6 }}
          >
            {editing === t ? (
              <View style={{ flexDirection: "row", gap: 4, alignItems: "center" }}>
                <TextInput
                  style={{ ...field, flex: 1 }}
                  maxLength={100}
                  value={name}
                  onChangeText={rename}
                  autoFocus
                  accessibilityLabel={tr("Nazwa rozmowy", "Conversation title")}
                />
                <Button
                  icon="Check"
                  disabled={!name.trim()}
                  label={tr("Zapisz", "Save")}
                  onPress={async () => {
                    if (!t.chat || (await store.action(t, { type: "rename", title: name.trim() }))) {
                      t.title = name.trim();
                      store.notify();
                      edit(undefined);
                    }
                  }}
                />
                <Button icon="X" label={tr("Anuluj", "Cancel")} onPress={() => edit(undefined)} />
              </View>
            ) : (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Pressable
                  style={{ flex: 1, gap: 5 }}
                  accessibilityRole="button"
                  onPress={() => {
                    store.select(t);
                    close();
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                    <Status tab={t} />
                    <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "500", flexShrink: 1 }}>
                      {title(t, pl)}
                    </Text>
                  </View>
                  <Text style={{ fontSize: small, color: c.foregroundMuted }}>
                    {t.chat?.expired
                      ? tr("Do odczytu", "Read only")
                      : t.chat?.phase === "running"
                        ? tr("W toku", "Running")
                        : !t.chat?.messages.length
                          ? tr("Szkic", "Draft")
                          : tr("Gotowe", "Ready")}
                    {t.chat
                      ? " · " +
                        new Date(t.chat.updated).toLocaleString(pl ? "pl-PL" : "en-US", {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })
                      : ""}
                  </Text>
                </Pressable>
                <Button
                  icon="Pencil"
                  label={tr("Zmień nazwę", "Rename")}
                  onPress={() => {
                    rename(title(t, pl));
                    edit(t);
                    confirm(undefined);
                  }}
                />
                <Button
                  icon="Trash2"
                  label={tr("Usuń", "Delete")}
                  onPress={() => {
                    confirm(t);
                    edit(undefined);
                  }}
                />
              </View>
            )}
            {deleting === t && (
              <View style={{ gap: 4 }}>
                <Text style={{ color: c.foreground, fontSize: small }}>
                  {tr("Usunąć całą rozmowę i zakończyć sesję?", "Delete all messages and end this session?")}
                </Text>
                <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                  <Button
                    label={tr("Anuluj", "Cancel")}
                    text={tr("Anuluj", "Cancel")}
                    onPress={() => confirm(undefined)}
                  />
                  <Button
                    kind="danger"
                    label={tr("Usuń rozmowę", "Delete permanently")}
                    text={tr("Usuń rozmowę", "Delete permanently")}
                    onPress={async () => {
                      if (await store.action(t, { type: "delete" })) confirm(undefined);
                    }}
                  />
                </View>
              </View>
            )}
          </View>
        ))}
        <Text style={{ fontSize: small, color: c.foregroundMuted }}>
          {tr(
            "Restart demona lub wtyczki usuwa historię i obrazy.",
            "Restarting the daemon or plugin clears history and images.",
          )}
        </Text>
      </Modal.Content>
    </Modal>
  );
}

function Details({ tab, close }: { tab: Tab; close: () => void }) {
  const { c, tr, small, store } = usePanel();
  const state = tab.chat,
    d = state?.diagnostics,
    u = state?.usage;
  const seconds = (value?: number | null) => (value == null ? "—" : (value / 1000).toFixed(2) + " s");
  const values = [
    ["Model", state?.model || tab.model],
    [tr("Pobranie kontekstu", "Fork"), seconds(d?.forkMs)],
    [tr("Przyjęcie pytania", "Accepted"), seconds(d?.acceptedMs)],
    [tr("Pierwszy tekst", "First text"), seconds(d?.firstTextMs)],
    [tr("Cała odpowiedź", "Completed"), seconds(d?.completedMs)],
    [tr("Ponowne połączenia", "Reconnects"), d?.retries ?? 0],
    ...(store.claude
      ? []
      : [
          [tr("Kompakcje", "Compactions"), d?.compactions ?? 0],
          [tr("Tokeny wejściowe", "Input tokens"), u?.input ?? "—"],
          [tr("Z pamięci podręcznej", "Cached tokens"), u?.cached ?? "—"],
          [tr("Tokeny odpowiedzi", "Output tokens"), u?.output ?? "—"],
        ]),
  ];
  return (
    <Modal
      title={tr("Szczegóły rozmowy", "Conversation details")}
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <Modal.Content>
        {values.map(([k, v]) => (
          <View key={k} style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
            <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: small }}>{k}</Text>
            <Text
              selectable
              style={{
                maxWidth: "55%",
                flexShrink: 1,
                textAlign: "right",
                color: c.foreground,
                fontSize: small,
              }}
            >
              {v}
            </Text>
          </View>
        ))}
        <Text style={{ color: c.foregroundMuted, fontSize: small }}>
          {tr(
            "Kontekst z pierwszej wiadomości. Wyślij /side w głównej rozmowie, aby pobrać świeży kontekst.",
            "Context is frozen at first send. Use /side in the main conversation for a fresh snapshot.",
          )}
        </Text>
      </Modal.Content>
    </Modal>
  );
}

export function SidePanel({ store, theme }: PluginAgentPanelProps & { store: Controller }) {
  useSyncExternalStore(store.listen, store.getSnapshot, store.getSnapshot);
  const [modal, show] = useState<"history" | "details" | null>(null);
  const t = store.selected,
    pl = store.pl,
    c = theme.colors;
  const [picking, setPicking] = useState<Tab>();
  const canPick = !!t && store.connected && !store.claude && !t.chat?.expired && !t.sending && !modal;
  useEffect(() => {
    if (picking && (t !== picking || !canPick)) setPicking(undefined);
  }, [t, picking, canPick]);
  const input = usePhotoInput({
    onAdd: store.add,
    onError: store.report,
    pl,
    chatId: t?.id || "",
    disabled: !canPick,
  });
  const error = store.error || t?.error;
  const composer = t && (
    <Composer
      key={"composer-" + t.id}
      tab={t}
      pick={
        Platform.OS === "web"
          ? input.pick
          : () => {
              if (canPick) setPicking(t);
            }
      }
      reading={input.reading || !!picking}
    />
  );
  const footerScroll = useRef<Scroll>(null);
  useEffect(() => {
    if (error) footerScroll.current?.scrollTo({ y: 0, animated: false });
  }, [error]);
  const footer = (
    <>
      {error && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 12,
            paddingVertical: 4,
            gap: 4,
          }}
        >
          <Text
            selectable
            accessibilityLiveRegion="polite"
            style={{ flex: 1, color: c.statusWarning, fontSize: 12 }}
          >
            {error}
          </Text>
          <Button
            icon={store.error ? "RefreshCw" : "X"}
            label={store.error ? (pl ? "Połącz" : "Reconnect") : pl ? "Zamknij" : "Dismiss"}
            onPress={() => (store.error ? store.connect() : t && store.report(t.id, ""))}
          />
        </View>
      )}
      {t?.chat && (
        <View
          style={{
            paddingHorizontal: 10,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1, paddingLeft: 4 }}>
            <Icon name={t.chat.expired ? "History" : "LockKeyhole"} color={c.foregroundMuted} size={12} />
            <Text
              numberOfLines={1}
              style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 11 }}
            >
              {t.chat.expired
                ? pl
                  ? "Tylko do odczytu"
                  : "Read only"
                : pl
                  ? "Kontekst z początku rozmowy"
                  : "Context at first send"}
            </Text>
          </View>
          <Button
            icon="ChartNoAxesColumn"
            size={25}
            label={pl ? "Statystyki" : "Usage and timing"}
            onPress={() => show("details")}
          />
        </View>
      )}
      {composer}
    </>
  );
  const outer = useRef<View>(null);
  const [offset, setOffset] = useState(0);
  const Layout = Platform.OS === "ios" ? KeyboardAvoidingView : View;
  const value = useMemo(() => ({ store, theme }), [store, theme]);
  return (
    <Context.Provider value={value}>
      <View
        ref={outer}
        style={{ flex: 1, minHeight: 0 }}
        onLayout={() => {
          // The panel may start below a workspace header. Keyboard coordinates are window-relative.
          if (Platform.OS === "ios")
            outer.current?.measureInWindow((_x, y) => {
              if (Number.isFinite(y)) setOffset(y);
            });
        }}
      >
        <Layout
          {...(Platform.OS === "ios" ? { behavior: "padding" as const, keyboardVerticalOffset: offset } : {})}
          style={{ flex: 1, minHeight: 0 }}
        >
          <View ref={input.ref} style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: c.surface0 }}>
            <Tabs openHistory={() => show("history")} />
            {!store.connected && !store.error && (
              <View style={{ flexDirection: "row", alignItems: "center", padding: 10, gap: 6 }}>
                <ActivityIndicator size="small" color={c.accent} />
                <Text style={{ color: c.foregroundMuted }}>{pl ? "Łączenie…" : "Connecting…"}</Text>
              </View>
            )}
            <View style={{ flex: 1, minHeight: 0 }}>
              {t ? (
                <Conversation key={"transcript-" + t.id} tab={t} />
              ) : (
                <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 6 }}>
                  <Button
                    text={pl ? "Nowy czat" : "New chat"}
                    icon="Plus"
                    label={pl ? "Nowy czat" : "New chat"}
                    onPress={() => store.newTab()}
                  />
                  <Button
                    text={pl ? "Otwórz historię" : "Open history"}
                    icon="History"
                    label={pl ? "Historia" : "History"}
                    onPress={() => show("history")}
                  />
                </View>
              )}
              {touch ? (
                <ScrollView
                  ref={footerScroll}
                  keyboardShouldPersistTaps="handled"
                  nestedScrollEnabled
                  style={{ flexGrow: 0, flexShrink: 1, maxHeight: "72%" }}
                  onLayout={() => {
                    if (!error) footerScroll.current?.scrollToEnd({ animated: false });
                  }}
                >
                  {footer}
                </ScrollView>
              ) : (
                footer
              )}
            </View>
            {picking && picking === t && canPick && (
              <ImagePicker key={t.id} tab={t} close={() => setPicking(undefined)} />
            )}
            {modal === "history" && <History close={() => show(null)} />}
            {modal === "details" && t && <Details tab={t} close={() => show(null)} />}
            {input.dragging && (
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  inset: 8,
                  borderRadius: 15,
                  borderWidth: 2,
                  borderStyle: "dashed",
                  borderColor: c.accent,
                  backgroundColor: c.surface1,
                  opacity: 0.96,
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 9,
                }}
              >
                <Icon name="ImagePlus" color={c.accent} size={26} />
                <Text style={{ color: c.foreground }}>{pl ? "Upuść obrazy tutaj" : "Drop images here"}</Text>
              </View>
            )}
          </View>
        </Layout>
      </View>
    </Context.Provider>
  );
}
