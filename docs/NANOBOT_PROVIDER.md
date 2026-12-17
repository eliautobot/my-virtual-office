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
summaries from the authenticated nanobot WebUI:

- **Assistant → Model defaults**: context and output token limits,
  temperature, image input and whether an image fallback is configured.
- **Assistant → Tools and runtime**: tool iteration and concurrent subagent
  limits, web and shell settings, workspace restriction, configured MCP
  server count and heartbeat. These flags describe configuration, not proof
  that a sandbox or service is running.
- **Models → Default call order**: primary and fallback presets in order,
  when nanobot reports a complete named chain. Older inline configurations
  may not report a chain even when fallbacks exist.

- **Gateway settings**: review and save one section at a time. Edit runtime
  limits, time zone, retries, named preset settings and primary/fallback
  order where reported. Create a preset for an already configured provider.
  Search limits, image generation and transcription controls depend on the
  gateway configuration. Changing image providers can clear request overrides.
  Changes affect everyone. MVO checks for stale values before writing, then
  reads the result back. Avoid concurrent edits: these are not atomic updates.
  A saved value may still require a restart in nanobot.
- **Services**: inspect model providers, channel and MCP availability, and
  reported usage. Reconnect a configured MCP service when offered. A request
  to reconnect is not proof that the remote service is running.
- **Automations**: review schedules and pause or enable unprotected jobs.
  Enabling a job can use tools and incur charges.

- **Approvals**: review pending direct-message sender requests. Verify the
  channel and sender ID independently. Approving gives the sender ongoing
  access to the assistant and potentially its tools. Denying removes the
  request, not future requests. Use nanobot to revoke access. This is
  [channel pairing](https://github.com/HKUDS/nanobot/blob/v0.5.1/nanobot/webui/settings_routes.py),
  **not** per-tool authorization. The gateway has no general WebUI tool
  approvals inbox. MVO uses a socket-bound review token instead of exposing
  pairing codes to the browser. It rechecks the pending request before
  writing, checks the native action receipt, and rereads the pending queue.
  A disappearing request alone is not success. Unrecognized identity
  formats must be reviewed in nanobot. Avoid simultaneous decisions from
  multiple clients: pairing mutations identify the request by code alone.
- **Chats → Resume / Dismiss**: review an interrupted WebUI chat first.
  nanobot's [recovery operation](https://github.com/HKUDS/nanobot/blob/v0.5.1/nanobot/webui/recovery.py)
  uses the chat's current interruption ID. Resuming can repeat work or
  incur charges. A confirmed resume means the provider accepted continuation,
  not that the work succeeded. Dismissing clears the recovery prompt without
  sending a message. Actions are withheld for active or queued chats; resume
  is also withheld when the gateway says no context is available. Avoid
  concurrent edits and check nanobot before retrying an uncertain action.

The model picker in chat sets a preset for that conversation only. Clearing
the override restores the gateway default. The desk follows active WebUI chats
including work started elsewhere. The Chats tab shows queue and recovery
flags reported by the gateway. Activity on unrelated channels is not imported.

**Tasks** in the chat side panel requires Chat and management and a gateway
advertising subagents. Tasks are scoped to the selected WebUI chat. Inspect
a task's prompt, result and, if the gateway offers it, its transcript.
Stop is tied to that task and the same session; a request alone is not
confirmation. The office receives only a count of observed active helpers,
not their prompts or output. A reconnect starts fresh; open Tasks to refresh
that chat. There is no global task list or cross-channel monitoring.

The Assistant tab shows the current text, file and batch limits. MVO checks
UTF-8 byte sizes including project context and the serialized WebSocket
envelope. Protocol defaults apply only where the gateway omits a limit.
Binary uploads are separate from WebSocket frames; the office also bounds
each buffered file at 64 MiB. Video uses the separate WebUI allowance.

Missing or unrecognized values are not interpreted as disabled. MVO returns
selected values, not raw settings or credentials. Use nanobot for provider
secrets, OAuth, configuring channels, creating jobs, plugin or MCP installation,
sandbox, networking, updates and server administration.

## What is shared

* The connection's managers can chat, see existing WebUI conversations,
  archive chats and select the session preset in the chat's model picker.
  Office labels are local. **Chat and management** additionally permits
  channel sender pairing decisions, chat recovery, restoring archived
  conversations, deleting a chat and enabling/disabling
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
