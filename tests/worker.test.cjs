const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { PassThrough } = require("node:stream");
const { EventEmitter } = require("node:events");
const vm = require("node:vm");
const ts = require("typescript");

const compiled = ts.transpileModule(fs.readFileSync(require.resolve("../server/worker-source.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const worker = {};
new Function("exports", compiled)(worker);
const source = worker.WORKER_SOURCE;
const first = { prompt: "Question", model: "model-b", effort: "high", opId: "message-1" };
const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";

function harness({ fork = {}, delay = [], reject = [] } = {}) {
  const calls = [],
    replies = [],
    log = [],
    children = [],
    held = new Map(),
    exits = [];
  let op = 0,
    count = 0;
  const proc = Object.assign(new EventEmitter(), {
    env: {
      PASEO_SIDECHAT_CODEX_EXE: require("node:path").resolve("fake", "codex.exe"),
      PASEO_SIDECHAT_PARENT_PID: "9000",
    },
    execPath: "node",
    platform: "win32",
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill() {},
    exit(code) {
      exits.push(code);
    },
  });
  const app = Object.assign(new EventEmitter(), {
    pid: 1234,
    exitCode: null,
    killed: false,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill() {
      app.exitCode = 0;
      app.emit("exit", 0);
      app.emit("close", 0);
    },
  });
  const respond = (body) => app.stdout.write(JSON.stringify(body) + "\n");
  proc.stdout.on("data", (line) => log.push(JSON.parse(String(line))));
  app.stdin.on("data", (line) => {
    const x = JSON.parse(String(line));
    if (!x.method) return void replies.push(x);
    if (!x.id) return;
    calls.push(x);
    let result = {};
    if (x.method === "thread/fork")
      result = { thread: { id: "owned-child", ephemeral: true, path: null, ...fork } };
    if (x.method === "turn/start") result = { turn: { id: "turn-" + ++count } };
    const send = () =>
      respond(
        reject.includes(x.method)
          ? { id: x.id, error: { code: 400, message: "Unexpected: " + JSON.stringify(x.params) } }
          : { id: x.id, result },
      );
    if (delay.includes(x.method)) held.set(x.method, send);
    else queueMicrotask(send);
  });
  app.stdin.on("end", () => app.kill());
  vm.runInNewContext(source, {
    require(name) {
      if (name === "fs") return { existsSync: () => true };
      if (name === "child_process")
        return {
          spawn(...args) {
            children.push(args);
            return app;
          },
          execFileSync() {
            assert.fail("Unexpected forced tree kill");
          },
        };
      return require(name);
    },
    process: proc,
    setTimeout,
    clearTimeout,
    setInterval: () => ({ unref() {} }),
  });
  async function request(method, params = {}) {
    const id = ++op;
    proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    for (let i = 0; i < 100; i++) {
      const row = log.find((x) => x.id === id);
      if (row) return row;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw Error("Timed out waiting for " + method);
  }
  function event(method, params = {}) {
    respond({ method, params: { threadId: "owned-child", ...params } });
  }
  return {
    children,
    calls,
    replies,
    log,
    app,
    exits,
    request,
    event,
    respond,
    open: () => request("open", { thread: "parent", cwd: "C:/test", model: "model-a" }),
    finish(status = "completed", id = "turn-1", items = []) {
      event("turn/completed", { turn: { id, status, items } });
    },
    release: (method) => held.get(method)(),
    state: () => log.findLast((x) => x.state)?.state,
    async close() {
      await request("close");
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(exits, [0]);
    },
  };
}

test("Windows worker fits node -e, opens a hidden ephemeral fork, and disposes only its owned process", async () => {
  const h = harness();
  assert.ok(source.length < 30000);
  assert.equal((await h.open()).result.phase, "ready");
  const [executable, args, options] = h.children[0];
  assert.match(executable, /codex\.exe$/);
  assert.equal(args[0], "app-server");
  assert.equal(options.windowsHide, true);
  const fork = h.calls.find((x) => x.method === "thread/fork").params;
  assert.equal(fork.ephemeral, true);
  assert.equal(fork.excludeTurns, true);
  assert.equal(fork.sandbox, "read-only");
  assert.equal(fork.threadId, "parent");
  assert.ok(!h.calls.some((x) => x.method === "turn/start"));
  await h.request("send", first);
  const send = h.calls.find((x) => x.method === "turn/start").params;
  assert.equal(send.threadId, "owned-child");
  assert.equal(send.effort, "high");
  assert.equal(send.model, "model-b");
  assert.equal(send.approvalPolicy, "never");
  assert.equal(send.sandboxPolicy.type, "readOnly");
  await h.close();
  assert.deepEqual(
    h.calls.slice(-2).map((x) => [x.method, x.params.threadId]),
    [
      ["turn/interrupt", "owned-child"],
      ["thread/unsubscribe", "owned-child"],
    ],
  );
  assert.ok(!h.calls.some((x) => ["thread/delete", "thread/archive"].includes(x.method)));
  assert.equal(h.app.exitCode, 0);
});

test("Reject persistent or parent forks without injecting messages, unsubscribing or starting model work", async () => {
  for (const fork of [{ ephemeral: false }, { path: "/saved" }, { id: "parent" }, { id: "PARENT" }]) {
    const h = harness({ fork });
    assert.match((await h.open()).error, /ephemeral/);
    assert.ok(!h.state());
    await h.close();
    assert.deepEqual(
      h.calls.map((x) => x.method),
      ["initialize", "thread/fork"],
    );
  }
});

test("Streamed answers and usage survive steering and turn completion", async () => {
  const h = harness();
  await h.open();
  await h.request("send", first);
  h.event("item/agentMessage/delta", { itemId: "a1", delta: "Hello" });
  assert.equal((await h.request("steer", { prompt: "Please adjust", opId: "m2" })).result.phase, "running");
  const steer = h.calls.find((x) => x.method === "turn/steer").params;
  assert.equal(steer.threadId, "owned-child");
  assert.equal(steer.expectedTurnId, "turn-1");
  assert.equal(steer.input[0].text, "Please adjust");
  h.event("item/agentMessage/delta", { itemId: "a1", delta: " there" });
  h.event("item/completed", { item: { id: "a1", type: "agentMessage", text: "Hello there" } });
  h.event("item/agentMessage/delta", { itemId: "a1", delta: "late delta" });
  h.event("thread/tokenUsage/updated", {
    tokenUsage: { last: { inputTokens: 42, cachedInputTokens: 30, outputTokens: 2 } },
  });
  h.finish();
  assert.equal(h.state().phase, "ready");
  assert.equal(h.state().outcome, "completed");
  assert.deepEqual(h.state().messages, [
    { role: "user", text: first.prompt, opId: first.opId },
    { role: "assistant", id: "a1", text: "Hello there" },
    { role: "user", text: "Please adjust", opId: "m2" },
  ]);
  assert.deepEqual(h.state().usage, { input: 42, cached: 30, output: 2 });
  assert.match((await h.request("steer", { prompt: "too late" })).error, /already finished/);
  assert.equal(h.calls.filter((x) => x.method === "turn/start").length, 1);
  assert.equal(h.calls.filter((x) => x.method === "turn/steer").length, 1);
  await h.close();
});

test("Image-only and mixed input go to Codex, never into snapshots or diagnostic messages", async () => {
  const h = harness();
  await h.open();
  await h.request("send", { ...first, prompt: "", images: [photo] });
  await h.request("steer", { prompt: "another", images: [photo, photo] });
  assert.deepEqual(h.calls.find((x) => x.method === "turn/start").params.input, [
    { type: "image", url: photo },
  ]);
  assert.deepEqual(h.calls.find((x) => x.method === "turn/steer").params.input, [
    { type: "text", text: "another" },
    { type: "image", url: photo },
    { type: "image", url: photo },
  ]);
  h.finish();
  assert.equal(h.state().messages[0].opId, first.opId);
  assert.ok(!JSON.stringify(h.log).includes(photo));
  for (const params of [{ prompt: "" }, { images: ["https://host/photo.png"] }]) {
    assert.ok((await h.request("send", params)).error);
  }
  assert.equal(h.calls.filter((x) => x.method === "turn/start").length, 1);
  await h.close();
});

test("Early completion and late notifications cannot resurrect a turn or corrupt the next response", async () => {
  const h = harness({ delay: ["turn/start"] });
  await h.open();
  const sent = h.request("send", first);
  h.event("turn/started", { turn: { id: "turn-1" } });
  h.finish("completed", "turn-1", [{ type: "agentMessage", id: "only", text: "Recovered" }]);
  assert.equal((await sent).result.phase, "ready");
  h.release("turn/start");
  assert.deepEqual(
    h.state().messages.map((m) => m.text),
    [first.prompt, "Recovered"],
  );
  const next = h.request("send", { ...first, opId: "new" });
  h.event("turn/started", { turn: { id: "turn-1" } });
  h.event("item/agentMessage/delta", { turnId: "turn-1", delta: "stale text" });
  h.event("error", { threadId: "parent", error: { message: "parent failed" } });
  h.finish("failed", "turn-1");
  h.release("turn/start");
  assert.equal((await next).result.phase, "running");
  h.event("item/agentMessage/delta", { turnId: "turn-2", delta: "different" });
  h.finish("completed", "turn-2");
  assert.deepEqual(
    h.state().messages.map((m) => m.text),
    [first.prompt, "Recovered", first.prompt, "different"],
  );
  await h.close();
});

test("Stop before acknowledgement interrupts once, preserves partial text and records interrupted outcome", async () => {
  const h = harness({ delay: ["turn/start"] });
  await h.open();
  const sent = h.request("send", first);
  await h.request("stop");
  h.event("turn/started", { turn: { id: "turn-1" } });
  h.event("item/agentMessage/delta", { delta: "partial" });
  h.release("turn/start");
  await sent;
  await h.request("stop");
  h.finish("interrupted");
  assert.equal(h.state().messages.at(-1).text, "partial");
  assert.equal(h.state().outcome, "interrupted");
  assert.equal(h.calls.filter((x) => x.method === "turn/interrupt").length, 1);
  await h.close();
});

test("Foreign requests cannot impersonate turn/start responses or request tools and permissions", async () => {
  const h = harness({ delay: ["turn/start"] });
  await h.open();
  const sent = h.request("send", first);
  const id = h.calls.at(-1).id;
  h.respond({ id, method: "item/tool/call" });
  h.respond({ id: 0, method: "item/commandExecution/requestApproval" });
  h.respond({ id: 1, method: "item/permissions/requestApproval" });
  assert.equal(h.replies[0].result.success, false);
  assert.equal(h.replies[1].result.decision, "decline");
  assert.deepEqual(h.replies[2].result.permissions, {});
  h.release("turn/start");
  assert.equal((await sent).result.phase, "running");
  await h.close();
});

test("Rejected turns retain no phantom messages, image bytes, or echoed provider request details", async () => {
  const h = harness({ reject: ["turn/start"] });
  await h.open();
  assert.ok((await h.request("send", { ...first, images: [photo] })).error);
  assert.equal(h.state().outcome, "failed");
  assert.deepEqual(h.state().messages, []);
  assert.ok(!JSON.stringify(h.log).includes(photo));
  await h.close();
});

test("Native process loss unblocks requests, retains partial history and prevents more work", async () => {
  const h = harness({ delay: ["turn/start"] });
  await h.open();
  const sent = h.request("send", first);
  h.event("item/agentMessage/delta", { delta: "draft" });
  h.app.kill();
  assert.match((await sent).error, /exited/);
  assert.equal(h.state().fatal, true);
  assert.equal(h.state().phase, "error");
  assert.equal(h.state().messages.at(-1).text, "draft");
  assert.ok((await h.request("send", first)).error);
  assert.equal(h.calls.filter((x) => x.method === "turn/start").length, 1);
  await h.close();
});

test("Compaction, transport retries, and reported errors do not launch another turn", async () => {
  const h = harness();
  await h.open();
  await h.request("send", first);
  h.event("item/started", { item: { type: "contextCompaction" } });
  h.event("thread/compacted");
  h.event("item/completed", { item: { type: "contextCompaction" } });
  h.event("error", { willRetry: true });
  h.event("item/agentMessage/delta", { delta: "some text" });
  h.event("error", { willRetry: false });
  h.finish("failed");
  assert.equal(h.state().diagnostics.compactions, 1);
  assert.equal(h.state().diagnostics.retries, 1);
  assert.equal(h.state().outcome, "failed");
  assert.equal(h.state().messages.at(-1).text, "some text");
  assert.equal(h.calls.filter((x) => x.method === "turn/start").length, 1);
  await h.close();
});

test("Native close drains buffered output after exit, preserving the completed reply", async () => {
  const h = harness();
  await h.open();
  await h.request("send", first);
  h.app.exitCode = 1;
  h.app.emit("exit", 1);
  h.event("item/completed", { item: { type: "agentMessage", id: "m", text: "Final answer" } });
  h.finish();
  h.app.emit("close", 1);
  assert.equal(h.state().messages.at(-1).text, "Final answer");
  assert.equal(h.state().outcome, "completed");
  assert.equal(h.state().fatal, true);
  await h.close();
});

test("Closing during creation cancels pending open without injecting into an unverified thread", async () => {
  const h = harness({ delay: ["thread/fork"] });
  const result = h.open().catch((error) => error);
  await new Promise((resolve) => setImmediate(resolve));
  await h.close();
  h.release("thread/fork");
  assert.ok((await result) instanceof Error);
  assert.deepEqual(
    h.calls.map((x) => x.method),
    ["initialize", "thread/fork"],
  );
});

test("Actual node -e worker process exits cleanly on daemon stdin loss without opening Codex", () => {
  const { spawnSync } = require("node:child_process");
  const result = spawnSync(process.execPath, ["-e", source], {
    input: "",
    encoding: "utf8",
    windowsHide: true,
    timeout: 5000,
    env: { ...process.env, PASEO_SIDECHAT_PARENT_PID: String(process.pid) },
  });
  assert.equal(result.status, 0, String(result.error || result.stderr));
  assert.equal(result.stdout, "");
});
