# Apps built into the office

Apps open in a window of their own inside the office, from an icon in the office's top-left corner. The first is
**[Host-Caster](https://host-caster.com)**, an AI radio: your music, with AI hosts talking between the songs. It ships
with the office (no extra install), and a newer copy comes with a new version of the office.

## Host-Caster

- **The icon** sits in the office's top-left corner. It glows while Host-Caster plays (red by default) and glows
  brighter while its host talks; hovering it says what is playing. Right-click (or long-press) for Open and Stop.
- **The window** moves by its title bar and resizes from its edges and corners (grab zones just outside its border,
  larger on a touchscreen: the office's one way for every window, [WINDOWS.md](WINDOWS.md)); a double-click on the title
  bar fills the screen and back. It remembers where you left it, per browser. On a phone it opens full screen.
  Closing it keeps the music playing (the icon keeps glowing); **Stop** ends it.
- **Its volume, on the window.** A slim pill just outside the window (below it; beside it or above it when the
  screen's edge is in the way; in the title bar when the window fills the screen) with a speaker, a slider and the
  level. It fades in when the pointer comes into the window, a finger touches it, it gets the keyboard's focus, or the
  window is moved or sized, and fades out 3 s after the pointer leaves (it stays while hovered, focused or held). It
  never covers Host-Caster's page. The speaker mutes (0%) and brings back the last level. On a phone the window is the
  whole screen: a speaker button in its title bar opens the slider there (a tap elsewhere closes it). Keyboard: Tab
  reaches it, the arrow keys move it. Reduced motion: no fade. It is the same setting as **Settings > Sound >
  Host-Caster** (below): moving one moves the other at once.
- **Your own account.** Sign in to Host-Caster in its window with your Host-Caster account (an email code works
  everywhere). Each person using the office signs in to their own; your plan, stations, hosts and settings are
  Host-Caster's own, and the office never sees your sign-in. Everything Host-Caster offers works as in its other apps.
- **With the office's sound:**
  - the office's background music pauses while Host-Caster plays and comes back when it stops;
  - while an agent speaks in the office (around the office or in the chat window), Host-Caster plays quieter, its host
    included: 15% of its volume by default, set by **Host-Caster volume while agents talk** (0-50%).
  Both are switches in **Settings > Apps > Host-Caster**, per browser.
- **Its volume in the office:** **Settings > Sound > Host-Caster** (0-100%, per browser) sets how loud Host-Caster is in
  the office's mix, together with General volume and Mute all office audio. The office sends it as Host-Caster's
  outside level (the same `duck` message), so it applies to its music and its hosts alike, on top of Host-Caster's own
  volume; the dip while agents talk multiplies it. The window's volume pill is this setting too (`VOSound.appLevel`,
  `setAppLevel`, `toggleAppMute`: saved, `vo:office-volume` repaints both and tells Host-Caster).

### Your music

Host-Caster plays music from:

- **Your devices.** Songs on your phone or computer stay there. To hear them in the office, connect the office as a
  device: in Host-Caster's window, **Settings > Your devices > Connect this device**, then approve
  **My Virtual Office** on your phone or computer. The songs play while that device's Host-Caster app is open. The
  office's **Settings > Apps > Host-Caster** shows this as a notice, with a button that opens the right page.
- **Music of this computer.** Folders on the computer the office runs on, added in **Settings > Apps > Host-Caster >
  Music of this computer** (Full access). Host-Caster lists them under **Library > Music folders of the office** on any
  device you open the office on; nothing is copied or uploaded. In Docker the folder must be shared with the office's
  container, read-only is enough. In `docker-compose.yml`:

  ```yaml
      volumes:
        - ${VO_MUSIC_PATH:-~/Music}:/music:ro
  ```

  then add `/music` (or a folder inside it). System folders (`/proc`, `/etc`, `/usr` ...) are refused, and up to 20
  folders can be added.
- Everything else Host-Caster plays in its other apps: YouTube, Spotify, internet radio and Subsonic servers.

### Settings > Apps > Host-Caster

| Setting | Who | Kept |
|---|---|---|
| Show Host-Caster in the office | Full access | for everyone using the office |
| Glow colour (seven colours or your own) and Preview | anyone | in this browser |
| Pause the office's background music while Host-Caster plays | anyone | in this browser |
| Play Host-Caster quieter while agents talk, and how quiet | anyone | in this browser |
| Music of this computer: add and remove folders | Full access | for everyone using the office |
| Updates: version, check, Update now | anyone sees; Full access installs | for everyone using the office |

### Updates

A newer Host-Caster comes with a new version of My Virtual Office. The office can also take one directly from
host-caster.com between two office versions. No copy for the office is offered there yet, so **Check for updates** says so.

While the office is open, it looks at `https://host-caster.com/download/office/latest.json` at most every three hours
(`VO_HOSTCASTER_UPDATE_URL` sets another address). These automatic checks follow the office's own: with **Tell me when
a new version is out** off, or `VO_UPDATE_CHECK=0`, the office only looks when someone clicks **Check now**. A newer
copy is downloaded only when someone with Full access clicks **Update now**: it must match the size and SHA-256 the manifest
gives, unpacks into the office's data folder (`apps/hostcaster/versions/<version>`, the two newest kept), and the
window reloads with it. The office always serves the newer of that copy and the one in the image, so an office update
never goes back to an older Host-Caster.

### What the office does for Host-Caster

A web page can't read a computer's folders or call an address on your home network; the office does those few things
for the Host-Caster window, and only for it:

- lists, scans and plays the music folders above (byte ranges, so songs start at once and can be seeked);
- relays Host-Caster's calls to an AI or voice server on this computer or your home network (private, link-local and
  carrier-grade NAT addresses only; never the office itself or its provider layer; Full access). Public addresses are
  called by Host-Caster directly.

Agents' API tokens can't use any of it: apps are for people using the office. Host-Caster's page runs in the window
with its own content security policy (it may be framed by the office only).

### The Radio Studio, the hosts and dancing (0.16)

**The studio.** **Edit office > Modules > Radio Studio** places a big radio desk for up to four hosts. It has a DJ
console with two turntables, a boom mic, headphones and a chair at each seat, an acoustic-foam backdrop with an ON AIR
light, floor speakers, a rug and a now-playing ticker across the desk's front. There is one per office: the palette
says *One of each per office* (the tile says *Placed* once it is in), and pasting or placing a second one is refused with a message. It turns
like other furniture and is saved with the layout. The **Radio studio** room template
(**Layouts**) has it in a room of its own. Clicking the studio opens Host-Caster at its station.

**Host-Caster in the background.** With a studio in the office (and Host-Caster shown in **Settings > Apps**), the
office loads Host-Caster hidden when the office opens, so its station, hosts and music reach the studio without
opening the window. It plays nothing until you start it. Stop unloads it as before.

**The hosts.** While you are signed in to Host-Caster in this browser and its account answers, the tuned station's
line-up (lead first, up to four) appears in the office as people in their own colours, each with a name tag:

- **On air:** while the station plays (music heard, or a break), they walk to the studio and sit at the desk wearing
  DJ headphones. The lead sits right by the console, the others outward from it. Paused, they get up after a few
  seconds and are idle (a moment between two songs keeps them seated).
- **Talking:** the host who speaks leans to the mic with a soft glow and holds a headphone cup. A bubble with its
  name, ON AIR and the line hangs over the desk.
- **Off air:** they live in the office like the agents (idle trips, coffee, the couch), so they dance now and then
  with everyone when music plays.
- **Line-up changes:** a new station or a changed line-up walks the old hosts out and the new ones in.

Hosts are not agents. They are never in the roster, chat, meetings, projects, XP, licence counts, dashboard
counts, agent-to-agent messages, presence, stand-ups, needs or handoffs. They do share the floor with the agents:
movement, seats, idle life, drawing in 2D and 3D, the minimap and footsteps. They only appear in the browser that
runs Host-Caster: each person sees their own station's hosts. When the account is signed out, expired, unanswered,
or Host-Caster is older than this protocol, there are no hosts and everything else works as before.
Clicking a host opens Host-Caster at that host.

**Host looks.** **Agent Studio** lists the hosts in their own group. A host's look starts from its Host-Caster
colour, the same for that host every time. Hair, skin, clothes and **Dancing** (personality and favourite move) can
be changed. There is no voice, details or advanced tab, and **Back to the colour look** resets it. Looks are kept in
the office's data folder by host id (`apps/hostcaster/hosts.json`, up to 200 hosts, the oldest change dropped
first). They are shared by everyone using the office and are not part of the layout. Who may change them follows
exactly the rule for an agent's look: Agent Studio is a licensed feature (the demo shows the licence notice
instead), and a host's look is saved by whoever may save an agent's look (Agent Studio saves that into the layout,
`POST /api/office-config`: a person signed in, this machine, an office without a passcode, and the agents' API token
too). The rest of the app's routes stay closed to agents' tokens.

**The studio plays along.** While music plays:

- the speakers' cones pump on the kick and the turntables turn at the tempo;
- the VU meters follow the level;
- the ticker scrolls the title and artist (the station's name when quiet);
- coloured light pools in the mood of the music sit on the floor (amber for mellow, pink and cyan for dance, red and
  white for rock). For dance, groove, rock and Latin the spot lights sweep on the beat, and a drop flashes them white
  for a bar.

The studio is solid like any furniture: the desk, the backdrop, the speakers and the hosts' area between them.
Nobody walks through it or stands in it. A host reaches its seat round the nearer desk end (the seat's approach)
and leaves the same way.

The ON AIR light is lit while a host talks. With nothing playing the studio is quiet. With Calm mode or reduced
motion the lights stay still: no sweep, no flash, no pump. Dancing is in
[OFFICE-LIFE.md](OFFICE-LIFE.md#dancing-to-the-radio).

**Protocol additions** (protocol 1, same origin; older copies simply don't send them):

- `status` adds:
  - `caps {hosts, groove}`;
  - `account`: `ok`, `none`, `signed-out`, `expired` or `error`;
  - `station {id, name} | null`, `phase`, `onAir` and `genre`;
  - `hosts [{id, name, color, energy, humor, lead}]`: the tuned line-up, `[]` unless the account is `ok`;
  - `speaking {hostId, text} | null`.
- `groove` arrives about 10 times a second while music plays: `{at, bpm, period, lastBeat, energy, bass, brightness,
  section, style, locked, confidence}`. When the music stops (or is muted) one message has `bpm: null, energy: 0`.
  The office extrapolates the beat from `lastBeat` and `period`, eases small corrections, and re-anchors on a
  tempo change.
- From the office: `hello` (with `background: true` while hidden) and `open {view: station | hosts | host, hostId}`.

### Routes

```
GET    /api/apps                                        the apps and their office-wide settings
PUT    /api/apps/hostcaster                             {shown}                     Full access
GET    /apps/hostcaster/<file>                          the app's files
GET    /api/apps/hostcaster/config
GET    /api/apps/hostcaster/music/folders
POST   /api/apps/hostcaster/music/folders               {path}                      Full access
DELETE /api/apps/hostcaster/music/folders/<id>                                      Full access
GET    /api/apps/hostcaster/music/scan
GET    /api/apps/hostcaster/music/file/<id>/<path>      (ranges)
GET    /api/apps/hostcaster/music/browse?path=                                      Full access
*      /api/apps/hostcaster/relay?url=                  home network addresses only Full access
GET    /api/apps/hostcaster/update[?now=1]
POST   /api/apps/hostcaster/update/install                                          Full access
GET    /api/apps/hostcaster/hosts                       the hosts' saved looks, by host id      as an agent's look
PUT    /api/apps/hostcaster/hosts/<id>                  {appearance, gender} (32 KB at most)    as an agent's look
DELETE /api/apps/hostcaster/hosts/<id>                  back to the colour look                 as an agent's look
```

Code: `app/vo_apps.py` (server), `app/vo-apps.js` and `app/vo-apps.css` (icon, window, settings), the copy itself in
`app/apps/hostcaster/bundle` (licence, source and rebuild: [app/apps/hostcaster/README.md](../app/apps/hostcaster/README.md)).
The window and the office talk with `postMessage` (protocol 1: ready, status, groove, duck, hello, open, pick-folder,
open-settings), same origin only. The Radio Studio: `app/radio/` (`radio-core.js` the protocol, presence, beat
clock, dance choice; `radio-moves.js` the dance moves; `radio-studio.js` the studio's geometry, seats and 2D art;
`radio-office.js` the hosts, the dancing and the studio's live state), `app/stack/models/models-studio.js` (3D
model) and the bones in `app/stack/stack-chars.js`.

### Tests

- `python3 -m pytest tests/test_vo_apps.py`: routes, access, music folders and ranges, the relay's address rules,
  updates (size, SHA-256, safe unpacking, newest wins).
- `PLAYWRIGHT_CORE_PATH=... node tests/apps/browser.mjs <office url> ui`: in a real browser against a disposable office:
  the icon, glow, the dip while an agent talks and its slider, the office music held, close and reopen, move and
  resize, Stop, Settings > Apps, and the phone's full-screen window.
- `PLAYWRIGHT_CORE_PATH=... node tests/apps/window-ux.mjs` (with the suite: `tests/test_window_ux_browser.mjs`): the
  fixture office in real Chrome, every movable window with a mouse and a finger (see [WINDOWS.md](WINDOWS.md)), and the
  volume pill: hover, touch, focus, hiding 3 s after, held while sized, its place near the screen's edges and when
  maximized (never over Host-Caster's page), the same setting as Settings > Sound both ways and heard by Host-Caster,
  the speaker's mute and last level, arrow keys, reduced motion, and the phone's title-bar speaker.
- Radio Studio, unit tests in the normal suite:
  - `tests/test_radio_core.mjs`: status normalising, presence and its state machine, line-up changes, the beat clock
    (extrapolation, easing, re-anchoring, stop, stale), groove to style and intensity, personalities, move choice.
  - `tests/test_radio_audit.mjs`: hosts never reach the roster, chat, meetings, projects, XP, licence counts,
    dashboard counts, A2A, presence, stand-ups or needs.
  - `tests/test_radio_hosts_store.py`: the hosts' looks store and its routes.
- Radio Studio in real Chrome. `tests/test_radio_browser.mjs` runs the 2D runs of the three below with the suite and
  skips without playwright-core.
  - `PLAYWRIGHT_CORE_PATH=... node tests/radio/browser.mjs [2d|3d|all|path]`: against Host-Caster's test double
    (`tests/radio/fake-hostcaster.html`). Covers hosts by account, seating, the bubble, line-up changes, dancing by
    style, working agents nodding, meetings, Calm and reduced motion, one studio per office, clicks, Agent Studio
    looks, and frame time with 25 dancers. At every rotation it also checks that planned walks never cross the studio,
    that no goal lands in it, that the seats are reached by their approach, and that live walkers go round it.
  - `PLAYWRIGHT_CORE_PATH=... node tests/radio/dance-sim.mjs [minutes]`: how much the office dances per Office life
    setting, on a virtual clock (see OFFICE-LIFE.md).
  - `PLAYWRIGHT_CORE_PATH=... node tests/radio/realbundle.mjs [2d|3d]`: the same office with the real copy in
    `app/apps/hostcaster/bundle`. A 128 BPM song made by the test is played in it; the test checks the status, no
    hosts without an account, groove locking at 128, dancing, the stop message, and `open`.
  - `PLAYWRIGHT_CORE_PATH=... node tests/radio/real-account.mjs [2d|3d]`: a real account, end to end. A lab office
    server from this tree and a Host-Caster lab server (`HC_REPO`, a Host-Caster checkout with the office patch: its
    server with its own test fakes, self-hosted, the browser sending `https://app.host-caster.com` there;
    `tests/radio/labs.mjs`), all on free loopback ports in temp folders. Short generated songs go in the office's music
    folder. Through Host-Caster's own screens the test signs up a lab account, adds the songs and goes on air. It
    checks: no hosts before sign-in; the station's line-up after it, idle while nothing plays; seated in line-up
    order when it plays; the real groove locked at 120 BPM and the floor dancing on it; a break's speaking host with
    the bubble, glow and lean; an office agent speaking lowers Host-Caster's music to the set level (its master gain
    and the level measured on its audio graph) and it comes back; pause gets the hosts up, play seats them; a new
    station with another line-up walks one host out and another in; signing out sends them away. Skips without the
    checkout.
- Review reels: `tools/radio-reel/` (`reel-moves2d.mjs`, `reel-moves3d.mjs`, `reel-studio.mjs`, `sheet2d.mjs`,
  `sheet3d.mjs`): every move in 2D and 3D on a beat, and the studio through a show, as mp4 with a drum click
  (`tools/radio-reel/README.md`).
