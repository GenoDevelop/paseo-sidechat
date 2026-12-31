# Sidechat

Ask a question about an ongoing Codex or Claude Code conversation while the main agent keeps working. Type `/side Why did this test fail?` or use `/btw`. Each command opens a new tab in the side panel. Follow up inside that tab, or use the Sidechat button by the main composer to return to it.

## What you can do

- Keep separate drafts, queues and scroll positions. Search, rename, close and reopen conversations. Opening a tab does not send a prompt.
- With Codex, paste a screenshot, drop an image or attach a file in the desktop or web panel. On a phone, use the paperclip to select up to eight PNG, JPEG or WebP images totalling 20 MiB. Only a send action submits the draft. Choose a model and reasoning effort when available. Use Steer or Ctrl+Enter to guide an active turn.
- With Claude Code, ask text questions using the native side question protocol. The reply arrives in one piece. Follow-ups include up to 20 completed exchanges in that tab.
- Stop pauses the queue. Closing the panel leaves an answer running. Up to three sessions stay live. After 20 minutes idle or eviction, the transcript remains readable until deleted or the plugin restarts.

## Requirements and data access

Use a native Codex or Claude agent with a saved session. Its signed-in CLI and session files must be available on the Paseo daemon host. The first send reads the selected agent's local Paseo metadata, launches the corresponding CLI and takes a snapshot of the saved conversation. Open a new tab for newer context. The plugin does not add questions to the main conversation.

The provider receives the inherited context, your question and any attached images. Normal usage limits and costs apply. Codex uses a read-only ephemeral fork with approvals declined. Claude uses a separate process with tools and session persistence disabled. Provider settings and data retention still apply.

The plugin holds history and images in daemon memory. A random access token in browser session storage lets that client restore the conversation. Restarting the daemon or reloading the plugin clears the in-memory history. The phone layout has touch controls for sending and managing the queue. Native image selection needs Paseo HtmlFrame and system file selection. Use the web app if the picker is unavailable. The interface supports English and Polish.
