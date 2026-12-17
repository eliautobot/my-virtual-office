# Paperclip

Choose **Agent Providers → Add provider → Paperclip**. Enter the board's server
origin (without /api or a company path), an authenticated **board operator API
key** and the company's UUID. Use a company-scoped key wherever possible. It
needs access to the company, agents and board chats, comments and the relevant
run telemetry. Files also require attachment reads and writes. Agent API keys,
temporary heartbeat tokens and implicit local sign-in are not board keys.

Use an administrator-owned installation connection for private servers, or a
public HTTPS endpoint. Optional: enter an agent UUID to add only that desk.
The connection checks the caller and lists the team and chats without creating
anything. The **Team** tab shows roles, status and reporting lines. Re-list
agents on the connection after team changes. Opening a desk does not resume a paused agent.
MVO rechecks the team's native lifecycle and blocks sends to held or
not-yet-ready agents before posting to the board.

**One native conversation per agent and board user.** Choose **Chats** to open
the existing Paperclip Agent Chat. The first message creates it only if needed.
This is not a new task, a private sandbox, or the board's general AI helper.
All MVO connection managers use the same board identity. Other clients and
authorized participants can interact with that conversation. Sending can
wake an agent and incur charges. Reset stays in Paperclip.

**Live drafts and Stop.** When the active run matches the board, agent, chat
and wake comment, MVO follows the runner's
[conversation events](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/services/heartbeat/conversation-events.ts)
with a sequence cursor. Only assistant reply items can contribute text.
Tool output, log snippets, reasoning and progress items never supply reply
text. A completed item can revise a draft. An early agent comment linked to
this run can also be previewed before the run finishes. A draft is labeled,
not read aloud or accepted as the saved answer. A successful matching run
and its persisted board comment determine the final answer. A failed or
stopped run does not promote draft text to a reply.

This is incremental display, not a promise of token-by-token output. Runs
without reply events or telemetry access can show status or tool categories
and then the final comment. MVO does not simulate typing. The office samples
the company's live runs (up to 50 queued or running, normally every 15
seconds), restricted to visible desks. Short jobs can fall between samples;
a missing telemetry permission does not prevent ordinary chat.

If a run fails between live polls, MVO also checks the issue's current execution
and verifies the agent, company, issue and exact chat message before reporting
a terminal failure. This extra lookup never authorizes a cancellation.

Chat **Stop** looks for exactly one active run for that agent on the same
issue, with a matching board comment and no intervening user message. Only
that run can be cancelled. If the work is queued but not yet linked, merged,
or ambiguous, check the board rather than stopping another user's work. A
cancel request alone is not success: the office verifies the cancelled state.
Existing side effects and comments are not rolled back.

### Chat and management

**Chat and history** is the default, including existing connections. To
manage the board, edit the connection and explicitly select **Chat and
management**. Grant this only to trusted managers. Native company permissions
still apply. Management changes use the board operator's identity, require
confirmation, and are audited by operation rather than by payload.

- **Runs:** inspect the latest 25 accessible runs of the chosen agent and
  stop a selected, verified run, including work from outside the office.
- **Tasks:** list up to 50 assigned board tasks, add a backlog task, and
  start a backlog task when the server provides its assignment/status
  version. Starting it can wake the agent.
- **Agent settings:** edit name, job title, role and the agent-wide model
  from its adapter catalog. Saves require the current configuration revision
  and a verified readback. This is not a per-chat override. **Pause** cancels
  all work on the agent. **Resume** can restart scheduled work.
- **Budget:** inspect the monthly UTC billed-cents policy and recorded spend.
  Set a positive amount, warning threshold, notifications and hard-stop
  behavior. A change can stop or resume work immediately. Company/project
  policies, unpriced usage and removing limits stay on the board. Turning
  off the hard stop allows costs above the amount.
- **In-chat runtime requests:** for eligible instance administrators, a
  fully described command, permission or file request can be allowed once
  or denied. MVO checks the operator, active run, conversation and request
  again before submitting. The [native response route](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/server/src/routes/agents.ts#L7515-L7707)
  only acknowledges queuing. MVO requires a matching recorded resolution
  for that run, turn, item, request, kind and action. It does not attribute
  that event to an operator when the event omits actor identity. A timeout
  is **not confirmed**, never permission to resubmit. Check the board.
  Sensitive, redacted, unsupported or ambiguous requests stay in Paperclip.
- **Board approvals:** page through the selected agent's requests and history
  by status, 20 per page. For reviewable text requests and CEO strategies,
  approve, reject, request revision or withdraw where available. Decisions
  may wake tasks. MVO verifies the saved status, identity, payload, operator
  and note. Privileged hires and opaque actions open on the verified board
  when its company link is available. For an unambiguous, fully priced,
  paused monthly agent incident, keep it paused or explicitly raise the
  amount in cents and resume. MVO verifies the incident, approval and policy.
  Wider or unclear incidents stay on the board. Avoid simultaneous edits:
  these endpoints do not provide atomic expected revisions.
- **Instructions:** edit a managed, versioned Markdown entry (up to 100,000
  characters). Saves include its base revision. External paths and legacy
  or unversioned files are never written here.
- **Add agent:** available on unpinned company connections. MVO reads the
  company's adapter catalog and checks again before submitting a hire. Only
  enabled, loaded, built-in local adapters with a supported default runner
  are offered. Paperclip's native hire route applies company approval policy.
  MVO checks the new record and distinguishes a pending hire from a completed
  creation. Review pending hires, provision credentials or custom runners,
  and set permissions on the board. An available adapter does not guarantee
  its credentials or runtime are configured.

MVO verifies the saved comment and its unique request ID. A saved message
does not mean the agent replied. The office checks for a matching agent
comment and a successful run tied to that message. It does not turn an
acknowledgement into an answer. If a different user message intervenes,
the API denies access to run details, or a reply cannot be verified within
15 minutes, check Paperclip before resending. History shows the board user
and selected agent from the latest 200 comments, not internal run data.

Up to ten original nonempty files under 10 MiB each are sent by multipart
upload. MVO verifies size, SHA-256, uploader, chat and the final comment
binding. A failure can leave an uploaded file in Paperclip. The office does
not retry ambiguous writes or delete remote data. Server limits may be lower.

Protocol target: [Paperclip v2026.1214.0](https://github.com/paperclipai/paperclip/releases/tag/v2026.1214.0)
[board authentication](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/docs/api/authentication.md)
and [Agent Chat](https://github.com/paperclipai/paperclip/blob/v2026.1214.0/ui/src/api/agentChats.ts).
Tests: tests/test_pl_paperclip_*.mjs. The office integration runs against a
loopback API double. Set PAPERCLIP_TEST_SHARED to the installed @paperclipai/shared
entry file to check sent bodies with the version-matched official validators.
