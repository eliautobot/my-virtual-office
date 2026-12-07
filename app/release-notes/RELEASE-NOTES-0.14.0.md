# My Virtual Office v0.14.0: Sound and voice

0.14.0 is the **Sound and voice** release. The office now sounds like an office: keys clatter at the
desks where agents really work, footsteps change with the floor, the coffee machine brews, rain
taps on the windows and an original soundtrack follows the time of day. Agents near you can be
heard answering from where they sit, even with their chat closed. Live Voice waits for you to
finish your thought, and choosing an OpenClaw agent's default model really switches it back.

**In short**

- **Office sound.** Natural sound effects for what really happens in the office, coming from where
  it happens: panned and fading with the camera, softer behind walls, in 2D and 3D.
- **Background music.** 18 original instrumental pieces written for the office, in six parts of
  the day that follow your clock, each with a quieter focus arrangement.
- **Hear nearby agents.** Turn it on and agents close to the camera speak their finished replies
  out loud from their desks, panned and faded with distance. Their name tag glows while they talk.
- **Live Voice waits for you.** A pause no longer cuts you off: pick how long it waits, watch the
  blue bar fill while you pause, keep talking to go on with the same message.
- **Choose what voice does on each device.** Dictation, Read Aloud, Live Voice, talk-over and
  nearby speech each have their own switch.
- **Model picker fix.** Choosing the agent's default model in an OpenClaw chat now clears the
  chat's own model in OpenClaw too.
- **Hermes sign-in redirects.** Hermes servers that send their sign-in to another address connect
  again, safely.

## Before you upgrade

There are no breaking changes and nothing to set. 0.14.0 reads and writes the same data folder as
0.13.1; an upgrade is: back up, pull the new image (or source), restart (see
[Updating](https://github.com/eliautobot/my-virtual-office/blob/main/docs/UPDATING.md)).

- **Docker image.** `ghcr.io/eliautobot/my-virtual-office:latest` moves to 0.14.0. To pin this
  release use the tag `0.14.0` (or `0.14`). Built for x86_64 (amd64) and arm64, as before.
- **The image is about 70 MB larger.** It now carries the office's sound effects and its music.
  Nothing is generated or downloaded while the office runs: every sound is a file in the image.
- **Sound starts after your first click.** Browsers only play sound after you touch the page, so
  the office is silent until you click or tap it once after loading.
- **New things that make sound are off until you turn them on.** Nearby agents speaking, talking
  over an answer, personal alerts and the sound when you save office edits all start off. Office
  sound effects, ambience and music start on, at moderate levels (music at 32%); **Settings >
  Sound** changes them, and **Mute all office audio** silences everything.
- **These are per browser.** Sound levels and the voice switches are kept in this browser for the
  person signed in, so a phone and a desktop can be set differently.

## New features

### 🔊 Office sound ([how it works](https://github.com/eliautobot/my-virtual-office/blob/main/docs/OFFICE-SOUND.md))

Every sound comes from something that really happened in the office, never from a timer:

- **At the desks:** typing while an agent works, chairs, pages turning while an agent reads.
- **Moving around:** footsteps that change with the floor under them (tile, wood, carpet).
- **The kitchen and breaks:** the coffee machine, water cooler, vending machine, microwave (and its
  ding), toaster and fridge when an agent really uses them, and food arriving at a desk.
- **Furniture you click:** filing cabinets, whiteboards, notice boards, the TV, bookshelves, plants,
  the clock, lamps and the bin answer with their own sound.
- **Office life:** the courier's knock and envelope, real handoffs and paper planes, high fives, a
  cheer with a victory move, applause when a project is done or a tournament is won, the newspaper
  being opened, ping-pong paddles and table bounces, darts landing, a laugh, pets' tricks, bed and
  bowl, and quiet snoring when an agent or a pet sleeps.
- **Ambience:** quiet room air, with rain, wind and thunder from the nearest window when the
  office weather has them.

Sounds are placed in the room: panned left and right and faded with distance from the camera, and
softer through walls, in the classic 2D view and the turned 3D view alike. Sounds out of earshot
are dropped, not saved up for later.

**Settings > Sound** has **General volume** (includes agent voices), **Sound effects**,
**Ambience** and **Background music** sliders, **Mute all office audio**, and switches for
**Games, pets and celebrations**, **Personal alerts on this device** (a fresh "needs you", a desk
alarm or the stand-up starting) and **Sound when saving office edits**. **Preview mug sound**,
**Quiet focus mix** and **Restore defaults** are there too.

The office keeps out of the way of speech and of you:

- Effects, ambience and music dip while an agent speaks.
- While your microphone is open (dictation or Live Voice) the office sounds pause, so they do not
  end up in what you say. Agent voices are not affected.
- The newspaper's replay of the day is silent, a hidden tab is silent, and when the office is open
  in several tabs only one plays.

### 🎵 Background music

Eighteen original instrumental pieces, written and recorded for My Virtual Office, about 42
minutes of music. They follow your local clock (the same as the office's wall clock) in six parts
of the day: dawn (5 to 7), morning (7 to 11), midday (11 to 14), afternoon (14 to 18), evening (18
to 22) and night (22 to 5).

- Each piece has a full arrangement and a quieter **focus** arrangement; you hear both over time.
- Pieces are shuffled within their part of the day and avoid recent repeats. When the part of the
  day changes, the music moves on at the end of a phrase with a slow crossfade.
- **Settings > Sound > Background music** sets its level (0 turns it off), shows what is playing,
  and **Next track** skips ahead.
- Tracks are loaded one at a time when they are needed, not as an album.

### 🗣️ Hear nearby agents ([voice details](https://github.com/eliautobot/my-virtual-office/blob/main/docs/VOICE-BEHAVIOR.md))

In **Settings > Voice**, switch on **Hear nearby agents in the office, even without their chat open**, and when an agent
near the camera finishes a reply you hear it from its desk, in its own voice:

- Panned to where it sits and fading with distance; agents far from the camera stay quiet. Move
  the camera to listen in on another part of the office.
- **When nearby agents reply:** one at a time (the default), or **let agents speak over each
  other**, where different agents can talk at once and each agent still finishes one reply before
  its next. Browser voices share one speaker and take turns.
- **Maximum characters per nearby reply** keeps long answers short out loud (0 means no cutoff).
  It never shortens Read Aloud or Live Voice.
- Only new, finished replies are spoken: never old history, tool output or thinking. A hidden
  page stays quiet, and your microphone and the answers you asked to hear come first.
- For OpenClaw and Hermes, replies to conversations that started elsewhere (for example the
  agent's own messaging channels) can be heard too, by the people who can chat with that agent and
  manage its connection.

### ✨ Speaking glow

While an agent talks (nearby speech, Read Aloud or Live Voice), a blue edge on its name tag in the
office follows its voice. Each voice has its own meter, so a queued reply, your microphone or
another agent never lights the wrong tag. Calm and reduced motion keep the glow steady.

### 🎙️ Live Voice waits for you to finish

Live Voice used to send what you said after about a second of quiet, so a slow talker or someone
stopping to think was cut off mid-sentence. Now:

- **Live Voice: pause before sending** picks how long it waits: Quick (1 s), Normal (1.6 s, the
  default), Relaxed (2.4 s) or Patient (3.5 s).
- A **blue bar fills** the listening badge while you pause. Start talking again and it clears, and
  you carry on with the same message. Tap the badge to send at once.
- **Wait longer for unfinished thoughts** (on by default) gives you more time when you stop on "and",
  "the", "um" or a comma. With a listening service this may use a little extra transcription
  during pauses; only the finished message goes to the agent.
- **Learn my usual pauses on this device** (on by default) adapts to how you talk. Only pause
  lengths are kept, never audio. **Forget learned pauses** clears them.
- Muting, hiding the page while it listens, or closing the conversation drops what was not sent.

It works with a voice service listening on the server and with the browser's own speech
recognition.

### 🎛️ Choose what voice does, per device (Settings > Voice)

**Speech behavior on this device** separates every voice feature:

- **Enable voice controls and playback** (master switch), **Show dictation**, **Enable Read
  Aloud**, **Enable live conversation**.
- **Interrupt by speaking** (off by default): talk over an answer in Live Voice to stop it and say
  something new. It needs a listening service and microphone access; headphones are recommended so
  the agent does not hear itself. Tapping the badge to interrupt always works.
- Live Voice speaks the answer while it is being written, and only the agent's own words: tool
  output and thinking are never read out.
- **Read Aloud** reads whole long messages reliably, part after part, also with the browser's own
  voice when no voice service is set up; **Stop** cancels the rest.

## Fixes

- **OpenClaw: choosing the default model now switches back.** Picking the agent's default in the
  chat window's model picker cleared the office's choice but left the old model set on the
  OpenClaw session, so the label said default while the session kept the other model. The
  session's own model is now cleared in OpenClaw too.
- **OpenClaw: the default model stays in the picker** even when the provider cannot run it at the
  moment. It is marked "Not signed in at the provider" or "Not available at the provider right
  now", so you still see what the agent is set to and can pick it again.
- **Hermes: sign-in redirects.** Newer Hermes servers can send their sign-in to a different
  address (a public host or a reverse-proxy path), which made the connection fail with "Hermes did
  not start a sign-in". The provider layer now follows those redirects within the same Hermes
  server. A new optional field, **Trusted login address**, is for a Hermes that advertises a
  different, verified login host. Your password is only ever sent to the trusted login address,
  never to an untrusted host or over a downgrade from HTTPS, and renewals keep using the same
  address. Token sign-ins are unchanged. See the
  [Hermes Provider Adapter](https://github.com/eliautobot/my-virtual-office/blob/main/docs/HERMES_PROVIDER_ADAPTER.md#native-sign-in-redirects-current-provider-layer).
- **Phones: Settings tabs swipe.** The row of Settings tabs at the top of the phone layout now
  scrolls sideways with a swipe.

## For administrators

- **`VO_HTTP_BIND_HOST`** (new, optional): the address the office's web server listens on.
  Default `0.0.0.0` (as before). Set `127.0.0.1` when a reverse proxy on the same machine is the
  only way in.
- The office's sounds and music are static files in `app/office-sounds/` and `app/office-score/`
  and are served like the rest of the page. The music can be rebuilt from
  `tools/office-score/compose.py` (numpy and ffmpeg). See [Office sound and music](https://github.com/eliautobot/my-virtual-office/blob/main/docs/OFFICE-SOUND.md)
  and [Office voice behavior](https://github.com/eliautobot/my-virtual-office/blob/main/docs/VOICE-BEHAVIOR.md).
- Third-party notices for the sound effects are in
  [THIRD_PARTY_NOTICES.md](https://github.com/eliautobot/my-virtual-office/blob/main/THIRD_PARTY_NOTICES.md).

## Tests

New offline checks: `tests/test_voice_behavior.mjs`, `tests/test_voice_floor_socket.mjs`,
`tests/test_live_voice_turn_timing.mjs`, `tests/test_chat_model_reset.mjs`,
`tests/test_pl_hermes_auth.mjs` and `tests/test_pl_hermes_redirect.py`, all run by
`tests/run_all.sh`. Browser checks against a running office (set `OFFICE_TEST_URL`, and
`PLAYWRIGHT_PATH` / `CHROME_BIN` if needed) are in `tests/voice-browser/`, `tests/office-sound/`
and `tests/office-score/`.

## Upgrading from 0.13.x

Back up the data folder, then pull and restart:

```bash
docker compose pull virtual-office
docker compose up -d virtual-office
```

Rolling back to 0.13.1 is the reverse (`VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.13.1`);
0.14.0 has no data folder migration. See [Updating](https://github.com/eliautobot/my-virtual-office/blob/main/docs/UPDATING.md).
