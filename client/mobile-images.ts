import {
  PHOTO_TYPES,
  PHOTO_BYTES,
  PHOTO_LIMIT,
  validatePhotos,
  verifyImage,
  type LocalPhoto,
  type Photo,
} from "../shared/photos";

// HtmlFrame accepts at most 4 MB per message. Transfer just one bounded
// base64 chunk at a time and wait for the host to acknowledge its offset.
export const PART = 256 * 1024;
let serial = 0;
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function signature(data: string) {
  // Native JS engines need not provide atob. Only the first 12 bytes are needed.
  const head = new Uint8Array(12);
  for (let i = 0; i < 16; i += 4) {
    let n = 0;
    for (let j = 0; j < 4; j++) n = n * 64 + Math.max(0, alphabet.indexOf(data[i + j]));
    head.set([n >> 16, n >> 8, n], (i / 4) * 3);
  }
  return head;
}

/** One picker, one batch. Never publish a partial selection to a draft. */
export function imageReceiver(pl: boolean, existing: readonly Photo[]) {
  const invalid = () =>
    new Error(
      pl ? "Nie udało się odczytać obrazu. Spróbuj ponownie." : "Could not read the image. Please try again.",
    );
  let items: readonly Photo[] | undefined;
  const ready: LocalPhoto[] = [];
  let chunks: string[] = [];
  let offset = 0;
  let closed = false;
  return function receive(value: unknown): LocalPhoto[] | undefined {
    if (closed || !value || typeof value !== "object") throw invalid();
    const msg = value as Record<string, unknown>;
    if (!items) {
      if (!Array.isArray(msg.files) || !msg.files.length) throw invalid();
      if (msg.files.length > PHOTO_LIMIT)
        throw new Error(pl ? "Możesz dodać do 8 obrazów." : "Attach up to 8 images.");
      const list = msg.files.map((file: unknown) => {
        if (!file || typeof file !== "object") throw invalid();
        const { name, mime, size } = file as Record<string, unknown>;
        if (typeof name !== "string" || typeof mime !== "string" || typeof size !== "number") throw invalid();
        return {
          id: "photo-" + Date.now().toString(36) + "-" + ++serial,
          name: name.slice(0, 120) || "image",
          size,
          mime,
        };
      });
      validatePhotos(list, pl);
      validatePhotos([...existing, ...list], pl);
      items = list;
      return;
    }
    const photo = items[ready.length];
    const total = 4 * Math.ceil(photo.size / 3);
    const data = msg.data;
    const remaining = total - offset;
    if (
      msg.index !== ready.length ||
      msg.offset !== offset ||
      typeof data !== "string" ||
      data.length !== Math.min(PART, remaining)
    )
      throw invalid();
    const padding = remaining > PART ? 0 : (3 - (photo.size % 3)) % 3;
    if (!data.endsWith("=".repeat(padding)) || /[^A-Za-z0-9+/]/.test(data.slice(0, data.length - padding)))
      throw invalid();
    if (offset === 0 && !verifyImage(signature(data), photo.mime)) throw invalid();
    chunks.push(data);
    offset += data.length;
    if (offset === total) {
      ready.push({ ...photo, url: "data:" + photo.mime + ";base64," + chunks.join("") });
      chunks = [];
      offset = 0;
    }
    if (ready.length === items.length) {
      closed = true;
      return ready;
    }
  };
}

// Only fixed strings and constants enter this page. File names, image bytes
// and conversation text are never interpolated into markup or executable code.
export function pickerPage(pl: boolean) {
  return `<style>
  :root{color-scheme:light dark;font:16px system-ui}body{margin:0;text-align:center}
  label{display:block;position:relative;background:#4555bb;color:white;padding:13px;border-radius:12px}
  input{position:absolute;inset:0;width:100%;height:100%;opacity:0}
  label:focus-within{outline:2px solid currentColor;outline-offset:-4px}
  p{font-size:13px;margin:9px 0}
  </style>
  <label>${pl ? "Wybierz zdjęcia lub pliki" : "Choose photos or files"}<input type="file" multiple accept="${PHOTO_TYPES.join(",")}"></label>
  <p role="status">PNG · JPEG · WebP · ${PHOTO_LIMIT} ${pl ? "obrazów" : "images"} · ${PHOTO_BYTES / 1048576} MiB</p>
  <script>
  const field = document.querySelector("input"), statusLine = document.querySelector("p");
  let ack;
  window.addEventListener("message", e => {
    if (e.data && e.data.next === true && ack) {const resolve=ack; ack=null; resolve();}
  });
  const post = message => new Promise(resolve => {ack = resolve; window.parent.postMessage(message, "*");});
  const read = file => new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reader.onabort = reject;
    reader.readAsDataURL(file);
  });
  field.onchange = async () => {
    const files = Array.from(field.files);
    if (!files.length || field.disabled) return;
    field.disabled = true;
    try {
      const items = files.map(f => ({size:f.size,name:f.name.slice(0,120),mime:f.type || ({png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp"}[f.name.split(".").pop().toLowerCase()] || "")}));
      await post({files:items});
      for (let index = 0; index < files.length; index++) {
        statusLine.textContent = "${pl ? "Wczytywanie" : "Reading"} " + (index + 1) + " / " + files.length;
        const url = await read(files[index].slice(0,files[index].size,items[index].mime));
        const image = new Image();
        image.src = url;
        await image.decode();
        const data = url.slice(url.indexOf(",")+1);
        for(let offset=0;offset<data.length;offset+=${PART}) {
          await post({index,offset,data:data.slice(offset,offset+${PART})});
        }
      }
    } catch {window.parent.postMessage({error:true}, "*");}
  };
  </script>`;
}
