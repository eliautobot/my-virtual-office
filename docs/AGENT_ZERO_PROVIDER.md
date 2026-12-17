# Agent Zero

In **Agent Providers → Add provider → Agent Zero**, enter the address you use to
open Agent Zero (no path) and its **External Services** API key, not a model key.
Use HTTPS for public servers. For a trusted private server an administrator must
choose **This installation**. The address must be reachable from the office server;
localhost inside a container is not your computer. Changing addresses requires a
new key entry. Only connection managers can use this desk.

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
- No fabricated streaming or Stop. The native message call waits for the reply.
  The termination endpoint deletes data, so MVO never calls it. Removing a chat
  here is local only. Remote retention is controlled by Agent Zero.

Protocol target: [Agent Zero v2.16](https://github.com/agent0ai/agent-zero/tree/v2.16).
The [route registration](https://github.com/agent0ai/agent-zero/blob/v2.16/helpers/api.py)
mounts the external handlers under /api: MVO uses POST /api/api_log_get and
/api/api_message with X-API-KEY. It does not sign into the browser UI or use a
generic model API. Test coverage: tests/test_pl_a0_*.mjs and tests/test_pl_remote.mjs.
