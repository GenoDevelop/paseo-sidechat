import type { PluginServerContext } from "@getpaseo/plugin/server";
import * as rpc from "./shared/rpc";
import { parentAgent } from "./server/parent";
import { Sessions } from "./server/sessions";

export default function contribute(server: PluginServerContext) {
  const sessions = new Sessions();
  server.handle(rpc.join, async ({ agentId, token }, { paseo }) => {
    const parent = await parentAgent(agentId, paseo);
    return {
      token: sessions.join(agentId, token, parent.provider),
      model: parent.model,
      provider: parent.provider,
    };
  });
  server.handle(rpc.models, async ({ agentId }, { paseo }) => {
    const parent = await parentAgent(agentId, paseo);
    if (parent.provider === "claude") return [];
    const result = await paseo.providers.listModels("codex", { cwd: parent.cwd });
    if (result.error) throw new Error(result.error);
    return (result.models || [])
      .filter((m) => m.isSelectable !== false)
      .map((m) => ({
        id: m.id,
        label: m.label,
        aliases: m.aliases || [],
        efforts: (m.thinkingOptions || []).flatMap((e) => {
          const id = rpc.effort.safeParse(e.id);
          return id.success ? [{ id: id.data, label: e.label }] : [];
        }),
        defaultEffort: m.defaultThinkingOptionId,
      }));
  });
  server.handle(rpc.watch, (input, { push, signal }) => {
    try {
      return sessions.subscribe(sessions.book(input), (event) => {
        if (!signal.aborted) void push(event).catch(() => {});
      });
    } catch {
      void push({ type: "reset" }).catch(() => {});
    }
  });
  server.handle(rpc.act, (input, { paseo }) =>
    sessions.act(sessions.book(input), input.chatId, input.opId, input.action, () =>
      parentAgent(input.agentId, paseo),
    ),
  );
  server.handle(rpc.check, (input) => sessions.check(sessions.book(input), input.chatId, input.opId));
  server.handle(rpc.read, (input) => sessions.book(input).chats.get(input.chatId)?.view ?? null);
  server.handle(rpc.upload, (input) => {
    const book = sessions.book(input);
    if (book.provider === "claude") throw new Error("Claude side questions are text-only");
    if (book.deleted.has(input.chatId)) throw new Error("Chat deleted");
    return book.images.upload(input.chatId, input.photo, input.offset, input.data);
  });
  server.handle(rpc.download, (input) =>
    sessions.book(input).images.download(input.chatId, input.photoId, input.offset),
  );
  const timer = setInterval(() => sessions.maintenance(), 15000);
  return async () => {
    clearInterval(timer);
    await sessions.shutdown();
  };
}
