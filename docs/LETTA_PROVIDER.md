# Letta

Choose **Agent Providers → Add provider → Letta**. Use the default Letta Cloud
origin or the origin of a secured self-hosted server, not a /v1 URL. Enter its
API key. For a private server an administrator must use **This installation**.
The key stays on the office server. Changing the origin requires re-entry.

Specify an existing **agent-…** ID for one desk. Otherwise MVO lists agents
visible to the key (up to 500; use the ID field for larger deployments).
Only connection managers may work with these desks. Create and edit the agents
in Letta, then list agents again in MVO.

- **Agents** shows the connected assistants and their models. Open **Model & tools**
  to inspect one agent’s type, model, context window, output limit, temperature
  and up to 100 attached tool names, where reported. This read-only view does
  not expose tool code, arguments, environment variables or system prompts.
- **Conversations** lists up to 100 recent named conversations for the selected
  agent. A new chat creates its own conversation on the first send; agent-level
  memory is still shared. MVO verifies the conversation belongs to that desk
  before reading or sending. The old agent-direct “default” thread is separate.
  Removing a chat in the office does not delete it on Letta.
- **Memory** shows metadata for up to 100 core blocks: label, description,
  usage, limit and read-only state. It does not display or edit block contents.
- Chat uses native streamed responses, public assistant text, tool activity and
  usage where provided. History reads the latest 100 native messages, filtering
  out hidden reasoning and tool payloads. Tool approvals stay in Letta. There
  is no Stop button because cancelling the whole conversation could interrupt
  another client. Rate limits from either Letta or its model provider are
  reported without automatic retries. If a reply is interrupted or rate-limited,
  check the conversation in Letta before resending.
- Native image input supports up to four original PNG, JPEG or WebP images,
  8 MiB total per turn. The model must support images. A receipt means the
  provider finished the turn with that payload, not that the model could see it.
  Other files are not silently converted or uploaded to long-term memory.

Requires the [Letta Agents](https://docs.letta.com/api/resources/agents) and
[Conversations](https://docs.letta.com/api/resources/conversations) v1 APIs.
Tests: tests/test_pl_letta_*.mjs. The office test uses an isolated API double.
