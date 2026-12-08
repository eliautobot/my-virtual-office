# Codex in Agent Providers

My Virtual Office connects to Codex the way Codex's own apps do: through its **app server** (`codex app-server`, the
JSON-RPC protocol behind Codex's terminal app, its desktop app and its IDE extension). A Codex connection is added in
**Agent Providers**, like OpenClaw and Hermes. Its agents sit in the office, chat in the universal chat window and take
part in meetings, projects and agent-to-agent messages.

Code: `app/provider-layer/server/providers/codex/` (link, chat, translate, activity, menu, files, adapter) and
`app/provider-layer/client/js/ui/providers/codex.js` (its sub-menu). Needs **Codex 0.163 or newer**.

## Three ways to connect

| Where Codex runs | How the office reaches it | Who may add it |
|---|---|---|
| **This computer** | Codex's background service (`codex app-server daemon`) through its control socket, `$CODEX_HOME/app-server-control/app-server-control.sock`. The office starts the service (`codex app-server daemon start`) when it isn't running, as Codex's own app does, unless the connection says not to. | An administrator, for the whole installation |
| **Another computer, over SSH** | `ssh <host> codex app-server daemon start`, then `ssh <host> codex app-server proxy` (stdin and stdout carry the same WebSocket). This is how Codex's desktop app reaches a remote machine. The host's key is learnt on the first connection and required after it. | An administrator |
| **An app server address** | `ws://` or `wss://`, with the server's capability token as the bearer token (what `codex --remote` sends). | Anyone, for a public address; an administrator for this machine or the local network |

Add as many as you like: each is its own connection with its own agents (one per computer, or one per Codex home).

### This computer, with the office in Docker

Codex keeps its control socket outside its home (Unix socket paths are short): `~/.codex/app-server-control/
app-server-control.sock` is a link to `/tmp/codex-daemon-<uid>/<hash>`. Mount both, at the same paths:

```yaml
    environment:
      - CODEX_HOME=/home/you/.codex
    volumes:
      - /home/you/.codex:/home/you/.codex:ro          # read-only is enough: the office never writes there
      - /tmp/codex-daemon-1000:/tmp/codex-daemon-1000 # the folder the socket link points to (1000: your uid)
```

Then switch off **Start Codex's background service when it isn't running** on the connection, so the office never
starts a second service inside its container; start it on the host (`codex app-server daemon start`, or open Codex
once). If the socket isn't reachable, the connection says exactly which folder to mount.

### Another computer

**Over SSH** (recommended): install Codex there (`curl -fsSL https://chatgpt.com/codex/install.sh | sh`), sign it in once
(`codex login`), and put the public half of a passphrase-less key in `~/.ssh/authorized_keys` of that account. In the
connection: the computer's address (a Tailscale name works), the user, the private key. Nothing listens on the network
there. Windows works too when its OpenSSH server is on and `codex` is on its PATH.

**By address**: on that computer,
`codex app-server --listen ws://0.0.0.0:4500 --ws-auth capability-token --ws-token-file ~/.codex/vo-token`, and give
the office `ws://<address>:4500` and the token file's contents. Codex calls this transport experimental. Keep it on a
private network (Tailscale) or behind a TLS proxy (`wss://`).

## What the office shows

- **Agents**: the general **Codex** agent (its chats outside any project, named after the connection) and one agent
  per **Codex project** (its folder, its chats: the same projects Codex's own app shows). Agents → New project agent
  makes a project in Codex.
- **Chats are Codex threads.** The chat list is Codex's own (its terminal app's chats too). Rename, branch (fork),
  archive and delete act on Codex's threads. Going back to an earlier message rewinds Codex's thread there.
- **Chat and terminal together.** With the service shared, a chat open here and `codex` in a terminal on that computer
  are the same live thread: what either sends shows in both, and an approval may be answered in either. The first
  answer wins.
- **The chat window**: streaming, reasoning, each command, file change, MCP call and web search as a step with its
  output; approval cards (allow once, for this chat, always: Codex's own rule, or deny), Codex's questions (in Plan
  mode), its goal as the progress card, the context meter, the model and thinking-level pickers (Codex's own list),
  **Permissions** (Codex's permission profiles: read only, default, full access, and any defined in its config) and
  **Mode** (Default or Plan), Stop, a message into the running turn (steer) or after it (Codex's own queue), attachments
  (written beside Codex through its file service), `$skill` mentions, `/compact` and `/review`.
- **Presence**: a Codex agent shows as working, and needing you, whichever Codex app started the turn.
- **Agent PC**: the agent's files on the Codex computer, through Codex's file service.
- **Sub-menu** (Agent Providers → the connection): Overview (version, where, account, usage limits, sign in with a
  ChatGPT device code or an API key, sign out), Agents, Settings (Codex's defaults), MCP servers, Skills. A connection
  with **Chat only** access never changes Codex's settings.

## Upgrading from the office's older Codex engine

Before 0.15.0 the office ran Codex itself (as root inside its container, against a mounted `~/.codex`). That engine is
gone: Codex is only ever reached through Agent Providers. On an office that had it, add a Codex connection once
(**Agent Providers → Add provider → Codex**); the first connection's general agent takes the office id `codex-main`
(the older agent's desk, look and journal). Chats the older engine made are Codex threads, so they are in the native
agent's chat list. The older settings (`VO_CODEX_*`, the `codex` block of `vo-config.json`) are no longer read and can
be removed.

## Tests

- `node tests/test_pl_codex_translate.mjs`: the translation, offline.
- `node tests/test_pl_codex_lab.mjs`: a real Codex app server with an isolated home, its model the scripted
  `tests/fixtures/codex/mock-responses.mjs` (no account, no cost). Every chat control over WebSocket, another Codex
  client following the same thread, then "this computer".
- `tests/pl_codex_office_lab.py <port>`: acceptance through a running office (connections, roster, chat routes,
  approvals, permissions, SSH, the sub-menu).
