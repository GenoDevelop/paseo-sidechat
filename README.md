# Sidechat for Paseo

Ask Codex or Claude Code a question about the current task without adding it to the main conversation. The main agent can keep working while you compare approaches, interpret a test failure or check an assumption.

![Sidechat in the dark theme showing two tabs, a Codex reply with code and a draft follow-up](images/sidechat.png)

## Install

Use [Paseo](https://paseo.sh) **0.22.4 or newer**. The daemon needs a signed-in Codex CLI or Claude Code installation and access to a saved native conversation. Use the catalog ID `genodevelop/sidechat` for the reviewed version. To install this release directly from Git, use the commands below.

```sh
paseo plugin add git:GenoDevelop/paseo-sidechat --ref v1.1.0
paseo plugin ls sidechat
```

Look for `running`. The plugin ID is `sidechat`. Disable any other plugin that registers the same slash commands before enabling Sidechat. The Git install uses Paseo’s built-in TypeScript compiler and host libraries. It has no install scripts, runtime downloads or npm build step.

## Ask a question

1. Open a Codex or Claude Code conversation in Paseo. Send a main message first so the provider has a saved session.
2. Enter `/side What does the last error mean?` or `/btw What did we change?`. Each command starts a **new tab** and sends the question once. A command without text opens an empty tab.
3. Continue in the panel. The first send snapshots the saved parent context. New main turns and changes still in the parent process are outside that snapshot. Use **+** for fresh context.
4. Return via **Sidechat** beside the main composer or in the Command Center. The history menu lets you find, rename, reopen or permanently delete a chat.

Closing the panel or a tab leaves any running turn alone. Reopening or reconnecting never sends a question. If a submission loses its acknowledgement, the client checks the operation receipt. Check the conversation before retrying an ambiguous send.

| Action | Codex | Claude Code |
| --- | --- | --- |
| Desktop Enter during a reply | Queue a follow-up | Queue a follow-up |
| Shift+Enter | New line | New line |
| Ctrl/Cmd+Enter during a reply | Steer the active turn | Queue a follow-up |
| Stop | Interrupt and pause queue | Cancel and pause queue |
| Images in side panel | Paste, drop or attach | Text only |
| Model and effort | Select when available | Parent model |
| Output | Streaming, usage when reported | Progress and complete reply |

Codex accepts up to **8 PNG, JPEG or WebP images and 20 MiB total per question**. Image-only messages work. On a touchscreen, use Send, Queue or Steer. Return inserts a line break. Tap the queue header to expand it. On iOS and Android, use the paperclip to select photos or files. If the installed client lacks HtmlFrame or system file selection, open Paseo in a mobile browser. Selecting photos only changes the draft. The main slash command only passes text. Both providers support editing, moving, pausing and removing queued items.

<details>
<summary>Phone layout with a Codex image in the draft</summary>

<img src="images/mobile.png" alt="Sidechat showing the image thumbnail and send controls at phone width" width="390">

</details>

![Sidechat in the light theme showing follow-up questions in a Claude Code tab](images/claude.png)

These images show the actual panel rendered with sample conversations and stand-ins for host UI components. Fonts and Markdown rendering can vary with Paseo. English and Polish labels follow the client locale.

## Sessions, costs and privacy

- The plugin runs on your **Paseo daemon host**. It checks the selected agent, provider, working directory and session ID against the agent record in `PASEO_HOME/agents` (normally `~/.paseo/agents`). A matching session must be readable by the local CLI. Custom providers and remote provider homes are unsupported.
- **Codex** starts a local worker and a Codex App Server. It verifies a separate ephemeral fork, requests a read-only sandbox, rejects forwarded dynamic tools and declines approvals. The provider may retain access to read-only capabilities. Use Sidechat for questions. It is not a security boundary.
- **Claude Code** resumes a fork of the saved session with persistence, tools and interactive approvals disabled. It uses the native `side_question` control request. Follow-ups include the last 20 successfully completed exchanges in this tab. The CLI has its own process, so live parent state and prompt cache reuse are not guaranteed.
- Requests use your CLI account and may incur charges. The provider receives inherited context, submitted text and any images. Provider logs, retention, CLI configuration and the main session’s original records are outside the plugin’s control. Sidechat adds no analytics endpoint.
- Three live sessions are shared across the plugin. After 20 minutes idle, or when the least recently used idle session is needed for another tab, older history becomes read-only. When all three are busy, the draft stays put. Wait or stop an available session, then send manually.
- History and images stay in plugin memory. Reloading the plugin, disabling it or restarting the daemon clears them. Drafts and scroll positions live in the active client. The client stores a random access token per host, agent and provider in session storage when available. Losing it can prevent history recovery. **Delete** removes the tab’s conversation from plugin memory.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No parent session | Start a native main conversation on the same host. Verify its saved session is still present. |
| CLI missing | Run `paseo provider diagnostic codex` or `paseo provider diagnostic claude` on the daemon host. Check the provider is enabled, installed and signed in. |
| Missing fork or side question support | Check the CLI version. Protocol support can vary. The plugin fails closed if it cannot establish a separate context. |
| Stale or expired chat | Start a new tab for the current context. Previous turns stay in the old tab. |
| Plugin does not start | Use `paseo plugin logs sidechat`. Redact personal paths and private data before reporting a problem. |

The plugin checks local native installations and absolute directories on the daemon’s PATH. On Windows it also checks the native binary inside the global npm Codex package. You can set **PASEO_SIDECHAT_CODEX_EXE** or **PASEO_SIDECHAT_CLAUDE_EXE** to an absolute executable path in the daemon environment. Restart the daemon after changing its environment. This clears in-memory conversations.

## Development

Use Node.js 22 or newer and npm in a checkout of this repository.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
```

The default tests use synthetic sessions and provider doubles. To exercise a real Claude CLI against a local mock API on Windows, set the following in PowerShell.

```powershell
$env:SIDECHAT_TEST_CLAUDE_EXE = "$HOME\.local\bin\claude.exe"
npm test
```

The optional integration test uses an isolated configuration, generated transcript and loopback HTTP server. The first release was tested on Windows with Paseo 0.22.4, Codex CLI 0.177.1 and Claude Code 2.1.312. Other daemon platforms have not been verified.

[MIT license](LICENSE). Sidechat is an independent community plugin.
