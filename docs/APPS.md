# Apps built into the office

Apps open in a window of their own inside the office, from an icon in the office's top-left corner. The first is
**[Host-Caster](https://host-caster.com)**, an AI radio: your music, with AI hosts talking between the songs. It ships
with the office (no extra install) and updates itself from host-caster.com.

## Host-Caster

- **The icon** sits in the office's top-left corner. It glows while Host-Caster plays (red by default) and glows
  brighter while its host talks; hovering it says what is playing. Right-click (or long-press) for Open and Stop.
- **The window** moves by its title bar and resizes from its edges and corners; it remembers where you left it, per
  browser. On a phone it opens full screen. Closing it keeps the music playing (the icon keeps glowing); **Stop**
  ends it.
- **Your own account.** Sign in to Host-Caster in its window with your Host-Caster account (an email code works
  everywhere). Each person using the office signs in to their own; your plan, stations, hosts and settings are
  Host-Caster's own, and the office never sees your sign-in. Everything Host-Caster offers works as in its other apps.
- **With the office's sound:**
  - the office's background music pauses while Host-Caster plays and comes back when it stops;
  - while an agent speaks in the office (around the office or in the chat window), Host-Caster plays quieter, its host
    included: 15% of its volume by default, set by **Host-Caster volume while agents talk** (0-50%).
  Both are switches in **Settings > Apps > Host-Caster**, per browser.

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
```

Code: `app/vo_apps.py` (server), `app/vo-apps.js` and `app/vo-apps.css` (icon, window, settings), the copy itself in
`app/apps/hostcaster/bundle` (licence, source and rebuild: [app/apps/hostcaster/README.md](../app/apps/hostcaster/README.md)).
The window and the office talk with `postMessage` (protocol 1: ready, status, duck, hello, pick-folder,
open-settings), same origin only.

### Tests

- `python3 -m pytest tests/test_vo_apps.py`: routes, access, music folders and ranges, the relay's address rules,
  updates (size, SHA-256, safe unpacking, newest wins).
- `PLAYWRIGHT_CORE_PATH=... node tests/apps/browser.mjs <office url> ui`: in a real browser against a disposable office:
  the icon, glow, the dip while an agent talks and its slider, the office music held, close and reopen, move and
  resize, Stop, Settings > Apps, and the phone's full-screen window.
