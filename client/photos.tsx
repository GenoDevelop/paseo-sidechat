import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Modal, Platform, Pressable, SafeAreaView, Text, View } from "react-native";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { PHOTO_TYPES, validatePhotos, verifyImage, type LocalPhoto, type Photo } from "../shared/photos";

type Colors = PluginAgentPanelProps["theme"]["colors"];
type InputOptions = {
  onAdd(chatId: string, photos: LocalPhoto[]): void;
  onError(chatId: string, err: string): void;
  pl: boolean;
  disabled: boolean;
  chatId: string;
};

// Web Crypto also exposes getRandomValues on non-HTTPS LAN hosts.
function photoId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = 0x40 | (bytes[6] & 15);
  bytes[8] = 0x80 | (bytes[8] & 63);
  const hex = Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

async function readFile(file: File, item: Photo, pl: boolean): Promise<LocalPhoto> {
  try {
    const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (!verifyImage(signature, item.mime)) throw new Error();
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onabort = reader.onerror = reject;
      reader.readAsDataURL(file.slice(0, file.size, item.mime));
    });
    const image = document.createElement("img");
    image.src = url;
    await image.decode();
    return { ...item, url };
  } catch {
    throw new Error(
      pl ? "Nie można odczytać obrazu „" + item.name + "”." : "Could not read the image “" + item.name + "”.",
    );
  }
}

function transferFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  if (data.files.length) return Array.from(data.files);
  // Some clipboard implementations expose screenshots only through items.
  const files: File[] = [];
  for (const item of Array.from(data.items || [])) {
    const file = item.kind === "file" && item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

export function usePhotoInput({ onAdd, onError, pl, disabled, chatId }: InputOptions) {
  const ref = useRef<View>(null);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState<string[]>([]);

  async function add(files: File[]) {
    if (!files.length || disabled) return;
    // Hold the original target through the async read, including tab changes.
    setPending((ids) => [...ids, chatId]);
    try {
      const items = files.map((file) => ({
        id: photoId(),
        size: file.size,
        name: (file.name || "image").slice(0, 120),
        mime:
          file.type ||
          (/\.png$/i.test(file.name)
            ? "image/png"
            : /\.jpe?g$/i.test(file.name)
              ? "image/jpeg"
              : /\.webp$/i.test(file.name)
                ? "image/webp"
                : ""),
      }));
      validatePhotos(items, pl);
      const photos: LocalPhoto[] = [];
      for (let i = 0; i < files.length; i++) photos.push(await readFile(files[i], items[i], pl));
      onAdd(chatId, photos);
    } catch (error) {
      onError(chatId, error instanceof Error ? error.message : String(error));
    } finally {
      setPending((ids) => {
        const index = ids.indexOf(chatId);
        return index < 0 ? ids : [...ids.slice(0, index), ...ids.slice(index + 1)];
      });
    }
  }

  function pick() {
    if (Platform.OS !== "web" || disabled) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = PHOTO_TYPES.join(",");
    input.multiple = true;
    input.onchange = () => void add(Array.from(input.files || []));
    input.click();
  }

  // Capture only file events targeting this panel. Ordinary clipboard text and
  // drops elsewhere (especially in the main Paseo composer) belong to the host.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = ref.current as unknown as HTMLElement | null;
    if (!node?.addEventListener) return;
    function consume(event: Event) {
      event.preventDefault();
      event.stopPropagation();
    }
    function paste(event: ClipboardEvent) {
      const files = transferFiles(event.clipboardData);
      if (!files.length || disabled) return;
      consume(event);
      void add(files);
    }
    function drag(event: DragEvent) {
      if (!event.dataTransfer?.types.includes("Files")) return;
      consume(event);
      event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      setDragging(!disabled);
    }
    function leave(event: DragEvent) {
      if (!(event.relatedTarget instanceof Node) || !node?.contains(event.relatedTarget)) setDragging(false);
    }
    function drop(event: DragEvent) {
      setDragging(false);
      if (!event.dataTransfer?.types.includes("Files")) return;
      consume(event);
      void add(transferFiles(event.dataTransfer));
    }
    node.addEventListener("paste", paste, true);
    node.addEventListener("dragover", drag, true);
    node.addEventListener("dragleave", leave, true);
    node.addEventListener("drop", drop, true);
    return () => {
      node.removeEventListener("paste", paste, true);
      node.removeEventListener("dragover", drag, true);
      node.removeEventListener("dragleave", leave, true);
      node.removeEventListener("drop", drop, true);
    };
  });
  return { ref, pick, dragging, reading: pending.includes(chatId) };
}

type GalleryProps = {
  items: readonly Photo[];
  resolve(item: Photo): Promise<string>;
  onRemove?(id: string): void;
  colors: Colors;
  pl: boolean;
};

export function Photos({ items, ...props }: GalleryProps) {
  if (!items.length) return null;
  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0 }}
      contentContainerStyle={{ gap: 6, paddingVertical: 4 }}
    >
      {items.map((item) => (
        <Thumbnail key={item.id} item={item} {...props} />
      ))}
    </ScrollView>
  );
}

function Thumbnail({ item, resolve, onRemove, colors, pl }: Omit<GalleryProps, "items"> & { item: Photo }) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const size = onRemove ? 56 : 84;
  // IDs refer to immutable bytes. Streaming text can replace both item and
  // resolve on every render without triggering more image downloads.
  useEffect(() => {
    let cancelled = false;
    resolve(item)
      .then((value) => {
        if (!cancelled) setUrl(value);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [item.id, attempt]);

  return (
    <View style={{ paddingRight: onRemove ? 4 : 0, paddingTop: onRemove ? 4 : 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          (failed ? (pl ? "Wczytaj ponownie " : "Retry loading ") : pl ? "Powiększ " : "Enlarge ") + item.name
        }
        disabled={!url && !failed}
        onPress={() => {
          if (failed) {
            setFailed(false);
            setUrl(undefined);
            setAttempt((n) => n + 1);
          } else setOpen(true);
        }}
        style={({ pressed }) => ({
          width: size,
          height: size,
          overflow: "hidden",
          borderRadius: 9,
          backgroundColor: colors.surface2,
          borderWidth: 1,
          borderColor: colors.border,
          justifyContent: "center",
          alignItems: "center",
          opacity: pressed ? 0.75 : 1,
        })}
      >
        {failed ? (
          <Icon name="RefreshCw" size={18} color={colors.foregroundMuted} />
        ) : url ? (
          <Image
            accessibilityLabel={item.name}
            source={{ uri: url }}
            resizeMode="cover"
            style={{ width: size, height: size }}
            onError={() => setFailed(true)}
          />
        ) : (
          <ActivityIndicator size="small" color={colors.foregroundMuted} />
        )}
      </Pressable>
      {onRemove && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={(pl ? "Usuń obraz " : "Remove image ") + item.name}
          hitSlop={3}
          onPress={() => onRemove(item.id)}
          style={{
            position: "absolute",
            right: 0,
            top: 0,
            width: Platform.OS === "web" ? 21 : 30,
            height: Platform.OS === "web" ? 21 : 30,
            borderRadius: 11,
            borderWidth: 1,
            borderColor: colors.border,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.surface0,
          }}
        >
          <Icon name="X" color={colors.foreground} size={13} />
        </Pressable>
      )}
      {open && url && <Preview url={url} name={item.name} pl={pl} close={() => setOpen(false)} />}
    </View>
  );
}

function Preview({ url, name, pl, close }: { url: string; name: string; pl: boolean; close(): void }) {
  const canvas = useRef<View>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const origin = useRef({ x: 0, y: 0 });
  const bounds = useRef({ width: 0, height: 0 });
  function fit() {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  }
  function scale(factor: number) {
    const next = Math.max(1, Math.min(12, zoom * factor));
    setOffset(({ x, y }) => {
      const ratio = zoom > 1 ? (next - 1) / (zoom - 1) : 0;
      return { x: x * ratio, y: y * ratio };
    });
    setZoom(next);
  }
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const element = canvas.current as unknown as HTMLElement | null;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      scale(event.deltaY < 0 ? 1.15 : 1 / 1.15);
    }
    function key(event: KeyboardEvent) {
      if (event.key === "Escape") close();
      else if (event.key === "+" || event.key === "=") scale(1.5);
      else if (event.key === "-") scale(1 / 1.5);
      else if (event.key === "0") fit();
      else return;
      event.preventDefault();
      event.stopPropagation();
    }
    element?.addEventListener("wheel", wheel, { passive: false });
    document.addEventListener("keydown", key, true);
    return () => {
      element?.removeEventListener("wheel", wheel);
      document.removeEventListener("keydown", key, true);
    };
  });
  function control(icon: string, label: string, press: () => void) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={press}
        style={({ pressed }) => ({
          width: Platform.OS === "web" ? 36 : 44,
          height: Platform.OS === "web" ? 36 : 44,
          justifyContent: "center",
          alignItems: "center",
          borderRadius: 18,
          backgroundColor: pressed ? "#48505c" : "#282e37",
        })}
      >
        <Icon name={icon} color="#fff" size={17} />
      </Pressable>
    );
  }
  const Screen = Platform.OS === "ios" ? SafeAreaView : View;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <Screen style={{ flex: 1, backgroundColor: "rgba(10,12,16,0.96)" }}>
        <View style={{ flex: 1, padding: 14, gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Text numberOfLines={1} style={{ color: "#fff", flex: 1, fontSize: 14 }}>
              {name}
            </Text>
            {control("X", pl ? "Zamknij podgląd" : "Close preview", close)}
          </View>
          <View
            ref={canvas}
            style={{ flex: 1, overflow: "hidden" }}
            onLayout={(event) => {
              bounds.current = event.nativeEvent.layout;
            }}
            onStartShouldSetResponder={() => zoom > 1}
            onResponderGrant={({ nativeEvent }) => {
              origin.current = { x: nativeEvent.pageX - offset.x, y: nativeEvent.pageY - offset.y };
            }}
            onResponderMove={({ nativeEvent }) => {
              const limit = (pos: number, size: number) => {
                const max = (size * (zoom - 1)) / 2;
                return Math.min(max, Math.max(-max, pos));
              };
              setOffset({
                x: limit(nativeEvent.pageX - origin.current.x, bounds.current.width),
                y: limit(nativeEvent.pageY - origin.current.y, bounds.current.height),
              });
            }}
          >
            <Image
              source={{ uri: url }}
              accessibilityLabel={name}
              resizeMode="contain"
              style={{
                width: "100%",
                height: "100%",
                transform: [{ translateX: offset.x }, { translateY: offset.y }, { scale: zoom }],
              }}
            />
          </View>
          <View style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 8 }}>
            {control("ZoomOut", pl ? "Pomniejsz" : "Zoom out", () => scale(1 / 1.5))}
            <Text style={{ color: "#fff", textAlign: "center", width: 54 }}>{Math.round(zoom * 100)}%</Text>
            {control("ZoomIn", pl ? "Powiększ" : "Zoom in", () => scale(1.5))}
            {control("Maximize", pl ? "Dopasuj do okna" : "Fit to window", fit)}
          </View>
        </View>
      </Screen>
    </Modal>
  );
}
