# Radio Studio review tools

These render the dance moves and the Radio Studio with the office's own drawing code, in real Chrome, on the test
office from `tests/radio/lib.mjs`. They are for reviewing how things look: every frame lands exactly on a beat
grid, and the mp4s have a drum click on the beats. They need `PLAYWRIGHT_CORE_PATH` (playwright-core) and Chrome,
plus ffmpeg for the reels (`FFMPEG=` to point at one). The 3D tools start Chrome on the graphics card (`gpu.mjs`);
the software renderer works too, but slowly.

| tool | what |
| --- | --- |
| `reel-moves2d.mjs <out.mp4> [moves] [fps]` | every move, classic look, 2 bars at 120 BPM: front, both sides, back and seated |
| `reel-moves3d.mjs <out.mp4> [moves] [fps]` | every move in 3D, three dancers in step for 3 bars, the view turning once round them; `YAWS=0,-35` (env) instead plays each move once per fixed view, `ZOOM=1` closer |
| `reel-studio.mjs <out.mp4> [2d\|3d] [fps]` | the studio through a show (quiet, mellow, dance with a build and a drop, rock, a talk break, reduced motion), fed by Host-Caster's test double on Playwright's fake clock |
| `sheet2d.mjs <out.png \| dir/> [moves] [phases] [scale] [views]` | frame-by-frame sheets of the moves (8 beat phases per view); `GROUP=4` puts four moves per sheet |
| `sheet3d.mjs <dir/> [moves] [yaws] [phases]` | the same in 3D: a row of dancers caught at the phases of a move, at several turns |
| `contact.mjs <reel.mp4> <out.png> <every s> [cols] [width]` | a contact sheet of a reel |
| `click.mjs`, `encode.mjs`, `gpu.mjs` | the drum click (WAV), the ffmpeg encoder and contact sheets, Chrome's GPU flags |

The reels made for 0.16 are in the workspace's `media/radio-studio-review/`.
