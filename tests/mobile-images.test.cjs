const { test } = require("node:test");
const assert = require("node:assert/strict");
const { harness } = require("./harness.cjs");
const { imageReceiver, pickerPage, PART } = require("../client/mobile-images.ts");
const { PHOTO_LIMIT, PHOTO_BYTES } = require("../shared/photos.ts");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const file = { size: png.length, name: "test.png", mime: "image/png" };
const part = { index: 0, offset: 0, data: png.toString("base64") };

test("Phone picker batches stay local to the original Codex draft until Send", async () => {
  const h = harness(),
    store = h.controller();
  await store.connect();
  const original = store.selected;
  const next = imageReceiver(false, []);
  assert.equal(next({ files: [file, file] }), undefined);
  assert.equal(next(part), undefined);
  const result = next({ ...part, index: 1 });
  assert.notEqual(result[0].id, result[1].id);
  assert.equal(result[0].url, "data:image/png;base64," + part.data);
  assert.throws(() => next(part));
  store.newTab();
  store.add(original.id, result);
  assert.equal(original.photos.length, 2);
  assert.equal(store.selected.photos.length, 0);
  assert.equal(h.sends().length, 0);
  assert.equal(await store.resolve(original, original.photos[1]), result[1].url);
  store.dispose();
});

test("Frame has a fixed input with no remote endpoints and respects the bridge size limit", () => {
  const html = pickerPage(true);
  assert.match(html, /multiple accept="image\/png,image\/jpeg,image\/webp"/);
  assert.doesNotMatch(html, /https?:|fetch\(|localStorage|sessionStorage/);
  assert.ok(PART < 4 * 1024 * 1024);
  const bytes = Buffer.concat([png, Buffer.alloc(PART)]);
  const data = bytes.toString("base64");
  const next = imageReceiver(false, []);
  next({ files: [{ ...file, size: bytes.length }] });
  assert.equal(next({ ...part, data: data.slice(0, PART) }), undefined);
  const result = next({ ...part, offset: PART, data: data.slice(PART) });
  assert.equal(result[0].url, "data:image/png;base64," + data);
});

test("Existing draft size and count, signature, MIME, sequence, padding and size are enforced", () => {
  for (const files of [
    [],
    Array(PHOTO_LIMIT + 1).fill(file),
    [{ ...file, size: PHOTO_BYTES + 1 }],
    [{ ...file, mime: "image/svg+xml" }],
    [{ ...file, size: 0 }],
  ])
    assert.throws(() => imageReceiver(false, [])({ files }));
  assert.throws(
    () => imageReceiver(false, [{ ...file, id: "taken", size: PHOTO_BYTES }])({ files: [file] }),
    /20 MB/,
  );
  assert.throws(
    () => imageReceiver(false, [{ ...file, id: "taken" }])({ files: Array(8).fill(file) }),
    /8 images/,
  );
  for (const change of [
    { index: 1 },
    { offset: 4 },
    { data: part.data.slice(0, -4) },
    { data: part.data.slice(0, -1) + "A" },
    { data: "X" + part.data.slice(1) },
    { data: part.data.slice(0, 22) + "?" + part.data.slice(23) },
  ]) {
    const next = imageReceiver(false, []);
    next({ files: [file] });
    assert.throws(() => next({ ...part, ...change }));
  }
});

test("A late acknowledgement removes accepted photos but preserves newer images", async () => {
  const h = harness(),
    store = h.controller();
  await store.connect();
  const tab = store.selected;
  tab.text = "first";
  await store.send(tab);
  h.workers[0].complete();
  let resume;
  const rpc = h.client.rpc;
  h.client.rpc = async (contract, q) => {
    if (contract.name === "side.act") {
      resume = () => rpc(contract, q);
      throw new Error("timeout");
    }
    return rpc(contract, q);
  };
  const add = (id) => store.add(tab.id, [{ ...file, id, url: "data:image/png;base64," + part.data }]);
  add("first-photo");
  await store.send(tab);
  assert.ok(tab.uncertain);
  add("extra-photo");
  await resume();
  assert.deepEqual(
    tab.photos.map((p) => p.id),
    ["extra-photo"],
  );
  assert.equal(tab.uncertain, undefined);
  assert.equal(h.sends().length, 2);
  store.dispose();
});
