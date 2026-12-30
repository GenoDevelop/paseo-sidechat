const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { harness, agentId, step } = require("./harness.cjs");
function setup() {
  const h = harness(),
    commands = [],
    open = [];
  let panel,
    center,
    removals = 0;
  const remove = () => {
    removals++;
  };
  const Module = require("node:module"),
    old = Module._load;
  let contribute;
  try {
    Module._load = function (name, ...args) {
      if (name === "./client/panel") return { SidePanel: () => null };
      if (name === "@getpaseo/plugin/client") return { useAgent: () => "codex" };
      if (name === "@getpaseo/plugin/client/ui") return {};
      return old.call(this, name, ...args);
    };
    contribute = require("../index.client.tsx").default;
  } finally {
    Module._load = old;
  }
  const cleanup = contribute({
    ...h.client,
    addAgentPanel(p) {
      panel = p;
      return remove;
    },
    addCommandCenterItem(c) {
      center = c;
      return remove;
    },
    addSlashCommand(c) {
      commands.push(c);
      return remove;
    },
    addComposerPillItem() {
      return remove;
    },
    workspaceLayout: () => ({
      open(...args) {
        open.push(args);
      },
    }),
  });
  const props = { host: { id: "local" }, params: { agentId } };
  const context = { workspace: { id: "ws" }, agent: { id: agentId, hostId: "local", provider: "codex" } };
  const mount = () => panel.Component(props).props.store;
  return { ...h, commands, context, mount, open, cleanup, center, removed: () => removals };
}
test("Both commands allocate a fresh empty tab without model work; toolbar reopens the existing one", async () => {
  const h = setup();
  assert.deepEqual(
    h.commands.map((c) => c.name),
    ["side", "btw"],
  );
  for (const c of h.commands) c.onSubmit({ ...h.context, args: " " });
  await step();
  const s = h.mount();
  assert.equal(s.tabs.size, 2);
  const t = s.selected;
  h.center.onSelect(h.context);
  assert.equal(h.mount().selected, t);
  assert.equal(h.calls.length, 0);
  assert.equal(h.open.length, 3);
  h.cleanup();
  assert.equal(h.removed(), 5);
});
test("Two rapid launches, 100 mount/cleanup cycles and expiry never repeat or lose a slash question", async () => {
  const h = setup();
  h.commands[0].onSubmit({ ...h.context, args: " first " });
  h.commands[1].onSubmit({ ...h.context, args: "second" });
  await step();
  assert.deepEqual(
    h.sends().map((c) => c.prompt),
    ["first", "second"],
  );
  assert.equal(h.workers.length, 2);
  const active = h.mount().selected;
  h.workers[1].complete();
  for (let i = 0; i < 100; i++) {
    const s = h.mount(),
      unmount = s.listen(() => {});
    assert.equal(s.selected.chat.messages.at(-1).text, "answer");
    unmount();
  }
  assert.equal(h.sends().length, 2);
  h.sessions.maintenance(Date.now() + 1300000);
  assert.equal(active.chat.expired, "idle");
  h.commands[0].onSubmit({ ...h.context, args: "after-expiry" });
  await step();
  assert.notEqual(h.mount().selected, active);
  assert.deepEqual(
    h.sends().map((c) => c.prompt),
    ["first", "second", "after-expiry"],
  );
  assert.equal(h.workers.length, 3);
  assert(!JSON.stringify(h.open).includes("after-expiry"));
  h.cleanup();
});
