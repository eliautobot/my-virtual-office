# My Virtual Office v0.15.1

0.15.1 is a small update to [0.15.0](https://github.com/eliautobot/my-virtual-office/blob/main/docs/RELEASE-NOTES-0.15.0.md),
the Apps and native Codex release.

## Fix

### 📻 Host-Caster stays clear of the mini-map ([Apps](https://github.com/eliautobot/my-virtual-office/blob/main/docs/APPS.md))

The Host-Caster icon and the mini-map both live in the office's top-left corner, and the icon covered the map. While
the mini-map is on (the map button) and showing, the icon now sits just under it, and it glides back to the corner
when the map hides. On phones and desktops alike.

## Before you upgrade

Nothing to do: 0.15.1 reads and writes the same data folder as 0.15.0, with no settings to change.

- **Docker image.** `ghcr.io/eliautobot/my-virtual-office:latest` moves to 0.15.1. To pin this release use the tag
  `0.15.1` (or `0.15`). Built for x86_64 (amd64) and arm64.
- **Coming from 0.14.x or older?** Read the [0.15.0 release notes](https://github.com/eliautobot/my-virtual-office/blob/main/docs/RELEASE-NOTES-0.15.0.md)
  first: Codex now connects through Agent Providers (add a Codex connection once after updating).

## Tests

`tests/apps/browser.mjs` checks the icon's place with the mini-map on and off.

## Upgrading

Back up the data folder, then pull and restart:

```bash
git pull
docker compose pull virtual-office
docker compose up -d virtual-office
```

Rolling back to 0.15.0 is the reverse (`VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.15.0`). See
[Updating](https://github.com/eliautobot/my-virtual-office/blob/main/docs/UPDATING.md).
