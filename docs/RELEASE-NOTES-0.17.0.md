# My Virtual Office v0.17.0

**One office, four looks.** Switch from pixel art to a softly lit 3D office without rebuilding your layout.
This release also adds three themes, lets you scroll further back in long chats and brings Claude Code to Agent Providers.

## New

### Choose your view ([Graphics](https://github.com/eliautobot/my-virtual-office/blob/v0.17.0/app/stack/README.md))

Open **Settings > General > Display > Graphics**. Switch immediately, without a reload:

- **Classic 2D** keeps the original top-down pixel art.
- **3D Retro** is the familiar layered pixel-art view, previously called 3D.
- **3D High – Voxel** adds lighting and shadows while keeping the blocky shapes.
- **3D High – Smooth** rounds out characters and furniture, with the same lighting and time of day.

The four views share the same office. Move a desk, change an outfit or start a meeting and switch views:
the layout, people and activity stay in sync. Edit office still opens in the straight view.
The two High modes have optional depth of field that fades as you zoom out. **Auto** continues to choose
Retro on hardware-accelerated WebGL 2 and Classic otherwise. The choice is saved per browser.

### A refreshed interface

Pick **Midnight**, **Cozy** or **Nord** in **Settings > Themes**. All seven presets have light and dark
versions. There are new line icons, cleaner headings and a more compact chat layout. Retro Pixel and
Gameboy Classic keep their pixel lettering.

### Read earlier messages

Scroll up in a long conversation to load older messages without losing your place. The chat opens with
more recent messages and fetches earlier pages as needed, up to the history available from the provider.
This does not change the model's context window or recover messages that the provider no longer keeps.

### Claude Code in Agent Providers ([Setup](https://github.com/eliautobot/my-virtual-office/blob/v0.17.0/docs/CLAUDE_CODE_PROVIDER.md))

**Agent Providers > Add provider > Claude Code** creates a separate workspace and desk for each connection.
Start with chat only. You can enable file tools and approve individual reads and edits from chat.
Shell commands are disabled. Existing **Claude Code (Legacy CLI)** desks remain separate.

This connection requires the optional Claude Agent SDK runtime and your own Anthropic Console API key.
It does not use a Claude subscription login. API usage is billed by Anthropic. The standard Docker image
does not include the optional runtime. To use it, follow the setup guide for a source install or build
with `VO_WITH_CLAUDE_CODE=1`. Other providers do not need it.

## Improvements and fixes

- Less work on first load: models are prepared in batches, chat modules are cached by content and
  background radio startup waits for the office to open.
- Fewer gaps and less shimmer in 3D Retro as you pan and zoom. Working monitors scroll their code
  instead of flashing a new pattern all at once.
- Arm swings now follow the opposite leg when walking. Sitting down no longer stretches the shoes.
- Stand-up speaker cards now change in sync with the speaking pose.
- Zoom-dependent focus in both High modes works across portrait and wide screens.

## Upgrading

[Back up your office data first](https://github.com/eliautobot/my-virtual-office/blob/v0.17.0/docs/UPDATING.md).
For a standard Docker Compose installation:

```bash
git pull
docker compose pull virtual-office
docker compose up -d virtual-office
```

The image is available for amd64 and arm64. To pin this release use
`VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.17.0`. Refresh your browser after updating.
If you need to roll back, use the previous image tag `0.16.1` and follow the backup and restore guide.
