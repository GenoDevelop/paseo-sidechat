import React from "react";
import { useAgent, type PluginClientContext } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { SidePanel } from "./client/panel";
import { Controller } from "./client/launch";

export default function contribute(client: PluginClientContext) {
  const pl = client.i18n.locale.toLowerCase().startsWith("pl");
  const stores = new Map<string, Controller>();
  function store(host: string, agentId: string, provider: string) {
    const key = host + "/" + agentId + "/" + provider;
    let found = stores.get(key);
    if (!found) {
      found = new Controller(client, agentId, host, pl, provider);
      stores.set(key, found);
    }
    return found;
  }
  function show(workspaceId: string, agentId: string) {
    client
      .workspaceLayout(workspaceId)
      .open({ panelId: "sidechat", params: { agentId } }, { placement: { type: "explorer" } });
  }
  const panel = client.addAgentPanel({
    id: "sidechat",
    title: "Sidechat",
    icon: "MessagesSquare",
    locations: ["explorer"],
    minWidth: 300,
    Component: (props) => {
      const provider = useAgent(props.params.agentId, (a) => a.provider);
      if (!provider) return null;
      return (
        <SidePanel
          key={props.host.id + props.params.agentId + provider}
          {...props}
          store={store(props.host.id, props.params.agentId, provider)}
        />
      );
    },
  });
  const commands = ["side", "btw"].map((name) =>
    client.addSlashCommand({
      name,
      context: "agent",
      description: pl ? "Nowy sidechat · Codex lub Claude" : "New sidechat · Codex or Claude",
      argumentHint: pl ? "[pytanie]" : "[question]",
      onSubmit({ agent, workspace, args }) {
        show(workspace.id, agent.id);
        store(agent.hostId, agent.id, agent.provider).launch(args.trim(), agent.model);
      },
    }),
  );
  const title = pl ? "Pokaż rozmowy poboczne" : "Open sidechats";
  const item = client.addCommandCenterItem({
    id: "sidechat",
    title,
    icon: "MessagesSquare",
    context: "agent",
    onSelect({ workspace, agent }) {
      store(agent.hostId, agent.id, agent.provider).reopen();
      show(workspace.id, agent.id);
    },
  });
  const pill = client.addComposerPillItem({
    id: "open-sidechat",
    title,
    Component: ({ agentId, workspaceId, host }) => {
      const provider = useAgent(agentId, (a) => a.provider);
      return provider === "codex" || provider === "claude" ? (
        <ComposerPill
          icon="MessagesSquare"
          title={title}
          label="Sidechat"
          onPress={() => {
            store(host.id, agentId, provider).reopen();
            show(workspaceId, agentId);
          }}
        />
      ) : null;
    },
  });
  return () => {
    pill();
    item();
    commands.forEach((remove) => remove());
    panel();
    for (const s of stores.values()) s.dispose();
    stores.clear();
  };
}
