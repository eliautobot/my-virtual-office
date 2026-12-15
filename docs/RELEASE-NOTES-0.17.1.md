# My Virtual Office v0.17.1

## Long replies in chat

A reply could look complete while streaming, then end halfway through a table after you reopened the chat.
The office now keeps the full text across live updates, reconnects and saved history, regardless of which model you use.

- Long messages travel in smaller pieces without splitting emoji or losing text. History pages break between messages.
- When a provider marks a message as a preview, the office requests the original where supported. Reopen an affected chat to recover a reply the provider still has.
- If the original is unavailable, or the provider reports an output limit, the office shows a notice separately from the answer. Copy gives you the message, not the notice.

This update cannot recreate text a model never generated or a provider no longer has.

## Radio Studio

The lights and turntables now keep working during the lead-in before a song's first beat.

## [Upgrading](https://github.com/eliautobot/my-virtual-office/blob/v0.17.1/docs/UPDATING.md)

[Back up your office data first](https://github.com/eliautobot/my-virtual-office/blob/v0.17.1/docs/UPDATING.md).
For a standard Docker Compose installation:

```bash
git pull
docker compose pull virtual-office
docker compose up -d virtual-office
```

The image is available for amd64 and arm64. To pin this release use
`VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.17.1`. Refresh your browser after updating.
To roll back, use the previous image tag `0.17.0` and follow the backup and restore guide.
