# My Virtual Office v0.16.0: Radio Studio

0.16.0 is the **Radio Studio** release. Your office gets a radio station: a studio you place in Edit office, where
your [Host-Caster](https://host-caster.com) hosts sit at the mics while your music plays and talk on air between the
songs, and an office that hears the music: agents dance now and then, matched to the track, from a head nod to the
moonwalk.

**In short**

- **Modules in Edit office**, and the first one: the **Radio Studio**, a big radio desk for up to four hosts with
  turntables, mics, headphones, speakers and an ON AIR light. In 2D and 3D.
- **Your Host-Caster hosts in the office.** While Host-Caster plays, its hosts sit at the studio desk; the one talking
  leans into the mic with a bubble of what they say. Off air they get up and spend their time in the office like
  everyone else.
- **Dancing to the radio.** Idle agents dance now and then to what plays: subtle to slow songs, bigger to dance music,
  head banging to rock; 31 moves, on the beat. A setting chooses Off, Now and then or Party.
- **The studio plays along**: speakers pump, turntables spin at the tempo, lights follow the mood.

## Before you upgrade

There are no breaking changes and nothing to set. 0.16.0 reads and writes the same data folder as 0.15.x; an upgrade
is: back up, pull the new image (or source), restart (see
[Updating](https://github.com/eliautobot/my-virtual-office/blob/main/docs/UPDATING.md)).

- **Docker image.** `ghcr.io/eliautobot/my-virtual-office:latest` moves to 0.16.0. To pin this release use the tag
  `0.16.0` (or `0.16`). Built for x86_64 (amd64) and arm64, as before.
- **Nothing changes until you place a studio.** Without a Radio Studio in the office there are no hosts and no
  dancing; Host-Caster works as in 0.15.
- **Per browser.** Hosts, dancing and the studio's show come from the Host-Caster playing in your browser, signed in to
  your account: each person sees their own station's hosts. Other people using the office see theirs (or none).
- **Host-Caster's office copy** is updated with the studio's messages (still Host-Caster 0.1.26 plus its office shell;
  source and rebuild steps in `tools/hostcaster-office/`).

## New features

### 🧩 Modules in Edit office ([layout assets](https://github.com/eliautobot/my-virtual-office/blob/main/docs/OFFICE_LAYOUT_ASSETS.md))

**Edit office** has a new **Modules** group: special spaces for a special use. A module is one per office (the
palette says so and shows *Placed* once it is in), turns like other furniture and is saved with the layout. The
**Radio studio** room template (**Layouts**) puts it in a room of its own.

### 📻 The Radio Studio ([how it works](https://github.com/eliautobot/my-virtual-office/blob/main/docs/APPS.md#the-radio-studio-the-hosts-and-dancing-016))

- **The studio:** one big radio desk with four seats, a DJ console with two turntables, a boom mic, headphones and a
  chair at each seat, an acoustic-foam wall with an ON AIR light, floor speakers, a rug and a now-playing ticker on the
  desk's front. It is solid: people walk round it, and the hosts reach their seats round the desk's end.
- **Click the studio** to open Host-Caster at its station.
- **The studio plays along** while music plays: the speakers' cones pump on the kick, the turntables turn at the
  tempo, the VU meters follow the level, the ticker scrolls the title and artist, and coloured light pools follow the
  mood (amber for mellow, pink and cyan for dance, red and white for rock), with spot lights sweeping on the beat and
  a white flash on a drop. ON AIR lights up while a host talks. Calm mode and reduced motion keep the lights still.

### 🎙️ Your Host-Caster hosts in the office

- **They appear only when Host-Caster is really connected:** signed in to your Host-Caster account in this browser,
  and the account answers. The tuned station's line-up (up to four, the lead first) comes in, each in their own
  colours with a name tag.
- **Their work is the radio:** while the station plays (music or a break) they sit at the studio desk with DJ
  headphones, the lead by the console. The one talking leans to the mic with a soft glow and a bubble: their name,
  ON AIR and what they are saying.
- **Off air they live in the office:** paused or stopped, they get up after a few seconds and do what idle agents do
  (coffee, the couch, a walk, a dance), and go back to the desk when it plays again.
- **A new station, a new line-up:** hosts who leave walk out and the new ones walk in. Sign out and they go.
- **Their looks** start from their Host-Caster colour and can be changed in **Agent Studio** (hair, skin, clothes and
  their dancing), kept by the office for everyone.
- **Click a host** to open Host-Caster at that host.
- Hosts are not agents: they are never in the roster, chat, meetings, projects, XP, the agent count or the
  dashboard's numbers.

### 💃 Dancing to the radio ([details](https://github.com/eliautobot/my-virtual-office/blob/main/docs/OFFICE-LIFE.md#dancing-to-the-radio))

Host-Caster listens to the music it plays (tempo, beat, energy, bass, the build and the drop) and tells the office,
about ten times a second. The office dances to it:

- **Matched to the track:** slow, mellow songs get subtle moves (head nods, a sway, foot taps, finger snaps); groove
  and pop get a bounce, a two-step, a shimmy, claps on 2 and 4; dance music gets fist pumps, rave hands, the shuffle
  and a jump on the drop; rock gets head banging, air guitar and air drums; Latin gets a salsa step and a hip sway.
  And now and then something silly: the robot, the floss, the sprinkler, the shopping cart, a spin, the moonwalk.
  31 moves, drawn for the classic 2D office and built for 3D, on the beat.
- **Everyone dances like themselves:** each agent has a dance personality (set it in Agent Studio); hosts take theirs
  from their Host-Caster energy and humour.
- **Now and then, not all the time:** a dance is one of the things idle people do, for a song or less, then a few
  minutes of other things; at most about one in five dance at once, and sometimes a few gather by the studio for a
  dance circle. Working agents only nod along, nobody dances in a meeting, and Calm mode and reduced motion keep it
  subtle.
- **Settings > Office life > Dancing to the radio:** Off, Now and then (the default) or Party (the whole office on the
  dance floor).
- Songs played from YouTube or Spotify can't be listened to by a web page: for those the office dances to the song's
  genre and mood rather than its exact beat.

## For administrators

- Hosts' looks are kept in the data folder (`apps/hostcaster/hosts.json`, by host id); saving one follows the same rule
  as saving an agent's look. Routes: `GET /api/apps/hostcaster/hosts`, `PUT|DELETE /api/apps/hostcaster/hosts/<id>`.
- With a studio in the office, the office loads Host-Caster hidden in the background (it plays nothing until you start
  it) so the studio knows the station and hosts without the window open.
- The Host-Caster office protocol gains `status` fields (account, station, phase, line-up, speaking, genre) and a
  `groove` message; see [Apps](https://github.com/eliautobot/my-virtual-office/blob/main/docs/APPS.md).

## Tests

New in the suite: `tests/test_radio_core.mjs`, `tests/test_radio_audit.mjs`, `tests/test_radio_hosts_store.py`,
the dance simulation and the studio path checks, and `tests/test_radio_browser.mjs` (real Chrome, skips without
playwright-core). In `tests/radio/`: browser runs in 2D and 3D against a test double of Host-Caster, the real
Host-Caster copy, and a real Host-Caster account on a local lab server (sign-in, seating, breaks, pause, line-up
changes, sign-out, the music dipping while an agent talks).

## Upgrading from 0.15.x

Back up the data folder, then pull and restart:

```bash
git pull
docker compose pull virtual-office
docker compose up -d virtual-office
```

Then **Edit office > Modules > Radio Studio** and play Host-Caster. Rolling back to 0.15.1 is the reverse
(`VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.15.1`); 0.16.0 has no data folder migration. See
[Updating](https://github.com/eliautobot/my-virtual-office/blob/main/docs/UPDATING.md).
