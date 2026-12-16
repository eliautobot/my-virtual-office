# OpenClaw Provider

Open **Agent Providers → OpenClaw** or visit `/?agent-providers=openclaw` on your office.
The office server's provider layer maintains a Gateway WebSocket client for the connection.
The browser uses office endpoints, not a direct gateway tunnel. A local home folder can help
with discovery; the connected gateway is the source of truth for native chats and settings.

See [Connect your OpenClaw](../README.md#connect-your-openclaw) for installation and pairing.

## The connection

Choose the intended provider connection before making a change. **Connection** is where
you edit and test the link, reconnect and list agents. **Overview** reports the negotiated
protocol, version, granted scopes and gateway health when available. On smaller screens,
use the section selector beside the connection name.

| Field | What to enter |
|---|---|
| Gateway address | `ws://127.0.0.1:18789` by default. From another machine use its address (`wss://` through a secure proxy). |
| Sign in | Use the gateway token or password. A paired device can use its own issued credential. Do not paste credentials into chat. |
| Access | Full (chat and settings) or Chat only. |

## Provider pages

- **Activity:** Sessions has agent, text, pin, project and archive filters and pagination. Open resolves the
  exact native key, even outside the recent list. Restore archived chats here. Under Details,
  supported sessions can show workspace files, change summaries, background processes,
  conversation branches and a read-only GitHub readiness summary. Readiness does not
  authorize publication or establish that checks passed. Runtime offers per-session
  usage display and, when advertised by the model, fast mode and context window choices.
- **Organize:** under Sessions → Details, snooze an eligible chat for an hour, four hours,
  a day or a week, or wake it early. This does not schedule a message. Under **Branches**,
  review the current and alternate conversation histories. Switching is not a Git operation.
  It can cancel queued messages. Reopen the chat to load the new history.
- **Projects:** Full managers can register a trusted Git checkout with a commit by entering its
  absolute folder path on the gateway. OpenClaw registers the repository root. Renaming a
  project changes its display name for everyone, not the folder name. Registry roots and
  remote URLs are not returned to the browser. For a new project conversation, use the chat picker.
- **Move to project:** in Sessions → Details an idle general-workspace chat can move once.
  Choose the default branch, or a matching checkout offered by OpenClaw to copy its commit
  and unsaved work. Review local changes first: files are copied as they exist at move time,
  even when the count has not changed. Project setup scripts may run. Original files stay put.
  A running terminal, child or background work can prevent the move. No agent turn is sent.
  MVO checks identity before the request and verifies the result afterward. The gateway does
  not accept a revision precondition on moves or branch switches. If verification fails,
  check OpenClaw before trying again.
- **GitHub:** look up the latest shared publication receipt, or check an exact request ID.
  A receipt can link to a matching GitHub PR. This does not publish changes, refresh credentials,
  establish current PR state or retry an earlier request.
- **Files:** browse folders or search file names in the selected session workspace, not
  the list of recently touched files. Full-access connection managers can preview ordinary
  text files and preview or download PNG, JPEG, GIF, WebP and AVIF images up to 256 KiB.
  Images are read-only. Hidden or protected paths are omitted. For an existing
  writable file, use **Edit text → Review & save**. The office checks the session, source
  and file hash, then verifies the saved bytes. A conflict keeps the draft. Copy your
  edits before reloading. Historical, mixed-line-ending and unverifiable files are read-only.
- **Processes:** a separate Stop request targets the selected running process instance
  only. Refresh to confirm it ended. This is not the button for stopping an agent reply.
- **Maintenance:** view recent stability metrics, backup outcomes and update runs. Reports
  omit backup paths, raw diagnostic events and update payloads. No maintenance runs here.
- **Approvals:** command and plugin requests are separate from policy and recent decisions.
  If a policy read is refused, pending requests still load. **Cron jobs** shows the scheduler,
  jobs and the last 20 runs per job; manage job creation in the office's Automations page.
  **Usage** shows reported provider limits and a 30-day estimate, not a billing statement.
- **Configure:** agents, models, tools and plugins, and skills. Select an agent before
  inspecting its effective tools. The default model here is not a per-chat override.
- **Profiles:** review gateway display names and effective roles. Full managers can change a
  distinct, visible display name after confirmation. Merged profiles, email addresses and
  linked identities are not shown. Access roles and office accounts do not change.
- **System:** channel status, nodes and device inventory are read-only. **Settings** uses
  the connected gateway's schema and current configuration, not a fixed copy of defaults.
  Search by label or path; use Configured or Changed to narrow the view. Reset removes
  an override; Undo removes that draft change. Protected lists that cannot be edited
  safely stay read-only. Use the native Control UI for those.
- **Review & save:** review the changed paths and restart warnings before confirming.
  The server checks access and recent authentication, then sends a minimal `config.patch`
  tied to the revision read. Conflicts require a reload, not automatic retries. If the save
  was accepted but activation is uncertain, reload after the gateway reconnects and check
  the running revision. Do not send the same patch twice.

## Access levels

The access level decides which gateway scopes the office asks for. Chat only asks for
`operator.read`, `operator.write`, `operator.approvals` and `operator.questions`. Full access adds
`operator.admin`.

**Both levels:** permitted chat actions depend on the account, session and gateway.
Review replay requires a paired reviewer or administrator. A device-less chat connection
can continue chatting without replay. Chat only does not grant configuration access, even
if the gateway has granted the underlying client extra permissions.

**Full access only:**

- The side panel **Browser** tab.
- Writing the agents' workspace files (SOUL, AGENTS and the other profile documents).
- Deleting chats from the drawer (the main chat can never be deleted from here).
- Every change in OpenClaw's menu, and its admin reads (Approvals defaults, grants, system info).
- The office's own OpenClaw writes: cron changes on the Cron jobs page (add, update, remove, run),
  creating, editing and deleting OpenClaw agents, model and key saves on the Models page, skill
  installs and skill workshop actions, and gateway origin changes.

## Chat window

The office starts with the provider's capabilities and uses the gateway's advertised
methods to narrow actions (`/api/chat/can`). A feature's presence is not a permission grant.

- **Approvals:** when an agent asks to run a command, a card shows the command and the choices
  **Allow once**, **Always allow** and **Deny**. Answering in one window settles the card in every
  window; a card answered elsewhere says "Already answered".
- **Questions:** questions from the agent appear as a card with its options (and "Other" when
  allowed). The answer goes back to the agent at once.
- **Model and effort pickers:** above the composer. The model list comes from the gateway (with
  search; models with the same name show their IDs). Thinking levels come from the selected
  model, not a generic list. Gateway history wins over an older local preference.
- **Sessions drawer:** authorized managers can search, rename, pin, archive, fork an entire
  chat with history or open a blank nested chat. Hiding locally is not deleting remotely.
  Native deletion requires Full access, confirmation and a matching gateway result. Main
  chats are protected. Office chat folders organize chats; their notes are not sent as
  OpenClaw project instructions. Refresh to reconcile changes from another client.
- **Fork from here** on a saved user message creates a separate session with the history
  before that input. Check and edit the draft, then send it yourself. Reattach files if
  necessary. This is different from a full-chat fork or a blank nested chat.
- **OpenClaw projects:** in the chat drawer, open Projects, select a registered project
  and choose **New OpenClaw chat**. Full access and recent authentication are required.
  This creates a new session without sending a message, moving an existing chat, or
  transmitting private office folder notes. A stale selection requires a refresh.
- **During work:** an explicit Send later is not silently converted to a normal send.
  Pending native inputs are separate from the office queue. Managers can steer eligible
  inputs, dismiss cancelled ones or stop the identified active turn. If a run changed,
  refresh instead of retrying against a different run.
- **Context meter:** how full the chat's context is.
- **Task progress card:** OpenClaw's own task card stays in the progress panel above the chat.
- **Media:** pictures, audio and video the agent sends show inline (pictures up to 25 MB, audio and
  video up to 40 MB); other files become a card with Open and Download.

### Sending files

MVO prefers native OpenClaw chat attachments, including non-image files such as ZIPs.
The Gateway's file, image and total encoded message budgets are distinct from the
[Library's storage rules](CHAT_ATTACHMENTS.md). A large file or an empty file may
require a private workspace copy instead.

For a copy, the sender must manage a **Full** connection with operator admin scope.
Both services must already see the same standard agent workspace. MVO checks the
Gateway's upload policy, agent and session identity, writable state, and workspace
mapping. It verifies a random marker through the selected session, streams the
original, checks the copy, then rechecks the session before submitting a reference.
This does not change Gateway settings or create mounts. Disabled uploads, unverified
roots, read-only sessions, separate projects, worktrees and remote device folders do
not get this fallback. A provider refusal or timeout never triggers a second send.

## Side panel

- **Tasks:** the agent's tasks and subagents, for this chat or all chats of the agent, with Stop.
- **Browser** (Full access): the agents' browser through the gateway. Tabs, an address bar with
  back, forward and reload, clicks, typing and scrolling. The picture is a frame polled about once a
  second while the tab is shown (tab state every 5 seconds); there is no live video stream in this
  release. Local addresses are refused before any call ("OpenClaw's gateway does not open local
  addresses."). The gateway saves each frame as a file on its own machine; the office reads it only
  from OpenClaw's media folder, so when the container cannot see that folder the tab says "The
  gateway's picture of this tab is not reachable from the office."
- **Files:** the agent's workspace files and documents, read at both levels; saving needs Full
  access.

## Compatibility

The legacy direct browser transport was removed in 0.15. Gateway, node and agent features
vary by installation. Use OpenClaw directly for cloning or removing projects, publishing, gateway updates, backup
recovery and identity or permission administration. The connected file write protocol is
text-only. Use a separate editor for binary files.
