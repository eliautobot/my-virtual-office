# Claude Code in Agent Providers

**Agent Providers → Add provider → Claude Code** is an independent, local agent connection, not a
model entry. It uses the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) and
the unmodified Claude Code executable shipped with it. The SDK is optional and imported only when
a Claude Code connection is opened. Other providers have no dependency on it.

## Installation

Choose the method for the process actually serving the office:

- Source checkout or a bind mount of the app: from the **host** source tree run
  `npm ci --ignore-scripts --no-audit --no-fund` in `app/provider-layer/server/providers/claude-code`.
  Use a build machine matching the office server's OS, architecture and libc. Include optional packages:
  the platform-specific executable is one of them. The normal provider-layer dependencies are still needed.
- Docker image built from source: use `docker build --build-arg VO_WITH_CLAUDE_CODE=1 -t my-office-claude ./app`
  with the existing deployment's normal build procedure. The default image omits this additional runtime.
  A bind mount over `/app` hides image files; use the host method for that case. Do not install in a running
  container's writable layer. The runtime adds about 400 MB on Linux x64; no separate service or ports.
- Reopen Agent Providers after installation. If the server itself was updated, restart the office normally
  first. Without the optional package the add form shows installation instructions instead of asking for a key.

## Connect a desk

1. From a trusted, secure office session, add a connection and enter your own **Anthropic Console API key** in the
   password field. The connection manager alone can run this desk. The key uses the office connection secret store,
   not the non-secret configuration. API usage is billed to the account that owns the key. No Claude subscription
   login, ambient terminal credentials, OAuth tokens or model-provider keys are imported.
2. Name the connection and optionally the desk. Each connection gets one desk and its own Claude Code home.
   Add another connection for a different project. Use **Chat only** initially: all file tools are off. Images
   (JPEG/PNG/GIF/WebP), PDF and plain text attachments may be sent explicitly; with file access, any file (see
   below). Only send material you intend to share with the model.
3. Select **Connect**. Startup initializes the local runtime without a user message and checks the key with
   [List Models](https://platform.claude.com/docs/en/api/models/list). This does not buy a completion, verify
   remaining credit or guarantee a particular model will accept an individual request. **Reconnect** checks again.
   The workspace and model tabs show only information the manager can read.
4. Open the chat. Model and effort are chosen per chat. Responses stream; Stop aborts the current query.
   The SDK stores each thread in the private connection home, and later turns resume that session id. The office's
   own per-account mirror supplies paged scrollback even while offline. Renaming a desk doesn't move it. Terminal
   chats and arbitrary local subagents are not enumerated or attached to the window. There is no shared desktop
   daemon, remote SSH transport, account sign-in flow, or general shell in this integration.

## Sending files

| | Chat only | With file access (read, or read and edit) |
|---|---|---|
| Pictures, PDFs, plain texts | with the message: 12 MB in all, 5 MB for each picture, 250 KB for each text | the same; what is larger goes into the files folder |
| Everything else: archives, office documents, sound, video | refused before anything is sent, with the reason | into the files folder |

The files folder belongs to the connection (`agent-data/claude-code/<connection id>/files`). Nothing is ever put into the
project. Claude Code reads a file there with its Read tool, after you approve it. That tool opens texts, pictures, PDFs and
notebooks. It cannot open archives, office documents, sound or video: for those Claude Code needs commands, and this
connection has none. Claude is told so with the message and says it in its answer.

**Why no commands.** A command would run with the office's own rights, next to its database and keys. Claude Code's
own sandbox could hold it back, but it does not start in a standard container, nor on an Ubuntu that restricts user
namespaces, without a change to the security settings of the system. For work with commands use Codex, OpenCode or
Antigravity: each runs with its own program and account.

## Files and isolation

**Ask before reading** offers Read, Glob and Grep. **Ask before reading or editing** also offers Edit and Write.
Select a dedicated project directory, absolute in the server's filesystem, or leave it blank for a private workspace.
Do not use the office directory, unrelated user data, a credentials folder or a project with untrusted symlinks.
Treat visible project contents, including project metadata and instructions, as context that can reach the model.
Use separate filesystem permissions and a dedicated, minimally mounted runtime for sensitive or untrusted projects.
Path checks and tool approvals are not an operating-system sandbox.

The SDK uses an explicit environment and tool list, no user/project setting sources, no imported MCP servers and no
slash commands. A blocking PreToolUse hook checks paths and asks for confirmation even for normal reads.
The [SDK permission callback](https://code.claude.com/docs/en/agent-sdk/permissions) accepts the original request
once or denies it. It rechecks the path after approval. No persistent approvals are issued. Timeout (three minutes),
oversized requests that cannot fit the approval preview, invalid paths and unlisted tools are denied. Stopping a turn,
disabling or removing the connection cancels outstanding decisions. Approving a read lets the model see its result.

Private homes and local workspace files are in `agent-data/claude-code/<connection id>/` under the provider
layer's data directory. Protect them along with the office database and backups. Disconnecting, deleting the desk,
or deleting an office chat is not an instruction to erase project files or purge the SDK's separate local history.
Never reuse a connection for a different tenant or project. **Built into the office → Claude Code (Legacy CLI)**
continues to manage only the previous CLI integration. No automatic migration, reassignment or credential copying.

## Offline verification

From the repository root, with normal office dependencies installed:

- `node --test tests/test_pl_claude_units.mjs`: registration, denied credentials, missing runtime, path scope,
  model options, attachments, approval cancellation, error handling and event normalization.
- `node --test tests/test_pl_claude_sdk.mjs`: real pinned SDK and CLI against a **loopback test double**, no vendor
  account. Skips when the optional SDK is absent. Verifies the helper, API routes, manager gate, two desks, resume
  after restart, pagination, streaming, allow/deny file operations, Stop, access change and removal. The API endpoint
  override exists only in the disposable test adapter, never in the office form or production adapter.
- `node tests/test_pl_claude_ui.mjs` with `PLAYWRIGHT_CORE_PATH` and `CHROME_PATH` set if needed: intercepted desktop
  and mobile UI, both legacy and new entries, missing-install screen, masked secret, tabs and chat handoff.
- `python3 -m pytest tests/test_pl_roster.py tests/test_pl_host.py`: legacy/native desk separation and registration
  through the office proxy. Run with disposable office data and no configured accounts.

Review Anthropic's [SDK terms and authentication guidance](https://code.claude.com/docs/en/agent-sdk/overview)
before distributing or hosting this optional integration. No license or bundled provider program is modified.
