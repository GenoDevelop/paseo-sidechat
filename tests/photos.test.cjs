const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const crypto = require("node:crypto").webcrypto;
const { File } = require("node:buffer");

function load(path, imports = {}, globals = {}) {
  const source = fs.readFileSync(require.resolve(path), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const target = {};
  new Function("exports", "require", ...Object.keys(globals), outputText)(
    target,
    (name) => imports[name] || require(name),
    ...Object.values(globals),
  );
  return target;
}

const photos = load("../shared/photos.ts");
const { validatePhotos, verifyImage, PHOTO_BYTES } = photos;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const screenshot = new File([png], "screenshot.png", { type: "image/png" });

test("Photo validation allows the exact count and aggregate byte limits", () => {
  const batch = Array.from({ length: 8 }, (_, i) => ({
    id: "image-" + i,
    size: PHOTO_BYTES / 8,
    mime: "image/png",
    name: "test.png",
  }));
  validatePhotos([]);
  validatePhotos(batch);
  assert.throws(() => validatePhotos([...batch, batch[0]]), /8 images/);
  assert.throws(() => validatePhotos([batch[0], batch[0]]), /already/);
  batch[0].size++;
  assert.throws(() => validatePhotos(batch, true), /20 MB/);
  batch[0].size = 0;
  assert.throws(() => validatePhotos(batch), /empty/);
  batch[0].mime = "image/svg+xml";
  assert.throws(() => validatePhotos(batch), /PNG/);
});

test("Photo signatures are checked independently of MIME strings and extensions", () => {
  assert.ok(verifyImage(png, "image/png"));
  assert.ok(verifyImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"));
  assert.ok(verifyImage(Buffer.from("RIFF1234WEBPVP8 "), "image/webp"));
  assert.ok(!verifyImage(png, "image/webp"));
  assert.ok(!verifyImage(png, "image/bmp"));
  assert.ok(!verifyImage(png.subarray(0, 7), "image/png"));
  assert.ok(!verifyImage(Buffer.from("RIFF1234WAVE"), "image/webp"));
});

function browser() {
  const listeners = new Map(),
    added = [],
    errors = [];
  const panel = {
    addEventListener(type, cb) {
      listeners.set(type, cb);
    },
    removeEventListener(type, cb) {
      if (listeners.get(type) === cb) listeners.delete(type);
    },
    contains(target) {
      return target === panel;
    },
  };
  let hook, clean, picker;
  const react = {
    useRef() {
      return { current: panel };
    },
    useState(value) {
      return [value, () => {}];
    },
    useEffect(effect) {
      clean = effect();
    },
  };
  class FileReader {
    async readAsDataURL(blob) {
      this.result =
        "data:" + blob.type + ";base64," + Buffer.from(await blob.arrayBuffer()).toString("base64");
      this.onload();
    }
  }
  const document = {
    createElement(tag) {
      if (tag === "img") return { decode: async () => {} };
      assert.equal(tag, "input");
      return {
        click() {
          picker = this;
        },
      };
    },
  };
  const { usePhotoInput } = load(
    "../client/photos.tsx",
    {
      react,
      "react-native": { Platform: { OS: "web" } },
      "@getpaseo/plugin/client/ui": {},
      "../shared/photos": photos,
    },
    { document, FileReader, crypto },
  );
  function open(chatId, disabled = false) {
    clean?.();
    hook = usePhotoInput({
      pl: true,
      disabled,
      chatId,
      onAdd: (chat, items) => added.push({ chat, items }),
      onError: (chat, error) => errors.push({ chat, error }),
    });
  }
  open("A");
  return {
    open,
    listeners,
    added,
    errors,
    close: () => clean(),
    pick(...files) {
      hook.pick();
      assert.ok(picker.multiple);
      assert.equal(picker.accept, "image/png,image/jpeg,image/webp");
      picker.files = files;
      picker.onchange();
    },
    deliver(type, ...files) {
      let prevented = false,
        stopped = false;
      const data = { files, types: files.length ? ["Files"] : ["text/plain"] };
      listeners.get(type)({
        clipboardData: data,
        dataTransfer: data,
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      });
      assert.equal(prevented, stopped);
      return prevented;
    },
    async settle() {
      for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test("A pasted screenshot stays with its original draft across a tab switch, text pastes remain native", async () => {
  const h = browser();
  assert.equal(h.deliver("paste"), false);
  assert.equal(h.deliver("paste", screenshot), true);
  h.open("B");
  await h.settle();
  assert.deepEqual(h.errors, []);
  assert.equal(h.added.length, 1);
  assert.equal(h.added[0].chat, "A");
  const [image] = h.added[0].items;
  assert.equal(image.url, "data:image/png;base64," + png.toString("base64"));
  assert.equal(image.size, png.length);
  h.close();
  assert.equal(h.listeners.size, 0);
});

test("File picker and drop preserve order and use a unique id per attachment", async () => {
  const h = browser();
  h.pick(screenshot, new File([png], "second.PNG"));
  await h.settle();
  assert.equal(h.deliver("dragover"), false);
  assert.equal(h.deliver("dragover", screenshot), true);
  assert.equal(h.deliver("drop", screenshot), true);
  await h.settle();
  assert.deepEqual(h.errors, []);
  assert.deepEqual(
    h.added[0].items.map((i) => i.name),
    ["screenshot.png", "second.PNG"],
  );
  assert.equal(h.added[1].items.length, 1);
  assert.equal(new Set(h.added.flatMap((call) => call.items.map((i) => i.id))).size, 3);
});

test("An invalid image does not partially attach a batch. Disabled panels never add files", async () => {
  const h = browser();
  h.pick(screenshot, new File(["not an image"], "bad.png", { type: "image/png" }));
  await h.settle();
  assert.equal(h.added.length, 0);
  assert.match(h.errors[0].error, /bad\.png/);
  h.open("B", true);
  h.deliver("paste", screenshot);
  h.deliver("drop", screenshot);
  await h.settle();
  assert.equal(h.added.length, 0);
});

const rpc = load("../shared/rpc.ts");
const { Images } = load("../server/images.ts", {
  "../shared/rpc": rpc,
  "../shared/photos": photos,
});

test("Chunked uploads tolerate retransmission and are only readable in their original chat", () => {
  const images = new Images();
  const meta = { id: "x", name: "test.png", mime: "image/png", size: png.length };
  const first = png.subarray(0, 9).toString("base64");
  const final = png.subarray(9).toString("base64");
  assert.throws(() => images.upload("a", meta, 9, final));
  assert.equal(images.upload("a", meta, 0, first), 9);
  assert.equal(images.upload("a", meta, 0, first), 9);
  assert.throws(() => images.upload("a", meta, 0, "QUJD"));
  assert.throws(() => images.hold("a", [meta]));
  assert.throws(() => images.download("a", meta.id, 0));
  assert.equal(images.upload("a", meta, 9, final), png.length);
  images.hold("a", [meta]);
  assert.throws(() => images.hold("b", [meta]));
  assert.throws(() => images.download("b", meta.id, 0));
  assert.throws(() => images.hold("a", [{ ...meta, mime: "image/jpeg" }]));
  assert.equal(images.download("a", meta.id, 0), png.toString("base64"));
  assert.deepEqual(images.inputs("a", [meta]), ["data:image/png;base64," + png.toString("base64")]);
  images.remove("a");
  assert.throws(() => images.download("a", meta.id, 0));
});

test("Malformed or abandoned uploads are discarded while attached photos survive cleanup", () => {
  const images = new Images();
  const meta = { id: "x", name: "test.png", mime: "image/png", size: png.length };
  assert.throws(() => images.upload("a", meta, 0, "????"));
  assert.throws(() => images.upload("a", meta, 0, Buffer.alloc(png.length).toString("base64")));
  assert.throws(() => images.download("a", meta.id, 0));
  images.upload("a", meta, 0, png.toString("base64"));
  images.upload("b", meta, 0, png.toString("base64"));
  images.hold("a", [meta]);
  images.sweep(Date.now() + 600000);
  assert.throws(() => images.download("b", meta.id, 0));
  assert.equal(images.download("a", meta.id, 0), png.toString("base64"));
  images.release("a", new Set());
  images.sweep(Date.now() + 600000);
  assert.throws(() => images.download("a", meta.id, 0));
});

test("Clipboard item fallback accepts image files without swallowing ordinary text", async () => {
  const h = browser();
  let consumed = false;
  h.listeners.get("paste")({
    clipboardData: { files: [], items: [{ kind: "string" }, { kind: "file", getAsFile: () => screenshot }] },
    preventDefault() {
      consumed = true;
    },
    stopPropagation() {},
  });
  await h.settle();
  assert.ok(consumed);
  assert.deepEqual(h.errors, []);
  assert.equal(h.added.length, 1);
  assert.equal(h.added[0].items[0].mime, "image/png");
});
