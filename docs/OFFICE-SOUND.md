# Office sound and music
Settings → Sound applies immediately, per browser/device. General volume and master mute include agent speech; Effects and Ambience are independent. Native browser speech takes positive volume changes at the next utterance segment; muting stops it. Ambience is steady air and weather at the nearest audible weather window, not a canned office conversation. Games/pets/celebrations have a switch. Local alerts and layout-save sounds are opt-in. Background music has its own slider (0 = off), a current title and Next track. While Host-Caster is in the office (Settings > Apps), a **Host-Caster** slider sets its level in the office's mix (times General volume; Mute silences it); its dip while agents talk applies on top. The same setting is on the Host-Caster window itself (its volume pill, see [APPS.md](APPS.md)): either one moves the other. Tap/click the office once after refresh to unlock audio.

## Runtime
- office-sound.js: lazy same-origin decoded buffers; no provider calls. Master/FX/air buses, speech ducking, microphone exclusion, replay/hidden-tab suppression, origin-scoped tab ownership (focused-window fallback), bounded concurrent voices. Inputs outside earshot are discarded.
- office-sound-world.js: projects sources with the same camera as speech in plan and turned views, attenuates through grid walls, reads painted floor materials in visible overlay order. Samples motion from fixed simulation steps. New actors and resumed scenes establish history instead of playing old contacts.
- game.js: confirmed machine service, completion/cancellation, physical furniture reactions, food arriving at desks, plane launch/catch, paddle/table contacts, dart landing and a laugh beat. Actor hooks handle typing, page and chair contacts, signature moves, pet tricks, bed and bowl. No invented speech, status beeps, sound for signs changing, or door sounds at an open passage.
- office-life/*: courier knock and envelope, actual handoff, high-five, project/tournament applause, explicit newspaper opening; fresh needs, desk alarms and stand-ups can make a local alert. Silent seasonal and birthday decorations are intentional: hydration, time scrubbing, static poses and automatic layout loading are not audible events.
- provider-layer/client/js/ui/voice.js: applies master to configured output and browser speech; microphone capture suppresses only the environment, not speech. Foley never connects to the voice meter.
- The effect recordings were generated once, offline, with the ElevenLabs sound-effects model and mastered for the office; prompts, origin and SHA-256 of every file are in office-foley-provenance.json (next to this file). The game laughs have a newer pair (`laugh-f-approved`, `laugh-m-approved`); the older numbered takes are kept for reference and are not played. No credential in browser or assets; no online generation at playback.

## Checks
Run tests/office-sound/playback.cjs in a disposable Chromium context with OFFICE_TEST_URL (default http://127.0.0.1:8090), PLAYWRIGHT_PATH and CHROME_BIN set. Repeat with OFFICE_3D=1 for the turned view. mix.cjs decodes the bank, checks the voice bus, replay and tab handoff. Existing tests/voice-browser/speaking-tags.cjs checks independent speaker meters. These are playback/graph checks, not a physical-device listening test.

## Soundtrack
Eighteen instrumental loops, three for each real-time clock range: dawn 05–07, morning 07–11, midday 11–14, afternoon 14–18, evening 18–22 and night 22–05 (browser local time, like the office wall clock, not the accelerated sky preview). A warm piano leads every piece, with soft 16-bit and 8-bit game sounds around it (rounded square and triangle melodies, gentle pulse arpeggios, chip bass, little bit-crushed bells), low in the mix. Each range mixes a very calm piece, a lightly playful one and one with a gentle bounce, all at background level so it can play all day. Once unlocked, default music volume is 32%. Music is a separate bus from Effects and Ambience; all three dip while an agent speaks and share master volume, microphone protection, replay suppression and tab ownership.

| Clock range | Tracks |
|---|---|
| Dawn | Pixel Sunrise, Kettle Steam, Save Point |
| Morning | Coffee Quest, Inbox Meadow, Little Victories |
| Midday | Lunch at the Inn, Sunlit Sprites, Courtyard Fountain |
| Afternoon | Deep Work Dungeon, Paper Planes, Slow Afternoon |
| Evening | Lantern Hour, Harbor Lights, Hearth and Pixels |
| Night | Quiet Keys, Starfield Lullaby, Moonlit Terminal |

Runtime: app/office-score.js; recordings: app/office-score/. Each loop (58–88 s) plays twice, then crossfades into another track of the same range (shuffled, recently played tracks avoided, occasionally a neighbouring range near a boundary). A clock change waits for the end of a phrase, then crossfades. Tracks are fetched on demand, not as an album. Next track skips the wait. Clearing the music slider pauses just this bus. An app playing its own music (Host-Caster, see [APPS.md](APPS.md)) pauses the soundtrack while it plays. Background music uses no provider calls.

The loops were generated once, offline, with the ElevenLabs music model (`music_v2_5`, instrumental) and made seamless by tools/office-score/generate.py: the loop's start and end are the best-matching calm moments of the piece, joined with a 1 s equal-power crossfade, at -20 dBFS RMS. Every file's prompt, model, song id, loop points and SHA-256 are in app/office-score/provenance.json. No credential in the browser or the assets; nothing is generated while the office runs.

Checks: `python3 tools/office-score/verify_audio.py` (hashes, lengths, levels, catalog; numpy and ffmpeg). `node tests/office-score/transport.cjs app/office-score.js` (clock ranges, rotation, two plays per track, shuffle, crossfades, pause/resume); `tests/office-score/browser.cjs` takes OFFICE_TEST_URL and PLAYWRIGHT_PATH. To remake or add a track: `ELEVENLABS_API_KEY=... python3 tools/office-score/generate.py --out <scratch folder> [id ...]`, listen to the previews it writes, then copy the loop in and run the checks.
