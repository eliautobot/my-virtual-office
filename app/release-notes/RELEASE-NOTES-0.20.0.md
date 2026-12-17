# My Virtual Office v0.20.0

Follow work as it happens, review requests and manage more of your agents from the office. This release expands the four native connections introduced in v0.19.0. Existing connections keep their access settings.

## [Paperclip](https://github.com/eliautobot/my-virtual-office/blob/v0.20.0/docs/PAPERCLIP_PROVIDER.md)

See live drafts when a runner shares assistant text, or progress when it does not. The saved board reply and matching successful run determine the final answer. Stop targets a verified run. Eligible administrators can review supported runtime requests in chat. A queued decision is not shown as confirmed until the corresponding outcome appears.

Managers can review board requests and their history, request revisions, manage assigned tasks, edit agent-wide models and instructions, and handle supported budgets. Privileged hires and sensitive requests stay on the board.

## [Letta](https://github.com/eliautobot/my-virtual-office/blob/v0.20.0/docs/LETTA_PROVIDER.md)

Choose a model for one message, fork conversations and review tool calls. Managers can recover eligible requests from named conversations, decide per call and set agent-specific approval rules. The office checks the saved decision. Management also includes agent configuration, attached tools and memory blocks. Editing shared memory can affect other agents. On supported servers, Stop applies to the whole conversation.

## [nanobot](https://github.com/eliautobot/my-virtual-office/blob/v0.20.0/docs/NANOBOT_PROVIDER.md)

Inspect subtasks, review interrupted chats and manage supported gateway defaults, model fallbacks and automations. The Approvals tab handles channel sender pairing, not individual tools. Verify the sender before granting ongoing access.

## [Agent Zero](https://github.com/eliautobot/my-virtual-office/blob/v0.20.0/docs/AGENT_ZERO_PROVIDER.md)

Standard connections can show progress on existing chats when the public response log provides it. The optional v2.16 extension adds first-turn reply updates, chat discovery, model presets and turn-specific Stop. Install it only on a trusted, single-operator server: holders of its external API key gain access to all user chats. Standard connections never delete a chat to stop a reply.

## Activity and permissions

Desks use provider activity when available, including supported work started outside the office. If the provider does not identify the task, the office shows general activity. Background checks can miss short jobs.

Choose **Chat and management** only for trusted managers. Available actions depend on the server version, permissions and runner. If a decision is unconfirmed, check the provider before trying again. Approval does not guarantee that the tool succeeded.

## [Upgrading](https://github.com/eliautobot/my-virtual-office/blob/v0.20.0/docs/UPDATING.md)

Back up office data first. For a standard Docker Compose installation:

```bash
git pull
docker compose pull virtual-office
docker compose up -d virtual-office
```

Refresh your browser after updating. To pin this release, use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.20.0`. To roll back, follow the restore guide with your backup and the previous image tag `0.19.0`.
