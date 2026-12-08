# My Virtual Office v0.16.1

0.16.1 adds Host-Caster volume controls and makes every office window easier to move and resize, by mouse and by
touch. It is a small update to [0.16.0](https://github.com/eliautobot/my-virtual-office/blob/main/docs/RELEASE-NOTES-0.16.0.md),
the Radio Studio release.

## New

### 🔊 Host-Caster's volume, where you need it ([Apps](https://github.com/eliautobot/my-virtual-office/blob/main/docs/APPS.md))

- **Settings > Sound > Host-Caster:** a slider for how loud Host-Caster is in the office (its music and its hosts),
  beside the other sounds. General volume and **Mute all office audio** apply to it too, and its dip while an agent
  talks applies on top. Shown while Host-Caster is in the office; kept per browser.
- **On the Host-Caster window itself:** the same control as a slim bar just outside the window (below it, or beside or
  above it near the edge of the screen), so you don't have to open Settings. It fades in when you point at, touch or
  move the window and fades out a few seconds after; the speaker mutes and brings back the last level; arrow keys
  work. On a phone, where the window fills the screen, a speaker button in its title bar opens it. Both controls are the
  same setting and follow each other live.

### 🪟 Windows that are easy to move and resize ([Windows](https://github.com/eliautobot/my-virtual-office/blob/main/docs/WINDOWS.md))

Every office window that moves (Host-Caster, the chat windows, SMS, the Agent Browser, the Agent PC and the agent
workspace) now moves and resizes the same way, with much larger grab areas:

| | Mouse | Touch |
|---|---|---|
| Edges | 11 px (most of it just outside the border) | 24 px |
| Corners | 20 px | 42 px |

The grab areas sit mostly outside the window's border, so they don't take clicks from what is inside; a finger drag
never scrolls the page; the right cursor stays for the whole drag; Escape (or a cancelled touch) puts the window back.
Windows whose handles were cut off (Host-Caster, the Agent Browser, the Agent PC) can be resized again.

## Changes and fixes

- A docked office chat window resized from an edge now becomes a floating window from where it is (before, its right
  edge grew it the wrong way and its bottom edge did nothing).
- A moved office chat window now fades out like the extra chat windows when put away.
- The closed SMS panel no longer has invisible grab areas over the toolbar near the Chat button.
- On a phone held sideways, the Agent PC (full screen there) is no longer moved or resized by accident.

## Before you upgrade

Nothing to do: 0.16.1 reads and writes the same data folder as 0.16.0.

- **Docker image.** `ghcr.io/eliautobot/my-virtual-office:latest` moves to 0.16.1. To pin this release use the tag
  `0.16.1` (or `0.16`). Built for x86_64 (amd64) and arm64.
- **Coming from 0.15.x or older?** Read the [0.16.0 release notes](https://github.com/eliautobot/my-virtual-office/blob/main/docs/RELEASE-NOTES-0.16.0.md)
  first (the Radio Studio).

## Tests

New: `tests/apps/window-ux.mjs` (every window with a mouse and with touch: edges, corners, the title bar, content clicks
near the border, the volume bar and its phone form), run in the suite by `tests/test_window_ux_browser.mjs`;
`tests/apps/browser.mjs` checks the Sound slider with General volume, Mute and the dip.

## Upgrading

```bash
git pull
docker compose pull virtual-office
docker compose up -d virtual-office
```

Rolling back to 0.16.0 is the reverse (`VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.16.0`). See
[Updating](https://github.com/eliautobot/my-virtual-office/blob/main/docs/UPDATING.md).
