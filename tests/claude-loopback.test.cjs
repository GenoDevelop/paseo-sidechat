// Opt-in only. Exercise a local Claude Code binary with synthetic credentials,
// an isolated configuration, a synthetic parent and a loopback Messages server.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  os = require("node:os"),
  { randomUUID } = require("node:crypto");
const { agentId, message } = require("./harness.cjs");
const { Sessions } = require("../server/sessions.ts");
const { claudeWorker, launchClaude } = require("../server/claude.ts");
const exe = process.env.SIDECHAT_TEST_CLAUDE_EXE;
test(
  "Local Claude Code: native side_question, history, cancellation, no extra transcript or parent mutation",
  { skip: !exe, timeout: 45000 },
  async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "sidechat-claude-test-"));
    const cwd = path.join(home, "project");
    fs.mkdirSync(cwd);
    const config = path.join(home, "config"),
      dir = path.join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    const thread = randomUUID(),
      source = path.join(dir, thread + ".jsonl");
    const model = "claude-sonnet-4-6";
    const baseline = {
      isSidechain: false,
      userType: "external",
      cwd,
      sessionId: thread,
      version: "2.1.312",
      timestamp: new Date().toISOString(),
    };
    const rows = [];
    function append(role, content) {
      const msg =
        role === "user"
          ? { role, content }
          : {
              id: "msg_" + randomUUID(),
              type: "message",
              role,
              model,
              content,
              stop_reason: "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            };
      rows.push({
        ...baseline,
        parentUuid: rows.at(-1)?.uuid ?? null,
        uuid: randomUUID(),
        type: role,
        message: msg,
      });
    }
    append("user", "PARENT_42");
    append("assistant", [
      { type: "tool_use", id: "toolu_example", name: "Read", input: { file_path: "synthetic.txt" } },
    ]);
    append("user", [{ type: "tool_result", tool_use_id: "toolu_example", content: "TOOL_RESULT_17" }]);
    append("assistant", [{ type: "text", text: "ANSWER_72" }]);
    const original = rows.map((x) => JSON.stringify(x)).join("\n") + "\n";
    fs.writeFileSync(source, original);
    const calls = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        if (!req.url.startsWith("/v1/messages") || req.url.startsWith("/v1/messages/count_tokens")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"input_tokens":10}');
          return;
        }
        const p = JSON.parse(body);
        calls.push({ body, tools: p.tools ?? [] });
        if (body.includes("WAIT_AND_CANCEL")) return;
        const data = {
          id: "msg_test",
          type: "message",
          model: p.model,
          role: "assistant",
          content: [{ type: "text", text: "LOCAL_RESPONSE" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 124, output_tokens: 6 },
        };
        if (!p.stream) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(data));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        for (const event of [
          { type: "message_start", message: { ...data, content: [], stop_reason: null } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "LOCAL_RESPONSE" } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: data.usage,
          },
          { type: "message_stop" },
        ])
          res.write("event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n");
        res.end();
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) =>
          /^(systemroot|comspec|path|pathext|windir|temp|tmp|programfiles.*)$/i.test(k),
        ),
      ),
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      CLAUDE_CONFIG_DIR: config,
      PASEO_SIDECHAT_CLAUDE_EXE: exe,
      ANTHROPIC_API_KEY: "synthetic-local-token",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:" + server.address().port,
      ...(process.platform === "win32"
        ? { CLAUDE_CODE_GIT_BASH_PATH: "C:/Program Files/Git/bin/bash.exe" }
        : {}),
    };
    const sessions = new Sessions(
      () => {
        throw Error("Codex selected");
      },
      (emit, fail) => claudeWorker(emit, fail, (parent) => launchClaude(parent, env)),
    );
    const book = sessions.book({ agentId, token: sessions.join(agentId, undefined, "claude") });
    const parent = async () => ({ provider: "claude", model, cwd, thread });
    const act = (id, action) => sessions.act(book, "tab", id, action, parent);
    const view = () => book.chats.get("tab").view;
    async function until(fn) {
      const end = Date.now() + 7500;
      while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
      assert.ok(fn(), "Expected a native Claude side_question event");
    }
    try {
      assert.deepEqual(await act("first", message("SIDE_911")), { code: "ok" });
      await until(() => view().phase === "ready");
      assert.equal(view().messages.at(-1).text, "LOCAL_RESPONSE");
      assert.equal(calls.length, 1);
      for (const expected of ["PARENT_42", "TOOL_RESULT_17", "ANSWER_72", "SIDE_911"])
        assert(calls[0].body.includes(expected), expected);
      await act("first", message("SIDE_911"));
      await act("cancelled", message("WAIT_AND_CANCEL", false));
      await until(() => calls.length === 2);
      await act("stop", { type: "stop" });
      await until(() => view().phase === "ready");
      assert.equal(view().outcome, "interrupted");
      await act("follow", message("FOLLOW_643", false));
      await until(() => view().phase === "ready");
      assert.equal(view().outcome, "completed");
      assert.equal(calls.length, 3);
      for (const expected of ["SIDE_911", "LOCAL_RESPONSE", "FOLLOW_643"])
        assert(calls[2].body.includes(expected), expected);
      assert(calls.every((c) => c.tools.length === 0));
      assert(!calls[2].body.includes("WAIT_AND_CANCEL"));
      // A stale Paseo reference must never turn into a context-free model request.
      const missing = await sessions.act(book, "missing", "no-parent", message("MISSING_36"), async () => ({
        ...(await parent()),
        thread: randomUUID(),
      }));
      if (missing.code === "ok") {
        await until(() => !!book.chats.get("missing").view.expired);
      } else {
        assert.equal(missing.code, "failed");
      }
      assert.equal(calls.length, 3);
      await sessions.shutdown();
      assert.equal(fs.readFileSync(source, "utf8"), original);
      const files = fs
        .readdirSync(config, { recursive: true })
        .map((f) => path.join(config, f))
        .filter((f) => fs.statSync(f).isFile());
      assert.deepEqual(
        files.filter((f) => f.endsWith(".jsonl")),
        [source],
      );
      for (const f of files)
        assert(
          !/SIDE_911|LOCAL_RESPONSE|WAIT_AND_CANCEL|FOLLOW_643|MISSING_36/.test(fs.readFileSync(f, "utf8")),
        );
    } finally {
      await sessions.shutdown();
      server.closeAllConnections();
      server.close();
      if (
        path.dirname(home) === path.resolve(os.tmpdir()) &&
        path.basename(home).startsWith("sidechat-claude-test-")
      )
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 4 });
    }
  },
);
