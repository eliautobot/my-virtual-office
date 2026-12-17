# Letta

Choose **Agent Providers → Add provider → Letta**. Keep the default Letta Cloud
address or use the origin of a secured self-hosted server (no /v1 suffix). Enter
the API key for your Letta project. Private addresses require an administrator
and **This installation**. Changing the origin requires re-entering the key.

An optional **agent-…** ID restricts the connection to one desk. Leave it blank
to discover agents visible to this project key (up to 500). Only connection
managers may use these desks. No changes to Letta are needed to connect.

## Chat and history (default)

- **Agents** lists connected assistants and models. **Model & tools** shows the
  agent type, model, context window, output limit, temperature and attached tool
  names when available. It omits tool code, environment variables and prompts.
- **Conversations** opens named Letta conversations by exact ID. A new chat
  creates its own conversation on first send. Agent-level memory is shared.
  The older agent-direct “default” thread is separate. Removing a chat locally
  does not delete it in Letta. The list shows up to 100 recent
  conversations. History reads up to 100 native entries per page, with older
  pages when Letta supplies stable message IDs. It excludes reasoning and tool payloads.
- **Memory** lists visible core block labels, descriptions, usage and limits;
  the list does not include block contents.
- **Chat** uses streamed assistant text, activity and usage from Letta. The
  composer lists models offered by the connected server. Selecting one sends
  `override_model` with each turn in this MVO chat without rewriting the agent.
  **Letta conversation default** clears that choice. Selecting a different model
  can affect billing and tool or image support.
- Model rate limits and interrupted replies are not retried automatically.
  Check the native conversation before resending. Image input supports four
  PNG, JPEG or WebP originals per turn, 8 MiB total. A receipt means the run
  finished with that payload, not that the model understood it. Other files
  are not uploaded to long-term memory.
- When the Runs API is available the office periodically checks active work,
  including work started elsewhere. A short run can finish between samples.
  The activity indicator does not import another client's messages or logs.

## Chat and management (opt in under Connection)

This extends the manager's access to private content and remote settings.
Use a scoped project key. Settings changes are reviewed before sending. MVO
rechecks the selected record and reads it back after an edit. Letta does not
provide atomic version checks here: avoid editing the same field in two clients
at once. If confirmation fails, refresh before retrying.

- **Agents → Create agent** uses offered model and embedding handles. Only
  available on a connection that is not restricted to a specific agent.
- **Edit agent** changes the name, description, system prompt and default model.
  For models that report them, edit temperature, output tokens, parallel calls
  and strict schemas. Save a model change before editing its generation settings.
- **Manage tools** attaches and detaches existing project tools. Review code
  in Letta first. The lists are bounded to 100 entries each. If the assigned
  list may be incomplete, attach is withheld.
- **Memory → View or edit contents** explicitly opens a core block. Changing it
  may affect other agents sharing that block. Hidden blocks are excluded and
  read-only blocks are not edited. Use Letta for unusual block labels or very
  large values.
- **Conversations → Edit** changes the native summary or conversation model.
  Where returned by Letta, you can also archive or restore a conversation
  and adjust its context window limit. Restore before sending new messages.
  The composer override takes precedence. **Fork** creates a new conversation
  using the provider's in-context messages, not an independent agent.
- **Runs** shows the latest 100 runs, including background jobs. Open the
  matching named conversation or request a stop. **Stop** in chat and in Runs
  cancels **all active runs in the selected conversation**, including other
  clients. It requires explicit confirmation, run tracking and Redis on Letta.
  A missing, partial or failed cancellation receipt is not reported as success.
  Closing the office or losing a connection never triggers remote cancellation.
- **Tool approvals in chat** offer one allow-once or deny decision for
  the displayed set of calls. No approval is sent automatically.
- **Conversations → Check approval** or **Runs → Review approval** reads
  the latest request in that named conversation. Use this after an office
  restart or for a request opened by another client. An active MVO chat
  keeps its own controls. Pick Allow once or Deny **for each call** and
  review the choices. A decision can execute tools and resume the agent.
  A default (agent-direct) chat, archived chat, possibly sensitive, malformed,
  oversized or ambiguous request must be handled in Letta. MVO does not
  execute Letta client tools or install custom tool source.
- Both paths recheck the persisted message and arguments before sending,
  then require a recorded approval response matching the reviewed request,
  call IDs and decisions. A reply, a tool event or an HTTP success alone
  is not confirmation. A confirmed decision does not prove tool success.
  If the receipt is missing or delayed, check Letta before acting again.
  MVO never retries the write automatically. Avoid concurrent decisions:
  the provider does not expose an atomic preview-and-submit operation.
- **Manage tools → Require approval** adds a human-review rule for that
  agent and tool across all conversations. Removing it may let the agent run
  the tool without asking. The control requires an unambiguous attached name
  and agent-specific tool rules returned by the API, not a project default.
  Changes use [Letta's approval rules](https://docs.letta.com/v1-sdk/tools/human-in-the-loop/)
  and are checked against the saved agent.

Requires compatible [Letta Agents](https://docs.letta.com/api/resources/agents),
[Conversations](https://docs.letta.com/api/resources/conversations/subresources/messages/methods/create)
and [cancellation](https://docs.letta.com/api/resources/conversations/methods/cancel)
v1 APIs. Features depend on available endpoints and project permissions.
See tests/test_pl_letta_*.mjs. The office and browser tests use isolated API
doubles, not a live Letta account.
