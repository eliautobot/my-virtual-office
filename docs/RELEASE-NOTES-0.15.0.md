# My Virtual Office v0.15.0: Apps and native Codex

0.15.0 is the **Apps and native Codex** release. Host-Caster, the AI radio, is now built into the
office: your music with AI hosts between the songs, in a window of its own, with an icon in the
corner that glows while it plays. The office has a new, calmer soundtrack: piano with soft 8-bit
and 16-bit game sounds. And Codex connects natively, the way Codex's own apps do, from Agent
Providers: as many Codex computers as you like, with chats that stay live between the office and
Codex's terminal.

**In short**

- **Host-Caster in the office.** Open the AI radio from the glowing icon in the office's top-left
  corner; sign in with your own Host-Caster account and play your music, with AI hosts between the
  songs. The office's music pauses while it plays, and it plays quieter whenever an agent speaks.
- **A new soundtrack.** 18 calm piano tracks with soft retro game sounds, three for each part of
  the day: some very calm, some with a gentle bounce, all made to play in the background all day.
- **Native Codex.** Connect Codex in **Agent Providers** through its app server: this computer,
  other computers over SSH (Windows too) or an app server address, as many as you like. Codex's
  projects become agents, its threads are the chats, and a chat is the same live thread in the
  office and in Codex's terminal.
- **One place for providers.** Agent Providers is now the only window for every provider's
  connections and settings.
- **Voice volumes.** Office voices and the chat window's voice each have their own slider.

## Before you upgrade

- **Codex users: add a Codex connection once.** The office's older Codex engine (it ran Codex
  inside the office's container from a mounted `~/.codex`) is gone, with its `VO_CODEX_*`
  settings. After updating, open **Agent Providers > Add provider > Codex** and pick where Codex
  runs. The first connection's general agent takes over the older Codex agent's desk, look and
  journal, and the older chats are in its chat list (they were Codex threads all along). Codex
  0.163 or newer is needed. Step by step: [Updating to 0.15](https://github.com/eliautobot/my-virtual-office/blob/main/docs/UPDATING.md#upgrading-to-015-codex-in-agent-providers).
- **`VO_PROVIDER_LAYER=0` is gone.** 0.10's own OpenClaw and Hermes path, kept behind that switch
  since 0.11, was removed; the provider layer (the default since 0.11) is the only path. An office
  that still sets the variable ignores it. Nothing changes for anyone on the default.
- **Docker image.** `ghcr.io/eliautobot/my-virtual-office:latest` moves to 0.15.0. To pin this
  release use the tag `0.15.0` (or `0.15`). Built for x86_64 (amd64) and arm64, as before. The
  image is about 30 MB smaller (the new soundtrack is half the size of the old one) and now
  includes the OpenSSH client, for Codex connections over SSH.
- **Data folder.** 0.15.0 reads and writes the same data folder as 0.14.0; there is no migration.
  Host-Caster keeps its office settings under `apps/hostcaster/` in it.

## New features

### 📻 Host-Caster, built into the office ([how it works](https://github.com/eliautobot/my-virtual-office/blob/main/docs/APPS.md))

[Host-Caster](https://host-caster.com) is an AI radio: your music, with AI hosts who talk between
the songs, take your calls and know what is playing. It now ships inside My Virtual Office, the
first of the office's **Apps**.

- **An icon in the corner.** Host-Caster's icon sits in the office's top-left corner. It glows
  while Host-Caster plays (red by default; pick another colour, or your own, in Settings) and
  glows brighter while its host is talking. Hover it to see what is playing; right-click or
  long-press it for Open, Stop and its settings.
- **A window of its own.** Click the icon and Host-Caster opens in a window you can move by its
  title bar and resize from any edge; it remembers where you left it. On a phone it opens full
  screen. Close the window and the music keeps playing; **Stop** ends it.
- **Your account, your radio.** Sign in with your own Host-Caster account in its window (an email
  code works everywhere). Each person using the office has their own: plans, stations, hosts and
  settings are Host-Caster's, and the office never sees the sign-in.
- **Your music.** Play the songs on your phone or computer: connect the office as one of your
  devices in Host-Caster (**Settings > Your devices**) and approve **My Virtual Office** on your
  phone; **Settings > Apps > Host-Caster** shows how, with a button straight to the right page.
  Or add music folders of the computer the office runs on (**Music of this computer**), shared
  read-only with the office's container: they play on every device you open the office on and are
  never copied or uploaded. YouTube, Spotify, internet radio and Subsonic play as in Host-Caster's
  other apps.
- **It plays well with the office.** The office's background music pauses while Host-Caster
  plays and comes back after. Whenever an agent speaks (around the office or in the chat window),
  Host-Caster drops to 15% so you hear the agent clearly, and comes back up after;
  **Host-Caster volume while agents talk** sets how quiet (0-50%). Both are switches.
- **Updates.** The office looks for a newer Host-Caster on host-caster.com (only when its own
  update check is on) and installs it when someone with Full access clicks **Update now**, after
  checking its size and SHA-256.
- **Settings > Apps** (new tab): show or hide Host-Caster for everyone (Full access), the glow
  colour, the two sound switches and the dip level, music folders and updates.

### 🎵 A new soundtrack

The background music is new: 18 instrumental tracks where a warm piano leads, with soft 16-bit and
8-bit game sounds around it (rounded square-wave melodies, gentle arpeggios, chip bass, little
bit-crushed bells), low in the mix. Each part of the day has three, and each three mixes a very
calm piece, a lightly playful one and one with a gentle bounce:

| Part of the day | Tracks |
|---|---|
| Dawn (05-07) | Pixel Sunrise, Kettle Steam, Save Point |
| Morning (07-11) | Coffee Quest, Inbox Meadow, Little Victories |
| Midday (11-14) | Lunch at the Inn, Sunlit Sprites, Courtyard Fountain |
| Afternoon (14-18) | Deep Work Dungeon, Paper Planes, Slow Afternoon |
| Evening (18-22) | Lantern Hour, Harbor Lights, Hearth and Pixels |
| Night (22-05) | Quiet Keys, Starfield Lullaby, Moonlit Terminal |

Every track is a seamless loop that plays twice, then crossfades into another track of the same
part of the day; a new part of the day starts at the end of a phrase. All tracks sit at the same
background level. **Settings > Sound > Next track** skips ahead.

### 🤖 Native Codex in Agent Providers ([Codex in Agent Providers](https://github.com/eliautobot/my-virtual-office/blob/main/docs/CODEX_PROVIDER.md))

The office now talks to Codex the way Codex's own terminal app, desktop app and IDE extension do:
through Codex's **app server**.

- **Connect as many Codex computers as you like.** **Agent Providers > Add provider > Codex**:
  - **This computer**: Codex's background service, started for you when it isn't running.
  - **Another computer over SSH**: the same way Codex's desktop app reaches a remote machine;
    nothing listens on the network there. The computer's host key is learnt on the first
    connection and checked after it. Works with Windows (OpenSSH server) too.
  - **An app server address**: `ws://` or `wss://`, with the server's token.
  Each connection is its own set of agents, so a laptop, a desktop and a server can all be in the
  office at once.
- **Codex's projects are agents.** The general Codex agent holds the chats outside any project;
  each Codex project gets an agent of its own, with its folder. **New project agent** makes a
  project in Codex.
- **Codex's threads are the chats.** The chat list is Codex's own, including chats started in its
  terminal app. Rename, branch, archive and delete act on Codex's threads, and going back to an
  earlier message rewinds the thread there.
- **The office and the terminal, live together.** A chat open in the office and `codex` in a
  terminal on that computer are the same live thread: what either sends shows in both, and an
  approval can be answered in either (the first answer wins).
- **Everything Codex can do, in the chat window**: streaming answers and reasoning; each command,
  file change, MCP call and web search as a step with its output; approval cards (once, for this
  chat, always, or deny); Codex's questions in **Plan** mode; its current goal as the progress card;
  the context meter; Codex's own models and thinking levels; **Permissions** (Codex's permission
  profiles: read only, default, full access and your own); **Mode** (Default or Plan); Stop;
  steering a running turn or queueing the next message; attachments; `$skill` mentions;
  `/compact` and `/review`.
- **Presence from any Codex app.** A Codex agent shows as working, or needing you, whichever app
  started the turn.
- **Agent PC** shows the agent's files on its Codex computer.
- **Codex's own menu** in Agent Providers: Overview (version, where it runs, account and usage
  limits, sign in with a ChatGPT device code or an API key, sign out), Agents, Settings (Codex's
  defaults), MCP servers and Skills. A connection with **Chat only** access never changes Codex's
  settings.
- Codex agents join meetings and projects and message other agents like every other agent.

### 🧩 One place for providers

**Agent Providers** is now the one window for every provider's connections and settings.
**Add provider** connects OpenClaw, Hermes or Codex; each connection holds its form (Test,
Reconnect, Switch off, access level), its agents and the platform's own settings menu, with
OpenClaw's and Hermes' office-wide settings folded under their connections. Claude Code, OpenCode
and Antigravity have their page under **Built into the office**, with Save and Test.
**Settings > Connections** shows a summary with **Manage in Agent Providers**, and the old
Providers and Models pages open the window.

### 🔉 Voice volumes

**Settings > Sound** has two new sliders under the general volume: **Office voices** (agents
speaking around the office, louder the closer they are; 0 turns their speech off) and **Chat
window voice** (the agent you are chatting with: Read Aloud and voice mode).

## Fixes

- **3D: window decorations stay behind people.** Seasonal decorations on the wall (snow on the
  window sills, holiday lights, the New Year garland, the banner) were drawn over the 3D scene,
  so they covered anyone walking past. They are now part of the scene, lying on the window or
  board they decorate.
- **Snow on plain windows** no longer sticks out past the right side of the frame, in 2D and 3D.
- **Volume sliders**: the knob now reaches both ends of the track (it went past the start at 0
  and stopped short of the end at 100).
- **Agent workspace previews** load again for OpenClaw agents (they answered "not found"), and the
  preview bubble's tabs are no longer cut off.

## For administrators

- **Docker: music for Host-Caster** (optional). Share a music folder with the office read-only,
  then add it in **Settings > Apps > Host-Caster**: uncomment the `VO_MUSIC_PATH` line in
  `docker-compose.yml` and set `VO_MUSIC_PATH` in `.env`.
- **`VO_HOSTCASTER_UPDATE_URL`** (optional): where the office looks for Host-Caster updates
  (default `https://host-caster.com/download/office/latest.json`). With `VO_UPDATE_CHECK=0` or
  the office's own update check off, it only looks when someone clicks **Check now**.
- **Host-Caster's helpers in the office** (music folders, a relay for AI and voice servers on
  your home network) answer people using the office only, never agents' API tokens; the relay
  calls private and local addresses only, never the office itself, and needs Full access.
- **Codex in Docker, "this computer"**: mount Codex's home and its socket folder at the same paths
  (read-only is enough), or connect to the host over SSH instead. See
  [Codex in Agent Providers](https://github.com/eliautobot/my-virtual-office/blob/main/docs/CODEX_PROVIDER.md).
- Licences: Host-Caster ships under the AGPL-3.0 with its source and how to rebuild it; the new
  music was made with ElevenLabs. See
  [THIRD_PARTY_NOTICES.md](https://github.com/eliautobot/my-virtual-office/blob/main/THIRD_PARTY_NOTICES.md).

## Tests

New: `tests/test_vo_apps.py` (Host-Caster's routes, access, music folders, relay rules and
updates), `tests/test_life_wall_decor.mjs`, `tests/test_roster_layer_workspace.py`,
`tests/test_unified_agent_providers.py`, `tests/test_pl_office_settings.mjs`,
`tests/test_pl_voice_volumes.mjs`, `tests/test_pl_codex_translate.mjs` and
`tests/test_pl_codex_lab.mjs` (a real Codex app server with a scripted model: no account, no
cost), all run by `tests/run_all.sh`. Against a running office: `tests/apps/browser.mjs`,
`tests/pl_codex_office_lab.py`, `tests/office-score/browser.cjs`;
`python3 tools/office-score/verify_audio.py` checks the soundtrack files.

## Upgrading from 0.14.x

Back up the data folder, then pull and restart:

```bash
git pull
docker compose pull virtual-office
docker compose up -d virtual-office
```

Then, if you use Codex, add a Codex connection in Agent Providers (above). Rolling back to 0.14.0
is the reverse (`VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.14.0`); 0.15.0 has no data folder
migration. See [Updating](https://github.com/eliautobot/my-virtual-office/blob/main/docs/UPDATING.md).
