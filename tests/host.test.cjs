const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { agentId } = require("./harness.cjs");
const { codexPath, claudePath } = require("../server/cli.ts");
const { parentAgent } = require("../server/parent.ts");

async function scratch(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sidechat-host-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("Provider overrides must name existing absolute files and a broken override never falls through", async (t) => {
  const home = await scratch(t);
  for (const [resolve, name] of [
    [codexPath, "PASEO_SIDECHAT_CODEX_EXE"],
    [claudePath, "PASEO_SIDECHAT_CLAUDE_EXE"],
  ]) {
    assert.equal(resolve({ [name]: process.execPath }, home), process.execPath);
    for (const invalid of ["./cli", home, path.join(home, "missing")]) {
      assert.throws(() => resolve({ [name]: invalid }, home), new RegExp(name));
    }
  }
});
test("Local CLI discovery works without PATH and ignores workspace dependency bins", async (t) => {
  const home = await scratch(t);
  const local = path.join(home, ".local", "bin");
  const dependency = path.join(home, "node_modules", ".bin");
  const bin = path.join(home, "CLI with spaces");
  for (const dir of [local, dependency, bin]) await fs.mkdir(dir, { recursive: true });
  for (const [resolve, name] of [
    [codexPath, "codex"],
    [claudePath, "claude"],
  ]) {
    const file = process.platform === "win32" ? name + ".exe" : name;
    for (const dir of [dependency, bin]) await fs.writeFile(path.join(dir, file), "fixture", { mode: 0o700 });
    const env = { PATH: [".", dependency, bin].join(path.delimiter) };
    assert.equal(resolve(env, home), path.join(bin, file));
    await fs.writeFile(path.join(local, file), "fixture", { mode: 0o700 });
    assert.equal(resolve({}, home), path.join(local, file));
  }
});
test(
  "Windows npm discovery resolves the native Codex package without a shell",
  { skip: process.platform !== "win32" },
  async (t) => {
    const home = await scratch(t);
    const arm = process.arch === "arm64";
    const dir = path.join(
      home,
      "npm/node_modules/@openai/codex/node_modules/@openai",
      arm ? "codex-win32-arm64" : "codex-win32-x64",
      "vendor",
      arm ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc",
      "bin",
    );
    await fs.mkdir(dir, { recursive: true });
    const binary = path.join(dir, "codex.exe");
    await fs.writeFile(binary, "fixture", { mode: 0o700 });
    assert.equal(codexPath({ APPDATA: home }, home), binary);
  },
);
test("A parent must match the Paseo agent ID, provider, session format and workspace", async (t) => {
  const home = await scratch(t);
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
  });
  const dir = path.join(home, "agents", "fixture");
  await fs.mkdir(dir, { recursive: true });
  const name = path.join(dir, agentId + ".json");
  const sessionId = randomUUID();
  const agent = { id: agentId, cwd: home, provider: "claude", model: "sonnet" };
  const main = { agents: { ref: () => ({ refresh: async () => ({ agent }) }) } };
  const base = { ...agent, runtimeInfo: { provider: "claude", sessionId } };
  for (const invalid of [
    { provider: "codex" },
    { id: randomUUID() },
    { cwd: "another" },
    { runtimeInfo: { provider: "codex", sessionId } },
    { runtimeInfo: { sessionId: "unknown" } },
  ]) {
    await fs.writeFile(name, JSON.stringify({ ...base, ...invalid }));
    await assert.rejects(parentAgent(agentId, main), /Conversation ID unavailable/);
  }
  await fs.writeFile(name, JSON.stringify(base));
  assert.deepEqual(await parentAgent(agentId, main), {
    provider: "claude",
    model: "sonnet",
    thread: sessionId,
    cwd: home,
  });
  await assert.rejects(parentAgent(randomUUID(), main), /agent has changed/);
});
