const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { harness, step, message, agentId } = require("./harness.cjs");
const { composerAction } = require("../shared/composer.ts");
test("Keyboard policy keeps IME and newlines intact", () => {
  const enter = (mods) => composerAction({ key: "Enter", ...mods });
  assert.equal(enter({}), "send");
  for (const m of [{ ctrlKey: true }, { metaKey: true }]) assert.equal(enter(m), "steer");
  assert.equal(enter({ shiftKey: true }), "newline");
  for (const m of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }])
    assert.equal(enter(m), "ignore");
});
async function start() {
  const h = harness(),
    s = h.controller();
  await s.connect();
  const t = s.selected;
  const send = async (text, force = false) => {
    t.text = text;
    await s.send(t, force);
  };
  await send("first");
  assert.equal(h.sends().length, 1);
  return { ...h, s, t, send, w: h.workers[0] };
}
test("Queue runs only after success, with captured model, and steering never opens a new turn", async () => {
  const { s, t, send, w, sends, calls } = await start();
  s.setModel(t, "model-b");
  await send("queued");
  await send("direct", true);
  assert.equal(t.text, "");
  assert.equal(sends().length, 1);
  assert.equal(calls.at(-1).method, "steer");
  assert.equal(calls.at(-1).prompt, "direct");
  w.complete();
  await step();
  assert.equal(sends().length, 2);
  assert.equal(sends()[1].model, "model-b");
  assert.equal(sends()[1].effort, "high");
  w.complete();
  await step();
  assert.equal(sends().length, 2);
});
test("Edit, remove, reorder, immediate steer and pause do not duplicate queued messages", async () => {
  const { s, t, send, w, sends, calls } = await start();
  for (const x of ["edit", "force", "last", "delete"]) await send(x);
  const [edit, force, last, del] = t.chat.queue;
  await s.action(t, { type: "move", item: last.opId, by: -1 });
  assert.equal(t.chat.queue[1].prompt, "last");
  await s.action(t, { type: "remove", item: del.opId });
  await s.edit(t, edit);
  assert.equal(t.text, "edit");
  await s.action(t, { type: "now", item: force.opId });
  assert.equal(calls.at(-1).prompt, "force");
  await s.action(t, { type: "pause", paused: true });
  w.complete();
  await step();
  assert.equal(sends().length, 1);
  await s.action(t, { type: "pause", paused: false });
  await step();
  assert.deepEqual(
    sends().map((c) => c.prompt),
    ["first", "last"],
  );
});
test("Stop and failure both block queue until explicit resume", async () => {
  const { s, t, send, w, sends } = await start();
  await send("later");
  await s.action(t, { type: "stop" });
  await step();
  assert.equal(t.chat.paused, true);
  assert.equal(sends().length, 1);
  await s.action(t, { type: "pause", paused: false });
  await step();
  await send("again");
  w.complete("partial", "failed");
  await step();
  assert.equal(t.chat.queue.length, 1);
  assert.equal(sends().length, 2);
});
test("Closing view in flight retains output, drafts, model and scroll independently, deletion is final", async () => {
  const { s, t, w, sends } = await start();
  t.scroll = 177;
  t.follow = false;
  t.text = "unsent";
  s.setModel(t, "model-b");
  s.close(t);
  const other = s.newTab();
  other.text = "other";
  w.complete("result");
  assert(t.unread);
  s.select(t);
  assert.equal(t.chat.messages.at(-1).text, "result");
  assert.equal(t.text, "unsent");
  assert.equal(t.model, "model-b");
  assert.equal(t.scroll, 177);
  assert.equal(other.text, "other");
  assert.equal(sends().length, 1);
  const old = t.chat;
  await s.action(t, { type: "delete" });
  s.receive({ type: "chat", chat: old });
  assert(!s.tabs.has(t.id));
  assert(w.disposed);
});
test("Lost receipt and missed subscription are reconciled via check/read, never resend", async () => {
  const { s, t, w, client, send, sends } = await start();
  w.complete();
  const rpc = client.rpc;
  let checks = 0;
  client.rpc = async (contract, q) => {
    const r = await rpc(contract, q);
    if (contract.name === "side.act") throw Error("broken pipe");
    if (contract.name === "side.check") checks++;
    return r;
  };
  s.subscription();
  await send("same");
  assert.equal(checks, 1);
  assert.equal(sends().length, 2);
  assert.equal(t.text, "");
  w.complete();
  s.disconnect();
  await s.connect();
  assert.equal(t.chat.messages.length, 4);
  assert.equal(sends().length, 2);
  await send("same");
  assert.equal(sends().length, 3);
});
test("Late acceptance after reconnect clears only the submitted draft, never new edits", async () => {
  const { s, t, client, w, send, sends } = await start();
  w.complete();
  const rpc = client.rpc;
  let release;
  client.rpc = async (contract, q) => {
    if (contract.name === "side.act") await new Promise((r) => (release = r));
    return rpc(contract, q);
  };
  const pending = send("late");
  await step();
  s.disconnect();
  await s.connect();
  release();
  await pending;
  assert.equal(t.text, "");
  assert.equal(t.uncertain, undefined);
  w.complete();
  const p = send("later");
  await step();
  t.text = "new draft";
  release();
  await p;
  assert.equal(t.text, "new draft");
  assert.equal(sends().length, 3);
});
test("Ambiguous result preserves draft, requires explicit intervention and reconciles late snapshot", async () => {
  const { s, t, client, w, send, sends } = await start();
  w.complete();
  const rpc = client.rpc;
  let resume;
  client.rpc = async (contract, q) => {
    if (contract.name === "side.act") {
      resume = () => rpc(contract, q);
      throw Error("timeout");
    }
    return rpc(contract, q);
  };
  await send("uncertain");
  assert(t.uncertain);
  assert.equal(t.text, "uncertain");
  await s.send(t);
  assert.equal(sends().length, 1);
  await resume();
  assert.equal(sends().length, 2);
  assert.equal(t.text, "");
  assert.equal(t.uncertain, undefined);
});
test("A session remount with an opaque capability restores history and ignores obsolete revisions", async () => {
  const { s, t, w, sends, controller, events } = await start();
  const token = s.access.token;
  s.dispose();
  w.complete("history");
  const restored = controller();
  restored.remember = () => token;
  await restored.connect();
  assert.equal(restored.selected.chat.messages.at(-1).text, "history");
  restored.receive(events.find((e) => e.type === "chat"));
  assert.equal(restored.selected.chat.messages.at(-1).text, "history");
  assert.equal(sends().length, 1);
  assert(!JSON.stringify(events).includes(token));
});
test("Photo-only messages survive queue edits, are sent as input, and bytes never travel in state updates", async () => {
  const { s, t, w, sends, events } = await start();
  const data = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ", "base64");
  const p = {
    id: "abc",
    mime: "image/png",
    name: "img.png",
    size: data.length,
    url: "data:image/png;base64," + data.toString("base64"),
  };
  s.add(t.id, [p]);
  await s.send(t);
  assert.equal(t.chat.queue[0].photos.length, 1);
  await s.edit(t, t.chat.queue[0]);
  assert.equal(t.photos[0].id, p.id);
  w.complete();
  await s.send(t);
  assert.equal(sends()[1].images[0], p.url);
  assert(!JSON.stringify(events).includes(p.url));
  assert.equal(await s.resolve(t, t.chat.messages.at(-1).photos[0]), p.url);
});
test("LRU never interrupts active work. A fourth question stays editable when all workers are busy", async () => {
  const { s, t, workers, sends, sessions } = await start();
  s.launch("two");
  s.launch("three");
  s.launch("four");
  await step();
  assert.equal(workers.length, 3);
  const fourth = s.selected;
  assert.equal(fourth.capacity.length, 3);
  assert.equal(fourth.text, "four");
  sessions.maintenance(Date.now() + 3600000);
  assert(workers.every((w) => !w.disposed));
  workers[0].complete("old");
  await new Promise((r) => setTimeout(r, 5));
  workers[1].complete();
  await s.send(fourth);
  assert.equal(t.chat.expired, "capacity");
  assert.equal(t.chat.messages.at(-1).text, "old");
  assert.equal(sends().length, 4);
  assert(workers[0].disposed);
  assert(!workers[1].disposed);
});
test("Worker death preserves partial output and never silently forks a replacement", async () => {
  const { s, t, w, sends } = await start();
  w.snapshot({ messages: [...t.chat.messages, { role: "assistant", text: "half" }] });
  w.fail();
  assert.equal(t.chat.expired, "failure");
  assert.equal(t.chat.messages.at(-1).text, "half");
  t.text = "unsent";
  await s.send(t);
  assert.equal(sends().length, 1);
});
test("Receipt claim precedes async fork, deletion prevents replay and books are isolated", async () => {
  const { sessions, sends, parent } = harness();
  const access = { agentId, token: sessions.join(agentId) },
    book = sessions.book(access),
    other = sessions.book({ agentId, token: sessions.join(agentId) });
  assert.throws(() => sessions.book({ ...access, agentId: "other" }));
  let resolve;
  const first = sessions.act(book, "chat", "op", message(), () => new Promise((r) => (resolve = r)));
  assert.equal((await sessions.act(book, "chat", "op", message(), parent)).code, "pending");
  resolve(await parent());
  await first;
  assert.equal((await sessions.act(book, "chat", "op", message(), parent)).code, "ok");
  assert.equal(sends().length, 1);
  assert(!other.chats.has("chat"));
  assert.equal(sessions.check(other, "chat", "op").code, "unknown");
  await sessions.act(book, "chat", "delete", { type: "delete" }, parent);
  assert.equal((await sessions.act(book, "chat", "op", message(), parent)).code, "expired");
  assert.equal(sends().length, 1);
});
test("Delete while opening cleans up without starting a turn", async () => {
  const { sessions, sends, parent, workers } = harness();
  const book = sessions.book({ agentId, token: sessions.join(agentId) });
  let resolve;
  const first = sessions.act(book, "chat", "op", message(), () => new Promise((r) => (resolve = r)));
  await sessions.act(book, "chat", "del", { type: "delete" }, parent);
  resolve(await parent());
  await first;
  assert.equal(sends().length, 0);
  assert.equal(workers.length, 0);
});
test("A gap in event revisions triggers a read, not a resend", async () => {
  const { s, t, events, w, sends } = await start();
  const initial = t.chat;
  w.complete("retained");
  t.chat = { ...initial, revision: 1 };
  s.receive(events.at(-1));
  await step();
  assert.equal(t.chat.messages.at(-1).text, "retained");
  assert.equal(sends().length, 1);
});
test("Lost worker after accepting a queued message cannot offer it again for recovery", async () => {
  const { s, t, w, send, sends } = await start();
  await send("second");
  const original = w.request.bind(w);
  w.request = async (method, params) => {
    await original(method, params);
    w.fail();
    throw Error("Lost before receipt");
  };
  w.complete();
  await step();
  assert.equal(t.chat.queue.length, 0);
  assert.equal(t.chat.messages.at(-1).text, "second");
  assert.equal(t.chat.expired, "failure");
  assert.equal(sends().length, 2);
});
test("A fresh slash command uses the available effort for the current parent model", async () => {
  const h = harness();
  const s = h.controller();
  s.launch("specific", "model-b");
  await step();
  assert.equal(h.sends()[0].model, "model-b");
  assert.equal(h.sends()[0].effort, "high");
});
test("Image transport failure preserves the draft. Explicit retry uploads multiple chunks once.", async () => {
  const { s, t, w, client, sends } = await start();
  w.complete();
  const bytes = Buffer.alloc(500000);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  const p = {
    id: "p",
    mime: "image/png",
    size: bytes.length,
    name: "large.png",
    url: "data:image/png;base64," + bytes.toString("base64"),
  };
  s.add(t.id, [p]);
  t.text = "question";
  const rpc = client.rpc;
  let attempts = 0;
  client.rpc = async (contract, q) => {
    if (contract.name === "side.upload" && ++attempts === 2) throw Error("offline");
    return rpc(contract, q);
  };
  await s.send(t);
  assert.equal(t.photos.length, 1);
  assert.equal(t.text, "question");
  assert.equal(sends().length, 1);
  await s.send(t);
  assert.equal(sends().length, 2);
  assert.equal(sends()[1].images[0], p.url);
  assert.equal(t.photos.length, 0);
  assert.equal(t.text, "");
});
