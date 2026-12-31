import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, Text, View, type TextInput as Input } from "react-native";
import { ScrollView, TextInput, Modal, HtmlFrame } from "@getpaseo/plugin/client/ui";
import { choices, type Tab } from "./launch";
import { Button, title, touch, usePanel } from "./ui";
import { composerAction } from "../shared/composer";
import { Photos } from "./photos";
import type { Effort } from "../shared/rpc";

function Queue({ tab }: { tab: Tab }) {
  const { store, tr, c, small } = usePanel();
  const chat = tab.chat!;
  const running = chat.phase === "running";
  const [collapsed, set] = useState(touch);
  return (
    <View style={{ backgroundColor: c.surface1, borderRadius: 12, paddingHorizontal: 5 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Button
          icon={collapsed ? "ChevronDown" : "ChevronUp"}
          text={tr("Kolejka", "Queued") + " · " + chat.queue.length}
          label={tr("Pokaż kolejkę", "Toggle queue")}
          onPress={() => set(!collapsed)}
        />
        <Button
          icon={chat.paused ? "Play" : "Pause"}
          text={chat.paused ? tr("Wznów", "Resume") : tr("Wstrzymaj", "Pause")}
          label={tr("Wstrzymaj lub wznów", "Pause or resume")}
          disabled={!!chat.expired}
          onPress={() => store.action(tab, { type: "pause", paused: !chat.paused })}
        />
      </View>
      {!collapsed && (
        <ScrollView nestedScrollEnabled style={{ maxHeight: 128 }} keyboardShouldPersistTaps="handled">
          {chat.queue.map((q, i) => (
            <View key={q.opId} style={{ padding: 5, borderTopWidth: 1, borderColor: c.border }}>
              <Text selectable numberOfLines={2} style={{ color: c.foreground, fontSize: small }}>
                {q.photos.length ? "▧ " + q.photos.length + "   " : ""}
                {q.prompt}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
                <Button
                  size={24}
                  icon="ArrowUp"
                  disabled={!i || chat.busy}
                  label={tr("Przesuń wyżej", "Move up")}
                  onPress={() => store.action(tab, { type: "move", item: q.opId, by: -1 })}
                />
                <Button
                  size={24}
                  icon="ArrowDown"
                  disabled={i === chat.queue.length - 1 || chat.busy}
                  label={tr("Przesuń niżej", "Move down")}
                  onPress={() => store.action(tab, { type: "move", item: q.opId, by: 1 })}
                />
                <Button
                  size={24}
                  icon="Pencil"
                  disabled={chat.busy || tab.sending}
                  label={tr("Edytuj", "Edit")}
                  onPress={() => store.edit(tab, q)}
                />
                <Button
                  size={24}
                  icon="X"
                  disabled={chat.busy}
                  label={tr("Usuń z kolejki", "Remove from queue")}
                  onPress={() => store.action(tab, { type: "remove", item: q.opId })}
                />
                <View style={{ flex: 1 }} />
                {!(store.claude && running) && (
                  <Button
                    size={24}
                    icon="CornerDownLeft"
                    text={running ? tr("Doprecyzuj", "Steer") : tr("Wyślij", "Send")}
                    label={tr("Wyślij teraz", "Send now")}
                    disabled={chat.busy}
                    onPress={() => store.action(tab, { type: "now", item: q.opId })}
                  />
                )}
              </View>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const polish: Record<Effort, string> = {
  none: "Brak",
  minimal: "Minimalny",
  low: "Niski",
  medium: "Średni",
  high: "Wysoki",
  xhigh: "Bardzo wysoki",
};
export function Composer({ tab, pick, reading }: { tab: Tab; pick: () => void; reading: boolean }) {
  const { store, c, tr, pl, small, body } = usePanel();
  const [picker, setPicker] = useState<"model" | "effort" | null>(null);
  const [height, setHeight] = useState(40);
  const [focused, focus] = useState(false);
  const composer = useRef<Input>(null);
  const running = tab.chat?.phase === "running";
  const enabled =
    store.connected &&
    !tab.sending &&
    !reading &&
    !tab.uncertain &&
    !tab.chat?.busy &&
    !!tab.model &&
    !!(tab.text.trim() || tab.photos.length);
  const send = (force = false) => {
    if (enabled) void store.send(tab, force);
  };
  const key = useRef(send);
  key.current = send;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const element = composer.current as unknown as HTMLTextAreaElement;
    if (!element?.addEventListener) return;
    const onKey = (e: KeyboardEvent) => {
      if (touch && !e.ctrlKey && !e.metaKey) return;
      const action = composerAction(e);
      if (action === "newline" || action === "ignore") return;
      e.preventDefault();
      e.stopPropagation();
      key.current(action === "steer");
    };
    element.addEventListener("keydown", onKey, true);
    if (!touch) element.focus();
    return () => element.removeEventListener("keydown", onKey, true);
  }, [tab.id, tab.chat?.expired]);
  // On web scrollHeight includes the current box height. Measure the natural
  // content after resetting it, otherwise every keystroke grows the editor.
  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const field = composer.current as unknown as HTMLTextAreaElement;
    if (!field?.style) return;
    field.style.outline = "none";
    const resize = () => {
      const scroll = field.scrollTop;
      field.style.height = "0px";
      field.style.height = Math.min(140, Math.max(40, field.scrollHeight + 2)) + "px";
      field.scrollTop = scroll;
    };
    resize();
    let width = field.clientWidth;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (width !== field.clientWidth) {
        width = field.clientWidth;
        resize();
      }
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [tab.text, tab.chat?.expired, body]);
  const model = store.models.find((m) => m.id === tab.model || m.aliases.includes(tab.model));
  const options = choices(store.models, tab.model).options;
  const queued = !!tab.chat?.queue.length;
  const effortLabel = (e: Effort) => (pl ? polish[e] : options.find((o) => o.id === e)?.label || e);
  const label = running || queued ? tr("Do kolejki", "Queue") : tr("Wyślij", "Send");
  const engine = tr("Model", "Model"),
    thinking = tr("Poziom rozumowania", "Reasoning effort");
  if (tab.chat?.expired)
    return (
      <View style={{ gap: 6, padding: 12 }}>
        {!!tab.chat.queue.length && (
          <Text style={{ color: c.foregroundMuted, fontSize: small }}>
            {tr("Niewysłane w kolejce", "Unsent in queue") + ": " + tab.chat.queue.length}
          </Text>
        )}
        <Button
          size={34}
          icon="Plus"
          kind="accent"
          label={tr("Nowy czat", "New chat")}
          text={tr("Nowy czat", "New chat")}
          onPress={() => store.newTab()}
        />
        {(!!tab.text || !!tab.photos.length || queued) && (
          <Button
            label={tr("Odzyskaj szkic", "Recover draft")}
            text={tr("Przenieś niewysłane do szkiców", "Recover unsent drafts")}
            onPress={() => store.recover(tab)}
          />
        )}
      </View>
    );
  return (
    <View style={{ paddingHorizontal: 10, paddingBottom: 10, gap: 6 }}>
      {queued && <Queue tab={tab} />}
      {tab.capacity && (
        <View style={{ padding: 8, gap: 4, borderRadius: 10, backgroundColor: c.surface2 }}>
          <Text style={{ fontSize: small, color: c.foreground }}>
            {tr(
              "Trzy sesje są zajęte. Poczekaj lub zakończ jedną z nich. Pytanie zostaje w szkicu.",
              "All three sessions are busy. Wait or end one below. Your question stays in the draft.",
            )}
          </Text>
          {tab.capacity.map((choice) => {
            const target = store.tabs.get(choice.id);
            return target && !target.chat?.expired ? (
              <Button
                key={choice.id}
                kind="danger"
                icon="Square"
                label={tr("Zakończ sesję", "End session")}
                text={tr("Zakończ", "End") + " · " + title(target, pl)}
                onPress={async () => {
                  if (await store.action(target, { type: "end" })) {
                    tab.capacity = undefined;
                    store.notify();
                  }
                }}
              />
            ) : null;
          })}
          <Button
            label={tr("Poczekaj", "Wait")}
            text={tr("Poczekaj", "Wait")}
            onPress={() => {
              tab.capacity = undefined;
              store.notify();
            }}
          />
        </View>
      )}
      {tab.uncertain && (
        <Button
          kind="subtle"
          label={tr("Odblokuj ręczne wysłanie", "Enable manual retry")}
          text={tr("Odblokuj ręczne wysłanie", "Enable manual retry")}
          onPress={() => {
            tab.uncertain = undefined;
            tab.error = "";
            store.notify();
          }}
        />
      )}
      <View
        style={{
          borderRadius: 17,
          borderWidth: 1,
          borderColor: focused ? c.accent : c.border,
          backgroundColor: c.surface1,
          padding: 6,
          gap: 3,
        }}
      >
        {tab.photos.length > 0 && (
          <Photos
            items={tab.photos}
            resolve={(p) => store.resolve(tab, p)}
            onRemove={tab.sending ? undefined : (id) => store.remove(tab, id)}
            colors={c}
            pl={pl}
          />
        )}
        <TextInput
          ref={composer}
          accessibilityLabel={tr("Pytanie poboczne", "Side question")}
          multiline
          placeholder={
            store.claude
              ? running
                ? tr("Dodaj pytanie do kolejki…", "Queue a follow-up…")
                : tr("Zapytaj Claude…", "Ask Claude…")
              : running
                ? tr("Doprecyzuj lub dodaj do kolejki…", "Steer or queue a follow-up…")
                : tr("Zapytaj Codexa…", "Ask Codex…")
          }
          placeholderTextColor={c.foregroundMuted}
          value={tab.text}
          onChangeText={(value) => {
            tab.text = value;
            store.notify();
          }}
          onFocus={() => focus(true)}
          onBlur={() => focus(false)}
          onContentSizeChange={
            Platform.OS === "web"
              ? undefined
              : (e) => setHeight(Math.max(40, Math.min(140, e.nativeEvent.contentSize.height)))
          }
          style={{
            color: c.foreground,
            fontSize: touch ? Math.max(16, body) : body,
            lineHeight: Math.round((touch ? Math.max(16, body) : body) * 1.45),
            height: tab.text ? height : 40,
            paddingHorizontal: 7,
            paddingVertical: 6,
            textAlignVertical: "top",
          }}
        />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
          {store.claude ? (
            <Text
              style={{ flex: 1, paddingLeft: 8, color: c.foregroundMuted, fontSize: small }}
              numberOfLines={1}
            >
              Claude · /btw · {tab.chat?.model || tab.model}
            </Text>
          ) : (
            <>
              {(Platform.OS === "web" || !!HtmlFrame) && (
                <Button
                  icon="Paperclip"
                  size={30}
                  label={tr("Dołącz obrazy", "Attach images")}
                  disabled={reading || tab.sending || !store.connected}
                  onPress={pick}
                />
              )}
              <View style={{ flex: 1, minWidth: touch ? 92 : 54 }}>
                <Button
                  text={model?.label || tab.model || engine}
                  label={engine + " · " + (model?.label || tab.model)}
                  icon="ChevronDown"
                  onPress={() => setPicker("model")}
                />
              </View>
              <Button
                text={effortLabel(tab.effort)}
                icon="Brain"
                label={thinking}
                onPress={() => setPicker("effort")}
              />
            </>
          )}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2, marginLeft: "auto" }}>
            {!store.claude && running && (
              <Button
                size={30}
                icon="CornerDownLeft"
                label={
                  touch ? tr("Doprecyzuj", "Steer") : tr("Doprecyzuj · Ctrl+Enter", "Steer · Ctrl+Enter")
                }
                disabled={!enabled}
                onPress={() => send(true)}
              />
            )}
            {(running || tab.chat?.phase === "opening") && (
              <Button
                size={30}
                icon="Square"
                kind="danger"
                label={tr("Zatrzymaj", "Stop")}
                onPress={() => store.action(tab, { type: "stop" })}
              />
            )}
            <Button
              icon={running || queued ? "ListPlus" : "ArrowUp"}
              label={touch ? label : label + " · Enter"}
              size={32}
              kind="accent"
              disabled={!enabled}
              onPress={() => send()}
            />
          </View>
        </View>
      </View>
      {picker && (
        <Modal
          title={picker === "model" ? engine : thinking}
          open
          onOpenChange={(open) => {
            if (!open) setPicker(null);
          }}
        >
          <Modal.Content>
            {picker === "model" && store.catalogError && (
              <Text style={{ color: c.statusWarning }}>
                {tr(
                  "Lista modeli niedostępna. Używam modelu głównej rozmowy.",
                  "Model list unavailable. Using the parent model.",
                )}
              </Text>
            )}
            {(picker === "model"
              ? store.models.length
                ? store.models
                : [{ id: tab.model, label: tab.model }]
              : options
            ).map((o) => {
              const active = picker === "model" ? o.id === (model?.id || tab.model) : o.id === tab.effort;
              const name = picker === "model" ? o.label : effortLabel(o.id as Effort);
              return (
                <Button
                  key={o.id}
                  size={36}
                  label={name}
                  text={name}
                  active={active}
                  icon={active ? "Check" : undefined}
                  onPress={() => {
                    if (picker === "model") store.setModel(tab, o.id);
                    else {
                      tab.effort = o.id as Effort;
                      store.notify();
                    }
                    setPicker(null);
                  }}
                />
              );
            })}
          </Modal.Content>
        </Modal>
      )}
    </View>
  );
}
