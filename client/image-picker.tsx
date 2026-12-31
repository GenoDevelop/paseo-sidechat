import React, { useEffect, useRef, useState } from "react";
import { HtmlFrame, Modal, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import type { Tab } from "./launch";
import { usePanel } from "./ui";
import { imageReceiver, pickerPage } from "./mobile-images";

/** Mounted only for the originating Codex draft. Closing discards the whole in-flight batch. */
export function ImagePicker({ tab, close }: { tab: Tab; close(): void }) {
  const { store, pl, tr } = usePanel();
  const frame = useRef<HtmlFrameHandle>(null);
  const [receive] = useState(() => imageReceiver(pl, tab.photos));
  const finished = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    finished.current = false;
    return () => {
      finished.current = true;
      clearTimeout(timer.current);
    };
  }, []);
  const active = () =>
    !finished.current &&
    store.selected === tab &&
    store.connected &&
    !store.claude &&
    !tab.sending &&
    !tab.chat?.expired;
  function cancel() {
    finished.current = true;
    clearTimeout(timer.current);
    close();
  }
  function fail(reason?: string) {
    if (!active()) return;
    cancel();
    store.report(
      tab.id,
      reason ||
        tr(
          "Nie można wczytać zdjęć w tej wersji aplikacji. Spróbuj w przeglądarce.",
          "Photos unavailable on this client. Try the web app.",
        ),
    );
  }
  const message = (value: unknown) => {
    if (!active()) return;
    try {
      const photos = receive(value);
      if (photos) {
        cancel();
        store.add(tab.id, photos);
        return;
      }
      clearTimeout(timer.current);
      timer.current = setTimeout(() => fail(), 30000);
      frame.current?.postMessage({ next: true });
    } catch (e) {
      fail(e instanceof Error ? e.message : undefined);
    }
  };
  return (
    <Modal
      title={tr("Dołącz obrazy", "Attach images")}
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <Modal.Content>
        <HtmlFrame
          ref={frame}
          html={pickerPage(pl)}
          height={114}
          onMessage={message}
          onError={(event) => {
            if (event.type !== "navigation") fail();
          }}
        />
      </Modal.Content>
    </Modal>
  );
}
