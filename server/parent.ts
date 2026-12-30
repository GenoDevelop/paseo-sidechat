import { readdir, readFile, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
export async function parentAgent(agentId: string, paseo: PluginHandlerContext["paseo"]) {
  const result = await paseo.agents.ref(agentId).refresh();
  if (!result || (result.agent.provider !== "codex" && result.agent.provider !== "claude"))
    throw new Error("Select a native Codex or Claude conversation first.");
  const agent = result.agent;
  const provider = result.agent.provider;
  if (agent.id !== agentId) throw new Error("The agent has changed.");
  // Local desktop-daemon fallback. Only a UUID returned by Paseo is used as a filename.
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const agents = join(home, "agents");
  for (const folder of await readdir(agents, { withFileTypes: true })) {
    if (!folder.isDirectory() || folder.isSymbolicLink()) continue;
    let record: {
      id?: string;
      provider?: string;
      cwd?: string;
      runtimeInfo?: {
        provider?: string;
        sessionId?: string;
      };
      config?: {
        model?: string;
      };
    };
    try {
      const file = join(agents, folder.name, agentId + ".json");
      if (!(await lstat(file)).isFile()) continue;
      record = JSON.parse(await readFile(file, "utf8"));
    } catch {
      continue;
    }
    const thread = record?.runtimeInfo?.sessionId;
    if (
      record?.id === agentId &&
      record.provider === provider &&
      (!record.runtimeInfo?.provider || record.runtimeInfo.provider === provider) &&
      record.cwd === agent.cwd &&
      typeof thread === "string" &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(thread)
    ) {
      return {
        thread,
        cwd: agent.cwd,
        model: agent.model || record.config?.model || (provider === "claude" ? "sonnet" : ""),
        provider,
      } as const;
    }
  }
  throw new Error("Conversation ID unavailable. Send a message in the main chat first.");
}
