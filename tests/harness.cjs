const fs = require("node:fs"),
  ts = require("typescript");
const assert = require("node:assert/strict");
for (const ext of [".ts", ".tsx"])
  require.extensions[ext] = (m, path) => {
    m._compile(
      ts.transpileModule(fs.readFileSync(path, "utf8"), {
        fileName: path,
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
      }).outputText,
      path,
    );
  };
const { Sessions } = require("../server/sessions.ts");
const { Controller } = require("../client/launch.ts");
const api = require("../shared/rpc.ts");
const agentId = "00000000-0000-4000-8000-000000000001";
const step = () => new Promise((r) => setImmediate(r));
const message = (prompt = "hello", first = true) => ({
  type: "send",
  prompt,
  first,
  model: "parent",
  effort: "low",
  photos: [],
});
function harness() {
  const workers = [],
    calls = [],
    events = [];
  const sessions = new Sessions((emit, fail) => {
    let state = { phase: "ready", messages: [], model: "parent", error: null, usage: null };
    const snapshot = (patch) => {
      state = { ...state, ...patch };
      emit(structuredClone(state));
    };
    const worker = {
      fail,
      disposed: false,
      snapshot,
      dispose: async () => {
        worker.disposed = true;
      },
      complete: (text = "answer", outcome = "completed") =>
        snapshot({ phase: "ready", messages: [...state.messages, { role: "assistant", text }], outcome }),
      async request(method, p = {}) {
        assert(!worker.disposed);
        calls.push({ method, ...p });
        if (method === "open") snapshot({});
        if (method === "stop") worker.complete("partial", "interrupted");
        if (method === "send" || method === "steer")
          snapshot({
            phase: "running",
            outcome: undefined,
            messages: [...state.messages, { role: "user", text: p.prompt, opId: p.opId }],
          });
        return state;
      },
    };
    workers.push(worker);
    return worker;
  });
  const parent = async () => ({ model: "parent", thread: "main", cwd: "folder" });
  const client = {
    i18n: { locale: "en" },
    async rpc(api, input) {
      const q = api.input.parse(input);
      if (api.name === "side.join")
        return { token: sessions.join(q.agentId, q.token), model: "parent", provider: "codex" };
      if (api.name === "side.models")
        return [
          { id: "parent", label: "Parent", aliases: [], efforts: [{ id: "low", label: "Low" }] },
          { id: "model-b", label: "B", efforts: [{ id: "high", label: "High" }], aliases: [] },
        ];
      const book = sessions.book(q);
      let r;
      switch (api.name) {
        case "side.act":
          r = await sessions.act(book, q.chatId, q.opId, q.action, parent);
          break;
        case "side.read":
          r = book.chats.get(q.chatId)?.view ?? null;
          break;
        case "side.check":
          r = sessions.check(book, q.chatId, q.opId);
          break;
        case "side.upload":
          r = book.images.upload(q.chatId, q.photo, q.offset, q.data);
          break;
        case "side.download":
          r = book.images.download(q.chatId, q.photoId, q.offset);
          break;
        default:
          throw Error(api.name);
      }
      return api.output.parse(r);
    },
    subscribe(api, input, notify) {
      const remove = sessions.subscribe(sessions.book(input), (e) => {
        const update = api.event.parse(e);
        events.push(update);
        notify(update);
      });
      remove.ready = Promise.resolve();
      return remove;
    },
  };
  const controller = () => new Controller(client, agentId, "local", false);
  return {
    sessions,
    calls,
    workers,
    events,
    parent,
    client,
    controller,
    agentId,
    api,
    step,
    sends: () => calls.filter((c) => c.method === "send"),
  };
}
module.exports = { harness, message, step, agentId, api };
