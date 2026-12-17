# nanobot in My Virtual Office

One connection gives you one assistant at a desk, backed by your own
[HKUDS nanobot](https://github.com/HKUDS/nanobot) gateway. MVO uses the same
WebUI protocol as nanobot, not a model API or a second agent. Tested against
nanobot 0.5.1, WebUI protocol 1.

## Connect

1. Use an existing nanobot WebUI that the **office server** can reach. Make
   sure the gateway has a WebUI password. Check the nanobot WebSocket settings:
   use `channels.websocket.tokenIssueSecret`, or its static `token` when no
   issue secret is configured. Do not use an LLM key, a one-time token or a
   URL with embedded credentials.
2. Open **Agent Providers → Add provider → nanobot**. Name the desk and enter
   the direct WebUI address, typically `http://127.0.0.1:8765` when both services
   share a host. In Docker, localhost refers to the office container. Use an
   already reachable direct address, not a browser-only address or redirect.
3. For a private server, an administrator must select **This installation**.
   Public gateways require HTTPS. Prefer HTTPS even on a private network.
   Enter the password and keep client ID `mvo` unless your gateway restricts
   `allowFrom`. Use an allowed ID; do not relax the gateway's authentication.
4. Choose **Chat and history** or **Chat and management** and click
   **Connect nanobot**. In **Assistant**, check the version and default model.
   **Chats** opens an exact native conversation. Start a new chat from the desk.
   Changing the gateway address requires entering the password again.

Start with **Chat and history** unless you need administration. Send a short
test message using **Open chat**. In **Chats**, reopen the conversation and
check that your reply is present. A connected desk confirms gateway access,
not that its model provider is configured or has quota.

## Check nanobot settings

With **Chat and management**, the connection manager can inspect these
read-only settings from the authenticated nanobot WebUI:

- **Assistant → Model defaults**: context and output token limits,
  temperature, image input and whether an image fallback is configured.
- **Assistant → Tools and runtime**: tool iteration and concurrent subagent
  limits, web and shell settings, workspace restriction, configured MCP
  server count and heartbeat. These flags describe configuration, not proof
  that a sandbox or service is running.
- **Models → Default call order**: primary and fallback presets in order,
  when nanobot reports a complete named chain. Older inline configurations
  may not report a chain even when fallbacks exist.

Change gateway defaults in nanobot, then click **Refresh** here. The model
picker in chat still sets a preset for that conversation only. Missing or
unrecognized values are not interpreted as disabled. MVO returns selected
values, not the raw settings document or credentials.

## What is shared

* The connection's managers can chat, see existing WebUI conversations,
  archive chats and select the session preset in the chat's model picker.
  Office labels are local. **Chat and management** additionally permits
  restoring archived conversations, deleting a chat and enabling/disabling
  installed skills. Skill changes affect the whole gateway. Delete removes
  the remote conversation, not just a shortcut in the office.
* A shared desk does not grant other members access to the underlying
  conversations. The WebUI credential is broad: separate nanobot instances
  are needed for separate trust boundaries. Chat prompts can use the
  assistant's own tools, memory and workspace even without management rights.
  Keep other channels, provider credentials and administrative commands in
  nanobot. Do not use the office as a sandbox for untrusted agents.
* Project instructions, if set, are sent as user context on each new turn.
  The gateway keeps this text. Native replies stream when enabled. Stop
  checks ownership first because nanobot's stop command acts on a whole chat.
  After an interrupted send, check the native history before retrying.
* The office uses the gateway's native binary uploader. See
  [chat attachments](CHAT_ATTACHMENTS.md) for formats and limits. Open
  nanobot for media returned by the assistant. Unsupported uploads stay
  in your Library, not in the agent's workspace.
* Passwords stay in MVO's protected credentials store. The adapter renews
  temporary read tokens and obtains a new socket credential on reconnect.
  Proxies must support WebSocket upgrades, the WebUI paths and attachments.
  See the [native wire protocol](https://github.com/HKUDS/nanobot/blob/v0.5.1/docs/websocket.md).

## Integration test

With the office's normal test dependencies installed, set `NANOBOT_PYTHON`
to an isolated Python interpreter containing `nanobot-ai==0.5.1` and run
`node tests/test_pl_nano_lab.mjs`. This starts a local disposable gateway,
a deterministic model fixture and a real office proxy and provider helper.
No production account, model key or live gateway is needed.
