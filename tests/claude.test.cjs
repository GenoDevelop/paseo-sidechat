const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { agentId, message, step, api, harness } = require("./harness.cjs");
const { Sessions } = require("../server/sessions.ts");
const { claudeWorker } = require("../server/claude.ts");

const parent = async () => ({ provider: "claude", model: "sonnet", thread: agentId, cwd: process.cwd() });
function setup() {
  const packets = [],
    states = [];
  let cli;
  const sessions = new Sessions(
    () => {
      throw Error("unexpected Codex worker");
    },
    (publish, fail) =>
      claudeWorker(publish, fail, () => {
        const child = (cli = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
        }));
        child.stdin.on("data", (line) => {
          const p = JSON.parse(line.toString());
          packets.push(p);
          if (p.request?.subtype === "initialize") queueMicrotask(() => reply(p.request_id, {}));
        });
        child.stdin.on("end", () => {
          child.emit("close", 0);
        });
        return child;
      }),
  );
  const token = sessions.join(agentId, undefined, "claude");
  const book = sessions.book({ token, agentId });
  sessions.subscribe(book, (e) => states.push(api.watch.event.parse(e)));
  const act = (id, action) => sessions.act(book, "one", id, action, parent);
  const view = () => book.chats.get("one").view;
  function event(data) {
    cli.stdout.write(JSON.stringify(data) + "\n");
  }
  function reply(request_id, response) {
    event({ type: "control_response", response: { request_id, subtype: "success", response } });
  }
  const ask = (id, prompt) => act(id, { ...message(prompt, !book.chats.size), model: "sonnet" });
  return { act, view, ask, reply, event, states, packets, sessions, book, die: () => cli.emit("close", 1) };
}
test("Claude uses only side_question control packets, bounds private history and ignores duplicate replies", async () => {
  const h = setup();
  for (let i = 0; i < 22; i++) {
    const id = "send-" + i;
    assert.equal((await h.ask(id, "q" + i)).code, "ok");
    const p = h.packets.at(-1);
    assert.equal(p.type, "control_request");
    assert.equal(p.request.subtype, "side_question");
    assert.equal(p.request.question, "q" + i);
    assert.equal(p.request.history?.length ?? 0, Math.min(i, 20));
    if (i === 21) assert.deepEqual(p.request.history[0], { question: "q1", response: "answer1" });
    h.reply("unrelated", { response: "ignore" });
    h.event({
      type: "system",
      subtype: "control_request_progress",
      request_id: p.request_id,
      status: "started",
    });
    assert.equal(h.view().phase, "running");
    h.reply(p.request_id, { response: "answer" + i, synthetic: false });
    h.reply(p.request_id, { response: "ignore" });
    await h.ask(id, "q" + i);
    assert.equal(h.view().messages.length, 2 * i + 2);
    assert.equal(h.view().outcome, "completed");
  }
  assert.equal(h.packets.length, 23);
  assert.equal(h.view().messages.at(-1).text, "answer21");
  await h.sessions.shutdown();
});
test("Stop cancels only the outstanding request and pauses the queue. Cancelled questions stay out of subsequent context", async () => {
  const h = setup();
  await h.ask("one", "first");
  const id = h.packets.at(-1).request_id;
  await h.act("two", { ...message("second"), type: "enqueue" });
  await h.act("stop", { type: "stop" });
  assert.deepEqual(h.packets.at(-1), { type: "control_cancel_request", request_id: id });
  h.event({
    type: "control_response",
    response: { request_id: id, subtype: "error", error: "do not echo private provider data" },
  });
  assert.equal(h.view().outcome, "interrupted");
  assert.equal(h.view().paused, true);
  assert.equal(h.packets.length, 3);
  await h.act("resume", { type: "pause", paused: false });
  await step();
  const follow = h.packets.at(-1);
  assert.equal(follow.request.question, "second");
  assert(!follow.request.history);
  h.reply(id, { response: "too late" });
  assert.equal(h.view().phase, "running");
  h.reply(follow.request_id, { response: "new" });
  assert.equal(h.view().messages.at(-1).text, "new");
  assert(!JSON.stringify(h.states).includes("private provider data"));
  await h.sessions.shutdown();
});
test("Claude rejects images, steering, unexpected interactive work and provider changes without falling back to Codex", async () => {
  const h = setup();
  assert.equal(
    (await h.act("pic", { ...message(""), photos: [{ id: "p", mime: "image/png", size: 4, name: "img" }] }))
      .code,
    "failed",
  );
  assert.equal(h.packets.length, 0);
  await h.ask("a", "first");
  assert.equal((await h.act("steer", { ...message("steer"), type: "steer" })).code, "failed");
  const id = h.packets.at(-1).request_id;
  h.event({ type: "control_request", request_id: "tool", request: { subtype: "can_use_tool" } });
  assert.equal(h.packets.at(-1).response.subtype, "error");
  h.reply(id, { response: "private error", synthetic: true });
  assert.equal(h.view().outcome, "failed");
  assert.equal(h.view().messages.length, 1);
  assert(!JSON.stringify(h.states).includes("private error"));
  h.die();
  assert.equal(h.view().expired, "failure");
  assert.equal(
    (
      await h.sessions.act(h.book, "two", "mismatch", message(), async () => ({
        ...(await parent()),
        provider: "codex",
      }))
    ).code,
    "failed",
  );
  assert.equal(h.packets.length, 3);
  await h.sessions.shutdown();
});
test("Claude UI skips Codex catalog and Ctrl+Enter queues during a side question", async () => {
  const h = harness(),
    rpc = h.client.rpc,
    actions = [];
  h.client.rpc = async (contract, input) => {
    if (contract === api.join) return { ...(await rpc(contract, input)), provider: "claude" };
    if (contract === api.act) actions.push(input.action.type);
    if (contract === api.models) throw Error("wrong catalog");
    return rpc(contract, input);
  };
  const s = h.controller();
  await s.connect();
  assert(s.claude);
  assert(!s.catalogError);
  s.selected.text = "first";
  await s.send(s.selected);
  s.selected.text = "queued";
  await s.send(s.selected, true);
  assert.deepEqual(actions, ["send", "enqueue"]);
  assert.equal(s.selected.chat.queue[0].prompt, "queued");
  await h.sessions.shutdown();
});
test("Stop wins over a late success and keeps that exchange out of subsequent context", async () => {
  const h = setup();
  await h.ask("first", "ignore me");
  const id = h.packets.at(-1).request_id;
  await h.act("s", { type: "stop" });
  h.reply(id, { response: "late reply" });
  assert.equal(h.view().outcome, "interrupted");
  assert.equal(h.view().messages.length, 1);
  await h.ask("next", "fresh");
  assert.equal(h.packets.at(-1).request.question, "fresh");
  assert(!h.packets.at(-1).request.history);
  await h.sessions.shutdown();
});
