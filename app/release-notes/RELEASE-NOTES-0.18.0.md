# My Virtual Office v0.18.0

MausBot joins the office. This release also brings more of OpenClaw into the chat window and removes the default 25 MiB per-file limit from the MVO Library.

## [MausBot](https://github.com/eliautobot/my-virtual-office/blob/v0.18.0/docs/MAUSBOT_PROVIDER.md)

Open **Agent Providers → Add provider → MausBot**. Pair once with a direct server link or address and one-time device code. Your bots appear at their desks, and you can pick up existing tasks without moving them out of MausBot.

- Stream replies, send files, choose models and thinking levels, answer questions and review approvals.
- Follow bot renames and activity. With management access, edit bots, message shared channels and manage routines.
- Choose **Chat only** or **Chat and management**. The paired device's permissions still apply. Phone-only QR invites and relay sign-ins are not supported.

Thanks to the community for requesting this in [discussion #19](https://github.com/eliautobot/my-virtual-office/discussions/19).

## [OpenClaw](https://github.com/eliautobot/my-virtual-office/blob/v0.18.0/docs/OPENCLAW_PROVIDER.md)

- Search settings from the connected Gateway, filter by configured or changed values, undo edits and review changes and restart warnings before saving.
- Find, pin, archive and fork chats. Use **Fork from here** to try a different message without changing the original conversation.
- Start chats in registered projects, switch branches where supported, browse workspace files, preview images and check GitHub publication status.
- Review approvals, manage pending inputs and stop a specific turn. Available controls depend on Gateway support and your access level. Publishing stays in OpenClaw.

## [Chat attachments](https://github.com/eliautobot/my-virtual-office/blob/v0.18.0/docs/CHAT_ATTACHMENTS.md)

Drop a ZIP, a 3D model or a file without an extension into chat. MVO keeps the original bytes, splits large uploads into chunks and lets you track progress, cancel or retry.

**In MVO** means the file is in your Library. **Provider accepted** means the provider confirmed the handoff. When a file cannot go directly, supported connections can use a verified workspace copy. Deleting from the Library does not remove provider copies. The default 2 GiB account quota, available disk space and each provider's own limits still apply.

## [Upgrading](https://github.com/eliautobot/my-virtual-office/blob/v0.18.0/docs/UPDATING.md)

Back up your office data first. For a standard Docker Compose installation:

```bash
git pull
docker compose pull virtual-office
docker compose up -d virtual-office
```

To pin this release, set `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.18.0` before updating. Refresh the browser after the update. To roll back, follow the backup and restore guide using the previous image tag `0.17.1`.
