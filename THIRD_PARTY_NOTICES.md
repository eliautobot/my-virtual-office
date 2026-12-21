# Third-party notices

My Virtual Office is licensed under the GNU AGPL-3.0-or-later (see [LICENSE](LICENSE)). It includes or installs the
third-party components below, each under its own licence. The licence text of each one ships with it at the path shown.

## In this repository

| Component | Version | Licence | Where | Licence text |
|---|---|---|---|---|
| marked (Markdown parser) | 15.0.12 | MIT | `app/marked.min.js` | header of the file |
| Ed25519 reference code (RFC 8032, section 6) | RFC 8032 | Simplified BSD (IETF Trust) | `app/ed25519_ref.py` | header of the file |
| Inter font (latin and latin-ext subsets) | web subset | SIL Open Font License 1.1 | `app/fonts/`, `website/fonts/` | `OFL-Inter.txt` next to the fonts |
| Press Start 2P font (latin and latin-ext subsets) | web subset | SIL Open Font License 1.1 | `app/fonts/`, `website/fonts/` | `OFL-PressStart2P.txt` next to the fonts |

The fonts are WOFF2 web subsets: latin and latin-ext in `app/fonts`, latin only in `website/fonts`.

## Provider marks

The icons in `app/provider-marks/` identify compatible platforms, not endorsements.
The names and marks belong to their owners. See [sources](app/provider-marks/SOURCES.txt),
[Lobe Icons license](app/provider-marks/LobeHub-LICENSE.txt) and
[upstream notices](app/provider-marks/PROJECT-NOTICES.txt). The office serves these files
locally and does not send provider connection details to an icon service.

## Office sound and music

- **Sound effects** (`app/office-sounds/`): generated for My Virtual Office with the ElevenLabs sound-effects model
  (`eleven_text_to_sound_v2`) and mastered for the office. Sound effects created with ElevenLabs. Every file's prompt,
  origin and SHA-256 is listed in [docs/office-foley-provenance.json](docs/office-foley-provenance.json). Nothing is
  generated while the office runs.
- **Background music** (`app/office-score/`): instrumental loops generated for My Virtual Office with the ElevenLabs
  music model (`music_v2_5`) and made into seamless loops by `tools/office-score/generate.py`. Music created with
  ElevenLabs. Every file's prompt, model, song id and SHA-256 is listed in
  [app/office-score/provenance.json](app/office-score/provenance.json). Nothing is generated while the office runs.

## Apps built into the office

| Component | Version | Licence | Where | Licence text |
|---|---|---|---|---|
| Host-Caster web app (office copy) | see `app/apps/hostcaster/bundle/office.json` | AGPL-3.0 | `app/apps/hostcaster/bundle/` | [app/apps/hostcaster/LICENSE](app/apps/hostcaster/LICENSE); the open-source packages built into it: [app/apps/hostcaster/THIRD_PARTY_LICENSES.txt](app/apps/hostcaster/THIRD_PARTY_LICENSES.txt) |

Host-Caster is a separate program (https://github.com/eliautobot/host-caster), shipped with the office as a built copy
and run in its own window. Its source is Host-Caster 0.1.26 plus
[tools/hostcaster-office/office-shell-app.patch](tools/hostcaster-office/office-shell-app.patch) (see
[app/apps/hostcaster/README.md](app/apps/hostcaster/README.md)). The Host-Caster name, logo and icon are not covered by
the AGPL. Its account, plans and online service are Host-Caster's own (https://host-caster.com).

## Installed when the image is built

| Component | Version | Licence | Where in the image | Licence text |
|---|---|---|---|---|
| Node.js | 24 (from `node:24-slim`) | MIT, with the bundled licences listed in its LICENSE | `/usr/local/bin/node` | `/usr/share/doc/nodejs/LICENSE` |
| Provider layer npm packages (`@openclaw/gateway-client`, `@openclaw/gateway-protocol`, `typebox`, `ipaddr.js`, `ws`, `@novnc/novnc`) | pinned in `app/provider-layer/package-lock.json` | MIT; noVNC MPL-2.0 | `/app/provider-layer/node_modules/` | each package's own folder; see [app/provider-layer/THIRD_PARTY_NOTICES.md](app/provider-layer/THIRD_PARTY_NOTICES.md) |
| Python `websockets` | 17.0.1 | BSD-3-Clause | the image's Python site-packages | the package's own metadata |

Running without Docker installs the same npm packages with `npm ci --omit=dev` in `app/provider-layer`, and Node.js
comes from your own system.

## Code adapted from My Virtual World

`app/provider-layer` (the OpenClaw and Hermes provider layer) was copied from My Virtual World by the same authors and
relicensed under this project's AGPL-3.0 notice. See [app/provider-layer/ORIGIN.md](app/provider-layer/ORIGIN.md).
