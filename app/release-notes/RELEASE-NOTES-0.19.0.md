# My Virtual Office v0.19.0

Connect four more agent platforms from **Agent Providers → Add provider**. Each connection uses the platform’s own API, chat history and permissions. You don’t need to change your existing desks.

## [nanobot](https://github.com/eliautobot/my-virtual-office/blob/v0.19.0/docs/NANOBOT_PROVIDER.md)

Connect a WebUI gateway to stream replies, see tool activity, send supported files, select a saved model and stop a turn. Choose **Chat and management** to manage skills and chats, inspect runtime defaults and see the model fallback order. Gateway configuration stays in nanobot.

## [Agent Zero](https://github.com/eliautobot/my-virtual-office/blob/v0.19.0/docs/AGENT_ZERO_PROVIDER.md)

Choose a profile, project and chat lifetime. Resume an existing chat by context ID. If the first reply is lost, the office blocks further sends in that draft rather than silently starting a second conversation. Check Agent Zero before opening the original context or starting a new chat.

File confirmation now accounts for Agent Zero shortening long messages in its log. The office sends up to 24 MiB of attachments per message.

## [Letta](https://github.com/eliautobot/my-virtual-office/blob/v0.19.0/docs/LETTA_PROVIDER.md)

Connect one agent or the agents visible to a project key. Continue separate conversations, stream replies, send images and inspect model settings, attached tools and memory metadata. Rate limits and interrupted responses have distinct guidance. Memory edits and approvals stay in Letta.

## [Paperclip](https://github.com/eliautobot/my-virtual-office/blob/v0.19.0/docs/PAPERCLIP_PROVIDER.md)

Connect a company with a board operator key. Browse the team and use the board user’s existing conversation with each agent. Managers share that identity. The office checks the saved comment, file links and matching agent run before treating a reply as complete. Sending can wake the agent and incur costs.

## Connection checks and files

- Test access without sending a chat. Reconnect checks authentication and agent discovery for the four new providers. It asks you to wait if an agent is still replying.
- These desks are for connection managers. Private servers require an administrator and **This installation**. Use a server address reachable from the office.
- [File support](https://github.com/eliautobot/my-virtual-office/blob/v0.19.0/docs/CHAT_ATTACHMENTS.md) depends on the provider. The Library can store files a provider will not accept. An unconfirmed send is not automatically repeated.

## [Upgrading](https://github.com/eliautobot/my-virtual-office/blob/v0.19.0/docs/UPDATING.md)

Back up your office data first. For a standard Docker Compose installation:

```bash
git pull
docker compose pull virtual-office
docker compose up -d virtual-office
```

Refresh your browser after the update. To pin this release, use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.19.0`. For rollback, follow the restore guide with your backup and the previous image tag `0.18.0`.
