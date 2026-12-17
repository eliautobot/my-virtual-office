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
agents on the connection after team changes. Paused agents are not resumed.

**One native conversation per agent and board user.** Choose **Chats** to open
the existing Paperclip Agent Chat. The first message creates it only if needed.
This is not a new task, a private sandbox, or the board's general AI helper.
All MVO connection managers use the same board identity. Other clients and
authorized participants can interact with that conversation. Sending can
wake an agent and incur charges. Reset and cancellation stay in Paperclip.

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
