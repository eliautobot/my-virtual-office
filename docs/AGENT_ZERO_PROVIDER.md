# Agent Zero

In **Agent Providers → Add provider → Agent Zero**, enter the address you use to
open Agent Zero (no path) and its **External Services** API key, not a model key.
Use HTTPS for public servers. For a trusted private server an administrator must
choose **This installation**. The address must be reachable from the office server;
localhost inside a container is not your computer. Changing addresses requires a
new key entry. Only connection managers can use this desk.

## Standard external API (default)

**Connect** checks the authenticated log API without creating a chat. One connection
adds one assistant. Use a separate connection to keep another profile or project
on a separate desk. The optional profile and project are existing names in Agent
Zero, applied on the first turn only. Each send sets the server's chat lifetime
(24 hours by default, editable between 1 and 8760 hours), including resumed chats.
Don't use a short lifetime on a conversation you need to keep.

- Start a chat in MVO. Agent Zero returns its context ID with the finished reply.
  MVO saves it for later turns. A network interruption may leave work running
  remotely. If the first reply is lost before the ID arrives, MVO blocks further
  sends in that draft, even after restart. Check Agent Zero first. Under **Agent
  Providers → Agent Zero → Contexts**, open the original context ID to continue
  the conversation, or use **New chat** at the desk to deliberately start a
  separate one. MVO never retries the original message automatically. A clear
  rejection (such as an invalid API key) can be corrected in the same draft.
- **Contexts** looks up a specific native ID, shows recent activity types and lets
  you open that exact context. The external API cannot list all contexts. MVO
  remembers its own chats; the provider history reads the most recent 1000 log
  entries, excluding tool payloads, internal thoughts and subordinate responses.
- Attachments are sent as original bytes encoded in the provider's JSON format.
  The office uses unique safe filenames. The combined raw limit is **24 MiB per
  message** to bound memory while encoding. The server may impose a lower limit.
  MVO checks the returned context's user log for every submitted name before
  showing a receipt. For messages over 15,000 characters, it recognizes Agent
  Zero's exact shortened log entry and checks the unique upload names. This
  confirms acceptance, not that the model understood
  the file. Check the native chat if the receipt is missing.
- The standard message call waits for the completed reply. **Existing contexts**
  can show live updates when Agent Zero updates the public response log. MVO
  matches the user log entry immediately after the captured offset in the same
  log and falls back to the final response if that evidence is missing. Numbered
  native log rows are ordered by their row IDs, not by the update journal.
  A new context cannot be monitored before its ID arrives in standard mode.
- Standard mode never offers Stop. The termination endpoint deletes data, so MVO
  never calls it. Removing a local chat does not erase its native context.

## Enhanced controls (optional, Agent Zero v2.16)

For a **trusted, single-operator Agent Zero installation** only. Installing the
extension makes the External Services key an operator credential with access to
**all user chats on this server**, including chats not started by MVO. Connection
defaults do not provide access isolation. Don't enable it on a shared instance
where a key holder or MVO connection manager should not have that access.
The extension does not need browser credentials or session cookies.

1. The Agent Zero operator reviews [mvo.py](../integrations/agent-zero/mvo.py)
   and installs it as `usr/api/mvo.py` in the persistent Agent Zero user tree,
   not in MVO or a container's writable layer. Do not overwrite an existing
   handler. Follow the installation's normal API-reload procedure if necessary.
2. In **Agent Providers → Agent Zero → Connection**, select **Enhanced** under
   **Agent Zero controls**. Connect or use **Test connection** on an existing
   connection. This checks the key, extension protocol, required runtime helpers,
   profile and project without starting a conversation. It cannot validate model
   credentials, filesystem access or the task lifecycle without a real turn.
   A missing or incompatible extension fails the enhanced test; MVO won't
   retry a failed send on another transport.
3. To disable, finish running turns, return to **Standard external API**, remove
   the optional handler from the Agent Zero user tree and reload the API.

### What changes

- **Chat:** the server acknowledges a new context before the answer. MVO reads
  actual public reply snapshots throughout the run, including rewritten text,
  plus tool categories and current activity. No raw tool inputs, private
  reasoning, subordinate replies or session tokens are forwarded to the UI.
  Polling is not token-by-token SSE. A very fast answer may arrive in one piece.
  File limits and lifetime behavior are the same as standard access.
- **Stop** cancels only the specific Agent Zero task future acknowledged for
  that MVO turn. It checks the conversation, message, task identity and a
  random per-turn ticket. Stale, superseded and intervened turns are refused.
  Stopping doesn't undo previous effects or kill detached external processes.
  Tickets are not persisted; after a restart, use Agent Zero for an active turn.
- **Models:** choose a saved Agent Zero model preset from chat or choose the
  configured default to clear the override. This changes the **native chat**,
  not the platform default. Presets may also change vision, utility and embedding
  models. Configure provider credentials and create presets in Agent Zero.
- **Assistant** shows projects, profiles and saved presets. **Contexts** lists
  up to 200 recent user chats. Inspect one to review its model preset, profile,
  project, token usage when available and activity; open it by the exact ID.
  Profile and project changes require confirmation. Changing a project may
  grant access to different files, instructions and tools and can reset the
  profile. Visible, unique chat skills can be activated or deactivated; inherited
  or ambiguous entries are locked. Each write is checked by reading it back.
- **Office presence** samples activity on running user chats, including work
  outside MVO, matching the configured profile and project when provided.
  It does not enumerate internal task or background contexts. Short work
  between samples may not appear. The [v2.16 external API](https://github.com/agent0ai/agent-zero/blob/v2.16/docs/developer/connectivity.md)
  does not expose a general pending approval queue or a decision endpoint.
  The optional extension does not invent one: Stop is not a denial. Use
  Agent Zero for native policy, project creation, server administration,
  credentials and plugin configuration.

The extension is specific to the native v2.16 Python runtime, including
[DeferredTask](https://github.com/agent0ai/agent-zero/blob/v2.16/helpers/defer.py),
[ModelOverride](https://github.com/agent0ai/agent-zero/blob/v2.16/plugins/_model_config/api/model_override.py)
and [chat skills](https://github.com/agent0ai/agent-zero/blob/v2.16/helpers/skills.py).
The v2.16 task object is reused across turns. The extension checks its specific
Python future to refuse a late Stop instead of using context-wide cancellation.
This is an internal runtime contract, not part of the stable External Services API.
Recheck compatibility before upgrading Agent Zero. No server-side installation
is performed when adding or testing a connection.

**Operator verification:** on a disposable chat, confirm a short reply and
follow-up appear once under the same context in Agent Zero. Upload a small
non-sensitive file and check its contents from the agent workspace. Switch
between saved presets and verify the selection in Agent Zero. Stop a longer
reply, confirm the native chat remains available, then send another turn. Never
treat the read-only connection test as evidence that a model can run.

Protocol target: [Agent Zero v2.16](https://github.com/agent0ai/agent-zero/tree/v2.16).
The [route registration](https://github.com/agent0ai/agent-zero/blob/v2.16/helpers/api.py)
mounts the external handlers under /api: MVO uses POST /api/api_log_get and
/api/api_message with X-API-KEY. It does not sign into the browser UI or use a
generic model API. Test coverage: tests/test_pl_a0_*.mjs and tests/test_pl_remote.mjs.
