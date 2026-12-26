# Updating My Virtual Office

When a new version is out, the office shows a small banner ("Version X is available") and
**Settings > General > Version** says so too. This page explains how to update, how to go back,
and how the check works. Office in Docker, OpenClaw on another computer, or coming from 0.7.x?
Read [approve the office once](#openclaw-in-docker-or-on-another-computer-approve-the-office-once)
and [what changed since 0.7.x](#access-and-security-changes-since-07x) too.

For [0.23.3](RELEASE-NOTES-0.23.3.md), keep your existing data and provider connections. Update the
server and web assets together, then reload any open tabs. Coming from 0.23.0, 0.23.1 or 0.23.2, that is all.

Coming from 0.22.0 or older, read the [0.23.0](RELEASE-NOTES-0.23.0.md) notes too. Two things are set up again, once, if you
used them: [OpenCode and Antigravity](#opencode-and-antigravity-in-agent-providers). Working in
teams and group chats starts empty, and no agent is contacted until you invite one.

## 1. Back up your data first

Everything the office keeps (settings, layout, license, passcode, projects, Agent PC history,
Office life) lives in its data folder: the `vo-data` Docker volume, mounted at `/data`.

Find the volume name, then copy it into a file next to you:

```bash
docker volume ls | grep vo-data
docker run --rm -v <project>_vo-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/vo-data-backup.tgz -C /data .
```

Running without Docker? Copy the folder `VO_STATUS_DIR` points at (for example
`cp -a ./vo-data ./vo-data-backup`).

Since 0.11 the data folder also holds `provider-layer/` (the OpenClaw and Hermes integration's
database) and `provider-layer.key`, the key that seals its secrets. The commands above copy both;
always keep them together: without the key the sealed secrets cannot be read.

Read the release notes of the new version before you update (`docs/RELEASE-NOTES-<version>.md`,
or the release page the banner links to). They say when something needs your attention.

## 2. Update

### Docker Compose with the published image (the default)

The compose file runs `ghcr.io/eliautobot/my-virtual-office:latest`. Pull the new image and
recreate only the office container:

```bash
cd my-virtual-office
git pull                                   # newer compose file and docs
docker compose pull virtual-office
docker compose up -d virtual-office
```

To stay on a chosen version instead of `latest`, set `VO_IMAGE` (in `.env` or on the command
line), for example `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.23.3`.

### Docker Compose, built from the source you checked out

```bash
cd my-virtual-office
git pull
docker build -t my-virtual-office:0.23.3 ./app
VO_IMAGE=my-virtual-office:0.23.3 docker compose up -d virtual-office
```

Use the version you pulled in the tag (it is `VO_VERSION` in `app/server.py`).

`docker compose up -d virtual-office` recreates only the office container. The `vo-data` volume,
your OpenClaw home and any Hermes sidecar are kept.

The Permissions mode you picked for each Claude Code agent (since 0.13.1, kept in
`agent-permissions.json` in the data folder) is kept too: an update never changes it. Since 0.15
a Codex agent's permissions are Codex's own permission profiles, chosen in its chat window and kept
by Codex.

### Plain Python (no Docker)

```bash
cd my-virtual-office
git pull
python3 -m pip install "websockets==17.0.1"   # the version app/Dockerfile installs
# stop the running server (Ctrl+C or your service manager), then start it again:
VO_STATUS_DIR=/path/to/your/vo-data python3 app/server.py
```

Keep the same `VO_STATUS_DIR` and other `VO_*` settings you used before.

Since 0.11, OpenClaw and Hermes need Node.js 22.19 or newer (24 recommended) with `npm` on the
`PATH` (the Docker image includes Node 24). The first start installs the integration's packages
once (`npm ci --omit=dev` in `app/provider-layer`). Without Node, OpenClaw and Hermes stay off and
the office says how to fix it; every other provider keeps working.

## 3. Check that it worked

Open `http://localhost:8090/health` (your port may differ). It answers
`{"ok": true, "status": "running", "version": "..."}` with the new version, and
**Settings > General > Version** shows it too. The first time you open the office after an
update, a "What's new" window lists the changes once.

If the page looks odd right after an update, reload it once (Ctrl+Shift+R) so the browser picks
up the new files.

## OpenCode and Antigravity in Agent Providers

0.23.0 connects both the way their own apps and editors do, from **Agent Providers**. The office's older engines (they
ran the `opencode` and `agy` command lines themselves, inside the office's container) are gone, and so are their settings: the
`VO_OPENCODE_*` and `VO_ANTIGRAVITY_*` variables and the `openCode` and `antigravity` blocks of `vo-config.json` are no longer
read and can be removed. If you used neither, there is nothing to do.

1. **OpenCode** needs OpenCode 2. Update it on the computer with your project, start its server there with a password and add it
   under **Agent Providers > Add provider > OpenCode**: [OpenCode in Agent Providers](OPENCODE_PROVIDER.md).
2. **Antigravity**: add it under **Agent Providers > Add provider > Antigravity**, one connection for each project folder. An office
   in Docker reaches the Antigravity of its own computer over SSH: [Antigravity in Agent Providers](ANTIGRAVITY_PROVIDER.md).
3. The older agents' desks, looks and journals carry over: OpenCode's general agent takes the desk of "OpenCode Main", and one made
   in the office takes its own again when OpenCode has an agent of that name. An Antigravity connection takes the desk of the older
   agent that worked in a folder of the same name. The folders of the older agents
   (`/data/opencode-agents`, `/data/antigravity-agents`) are left as they are.

## Upgrading to 0.15: Codex in Agent Providers

0.15 connects Codex the way Codex's own apps do, through its app server, from **Agent Providers**.
The office's older Codex engine (it ran Codex itself, inside its container, from a mounted
`~/.codex`) is gone, and so are its settings: the `VO_CODEX_*` variables and the `codex` block of
`vo-config.json` are no longer read and can be removed.

1. Update the office as above (the new compose file drops the old Codex lines).
2. Open **Agent Providers > Add provider > Codex** once and pick where Codex runs: **this
   computer**, **another computer over SSH** (Windows too, with its OpenSSH server) or **an app
   server address**. Add one connection per computer. Details, including the two mounts "this
   computer" needs when the office runs in Docker, are in [Codex in Agent Providers](CODEX_PROVIDER.md).
   With the office in Docker, "another computer over SSH" pointed at the host itself
   (`host.docker.internal`, or `127.0.0.1` with host networking) also works and needs no mounts.
3. The first connection's general Codex agent takes the office id `codex-main`: the older agent's
   desk, look and journal carry over. Chats the older engine made are Codex threads, so they show in
   the native agent's chat list.

Codex 0.163 or newer is needed on each computer. Nothing else changes: the data folder is read and
written as before, and there is no migration step.

The office's own 0.10 OpenClaw and Hermes path (`VO_PROVIDER_LAYER=0`) was removed too: the
provider layer (the default since 0.11) is the only path. An office that still sets
`VO_PROVIDER_LAYER` just ignores it.

## OpenClaw in Docker or on another computer: approve the office once

Who needs this: offices that reach OpenClaw over a network instead of on the same computer. That
is the standard Docker Compose install (the office dials `ws://host.docker.internal:18789` over
Docker's bridge network) and any office pointed at a gateway on another machine. Offices on the
OpenClaw computer (plain Python, or Docker with `network_mode: host` and `ws://127.0.0.1:18789`)
are not affected: nothing changes, no pairing, no new file.

Why: current OpenClaw gives a connection that only shows the gateway token, no permissions at all,
unless it comes from the gateway's own computer. Older office versions then said "Connected" while
chat and the agent list were empty. The office now connects the way OpenClaw documents for other
computers: as a device that you approve once.

What to do after the update:

1. Open **Agent Providers** (Providers in the office menu). The OpenClaw connection says
   "Waiting for approval" and shows a command like `openclaw devices approve 1a2b3c4d-...` with
   a Copy button. The setup wizard's OpenClaw step shows the same card (and lists the agents once
   you approved).
2. Run that command on the OpenClaw computer (or approve the pending request in OpenClaw's
   Control UI, where the office is listed as "My Virtual Office"). `openclaw devices list` shows
   the request if you lost the command.
3. Within a few seconds the office connects by itself and Agent Providers shows "Connected ·
   OpenClaw" with OpenClaw's version. Chat, the agent list and presence work again, and so do the
   office's own OpenClaw features (New agent, the skills workshop, the gateway restart after a
   model or key change): they all use this one approved connection, so OpenClaw never shows a
   second request. The approval is kept when either side restarts.

How it works since 0.11 (the integration copied from My Virtual World, on by default):

- The office's device and OpenClaw's device token live in the integration's database,
  `provider-layer/next.db` in the data folder, sealed with `provider-layer.key` next to it. Back
  up both together (section 1): without the key the device cannot be opened and you approve the
  office again. A 0.10 `openclaw-device.json` is taken over once at the first 0.11 start, so an
  office paired with 0.10.1 stays paired; after that the file is no longer used.
- On the OpenClaw computer (a loopback address) the office signs in with the gateway token alone,
  as before: no device, nothing to approve.
- After pairing, the office forgets the gateway token or password and signs in with its own
  device token.
- The compose default `ws://host.docker.internal:18789` works. OpenClaw's client sends a token
  over plain `ws://` only to a private address, so the office dials the address behind that name
  (your saved address stays as you entered it). For a gateway on another computer use its private
  IP, a `.local` or `.ts.net` name, or `wss://`.
- OpenClaw 2026.7.x works too (chat, the model list, chat history, agent names), on the same
  computer and from Docker; 2026.7.1-2, 2026.9.6 and 2026.11.2 were tested.
- A fresh install: the gateway token you enter in the setup wizard (or the one the office reads
  from `openclaw.json`) becomes the OpenClaw connection in Agent Providers by itself, once, while
  there is none yet. If you remove that connection in Agent Providers, it stays removed.
- If the device is removed in OpenClaw (or its token expired), Agent Providers says so: press
  **Edit** and enter the gateway token again to pair anew.
- In Docker the office runs as root. When the data folder is a folder you own (a bind mount),
  `provider-layer/` and `provider-layer.key` keep your ownership like the office's other files
  (`agent-pc/`, `office-life/`, `projects-md/` and the rest), so you can back them up and manage
  them without `sudo`.

Since 0.15 the provider layer is the only OpenClaw path: 0.10's own OpenClaw client
(`VO_PROVIDER_LAYER=0`) was removed. A 0.10 `openclaw-device.json` is taken over once, as above.

Good to know:

- The office connects as a backend client with the gateway token. It no longer needs the Control
  UI settings 0.7.x wrote into `openclaw.json` (`gateway.controlUi.allowInsecureAuth`,
  `dangerouslyDisableDeviceAuth` and the office's own `allowedOrigins` entry). Current OpenClaw
  refuses `allowInsecureAuth` ("config reload skipped (invalid config)"). When the office finds
  these settings it says so at start and on the office page,
  with two choices: **Clean it up for me** (Full access and the passcode; the office keeps a
  backup `openclaw.json.vo-backup-<time>` next to the file, private to its owner, and edits plain
  JSON files only) or **I will run `openclaw doctor --fix`**. It never edits on its own.
- On the OpenClaw computer, OpenClaw 2026.7, 2026.9 and 2026.11 were tested and give the office full
  permissions with nothing to approve.
- From Docker's bridge network or another computer, OpenClaw must offer device pairing (it sends a
  connect challenge; tested with OpenClaw 2026.7.1-2, 2026.9.6 and 2026.11.2). An OpenClaw too old for that
  cannot pair, and the office says so instead of showing "Connected".
- Older OpenClaw (2026.7) does not sort task lists for the office; the office sorts them itself,
  so the tasks panel works there too. OpenClaw 2026.11 removed its background task list; the tasks
  panel says so, and subagents still report back in the chat.

### Chat and voice since 0.12

- **One chat window for every agent:** OpenClaw, Hermes, Codex, Claude Code, OpenCode,
  Antigravity and built-in agents all chat in the window that came with the integration. The chat a
  0.7.x browser had chosen is carried over once. The older chat window is only used when the
  integration cannot start (no Node.js).
- **Voice moved to Settings > Voice** and is free for everyone. The Whisper address of 0.7.x
  becomes a "Whisper server (this network)" listening service there, carried over once and only
  when the office used it (Whisper switched on, or `VO_WHISPER_URL` set). Browsers only allow the
  microphone on `https://` or on `localhost`; over plain `http://` to another computer's address
  the microphone button says so when pressed.

### Access and security changes since 0.7.x

- **Public domain names:** behind a reverse proxy on a public domain, list the name in
  `VO_ALLOWED_HOSTS` (comma separated, for example `VO_ALLOWED_HOSTS=office.example.com`; a
  leading dot such as `.example.com` covers its subdomains) or set a passcode. Otherwise every
  request answers 403 "This office does not answer to that host name". IP addresses,
  `localhost`, single-word names and private names such as `.local`, `.lan`, `.internal` or
  `.ts.net` always work.
- **No CORS:** other web pages can no longer read the office API from a browser (0.7.x answered
  every request with `Access-Control-Allow-Origin: *`). Scripts, agents and the office's own pages
  are not affected.
- **Cross-site writes are blocked:** a change sent by a page from another site answers 403
  `cross_site_blocked`. Requests without an `Origin` (scripts, agents) still work.
- **Port 8091 is off by default:** the office's own pages reach OpenClaw through the office server
  (`/api/openclaw/...`), so the raw gateway tunnel on `VO_WS_PORT` (8091) no longer opens. Only a
  tool that dialled `ws://<office>:8091` itself needs it: set `VO_OPENCLAW_BROWSER_TRANSPORT=direct`
  to bring back the old way.
- **Optional passcode** (setup wizard or **Settings > Security**, off by default): browsers on
  other devices sign in once; the office computer itself never needs it. Agents on other machines
  or in other containers then send the agent API token (`Authorization: Bearer <token>` or
  `X-Virtual-Office-Token: <token>`), shown in Settings > Security or fixed with
  `VO_AGENT_API_TOKEN`. With Docker's bridge network, list the bridge address in
  `VO_TRUSTED_CLIENT_IPS` (often `172.17.0.1`) so agents on the host skip it. See the README.
- **Hermes Desktop is replaced by Agent Providers:** the `VO_HERMES_DESKTOP_*` variables and the
  port scan are gone; add Hermes in Agent Providers (its **Find** button). Your existing Hermes API
  server connections keep working. `POST /api/hermes/desktop/discover` answers 410 and names
  `POST /api/agent-providers/detect`.

### File permissions in the data folder

- 0.7.x opened the data folder to everyone (`chmod 777` on `/data`, `666` on every file) at each
  container start. The office no longer does that.
- Files with secrets (`vo-config.json`, `access.json`, `agent-providers.json`,
  `provider-secrets.json`, `openclaw-device.json`, the media and proxy keys) are made private:
  mode 0600, or 0640 when the file's group could already read it. Their owner and group never
  change, so a data folder you own stays readable by you even though Docker runs the office as
  root. New secret files take the owner of the data folder.
- Since 0.12 this is checked at every start, for those files, their backups (`.bak`, `.pre-hp`,
  `.pre-pl`), `license.json`, `provider-layer.key` and `provider-layer/.principal-secret`, so a
  trip back to 0.7.x (which opens them all again) is undone by the next 0.12 start. The data
  folder itself and `provider-layer/` lose access for everyone else and write access for their
  group (0700, or 0750 when their group could already list them), when the office runs as root
  or as their owner; the log names what it made private.
- Since 0.11 the same goes for `provider-layer/` and `provider-layer.key`: in Docker with a data
  folder you own, the OpenClaw and Hermes integration runs as that folder's owner, so its
  database and key are yours to back up (keep them together). Files an earlier 0.11 start
  made as root are given back to the folder's owner at the next start. One exception: when an
  older office left its own files readable by root only, the first 0.11 start (the one that
  takes over 0.10's connections) runs the integration as root and gives its files back when it
  stops.
- Since 0.11 the office's other folders and files in a data folder you own are yours too
  (`agent-pc/`, `office-life/`, `projects-md/`, `layouts/`, `presence-snapshot.json` and the
  rest): what the office makes there takes the owner of the folder it is made in, so you can
  move, edit or delete them without `sudo`. Folders and files there owned by root (an earlier
  start's, or a folder Docker made as root for a bind mount) are given back at start (its log
  says how many). Secret files directly in the data folder
  that an older office made as root keep their owner, as above. A data folder owned by root
  (Docker's default named volume) stays as it is. Files written by the agent programs the office
  starts (Claude Code) in their folders there are still made as
  root while they run; the next start gives them back.
- Tools on the host that wrote into a root-owned Docker data folder only because it was open to
  everyone (for example `office.py` run on the host) need the right owner now. Either run the
  container as your own user (`user:` in `docker-compose.yml`, `PUID`/`PGID` in `.env`) and give
  the existing volume to that user once, with the office stopped:

  ```bash
  docker volume ls | grep vo-data
  docker run --rm -v <project>_vo-data:/data alpine chown -R 1000:1000 /data
  ```

  (use your own `id -u`:`id -g`), or run those tools inside the container
  (`docker exec virtual-office ...`).

## Rolling back

Point `VO_IMAGE` at the older version and recreate the office container:

```bash
VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.7.4 docker compose up -d virtual-office
```

Without Docker: `git checkout v0.7.4` (or the tag you came from) and start `app/server.py`
again.

Checking out an older git tag alone does not change a running Docker image. If the older version
has trouble with data written by the newer one, stop the office and restore your backup:

```bash
docker compose stop virtual-office
docker run --rm -v <project>_vo-data:/data -v "$PWD":/backup alpine \
  tar xzf /backup/vo-data-backup.tgz -C /data
docker compose up -d virtual-office
```

This puts every backed-up file back as it was. Files the newer version added stay, and the older
version ignores them.

Limits of going back:

- **From 0.23 to 0.22:** 0.22 reads the same data. It does not know the work in teams, its jobs and group
  chats (`organization/` in the data folder) nor OpenCode and Antigravity in Agent Providers, and
  leaves them alone: back on 0.23 they are there again. Its own older OpenCode and Antigravity
  engines work only with their `VO_OPENCODE_*` and `VO_ANTIGRAVITY_*` settings, so keep a note of
  them if you may go back.
- **From 0.12 to 0.11 or older:** looks, moves and the pet are saved as they are, but an older
  build only knows its own lists. There a new hair style may show as no hair, a new pet kind shows
  as the lobster, and new tops, neckwear, costumes, hats, moves, the pet bed and the food bowl may
  not show. Back on 0.12 they are all there again, unless you changed that agent's look (or the
  pet) in the older build.
- **From 0.11 to a 0.10.x build** (0.8 to 0.10.1 were not published as GitHub releases): 0.11 leaves
  the 0.10 files in place (`agent-providers.json`, `provider-secrets.json`, `openclaw-device.json`;
  `.pre-pl` copies too), so 0.10 finds its OpenClaw and Hermes connections and its pairing again.
  Connections added or changed in 0.11 live only in `provider-layer/` and are not seen by 0.10.
  (0.11 to 0.13 could also run 0.10's path with `VO_PROVIDER_LAYER=0`; 0.15 removed it.)
- **To 0.10.0 or older:** `openclaw-device.json` is ignored (harmless to keep) and those versions
  cannot pair, so from Docker's bridge network they show "Connected" again without permissions.
  The approved device stays listed in OpenClaw until you remove it
  (`openclaw devices remove <deviceId>`).
- **To 0.7.x:** it reads the upgraded data (furniture and Hermes `serve` connections it does not
  know are skipped), but it has no passcode, so the office is open to everyone who can reach its
  port again, and its Docker entrypoint opens the data folder to everyone again. It cannot
  connect to current OpenClaw at all; with an older OpenClaw it relies on the `openclaw.json`
  settings described in "What the office needs from OpenClaw". If you removed them, the backup
  `openclaw.json.vo-backup-<time>` next to `openclaw.json` has them.

## How the update check works

- While the office is open in a browser, the office server asks GitHub for the latest release of
  `eliautobot/my-virtual-office` about twice a day
  (`GET https://api.github.com/repos/<repo>/releases/latest`).
  It sends nothing about your office: just that request with a `My-Virtual-Office/<version>`
  user agent. Drafts and prereleases are never offered.
- The answer is kept for 12 hours, a failed check for 1 hour, so an offline office or a GitHub
  rate limit does not cause repeated requests. **Check now** in Settings asks again, at most once
  a minute.
- Closing the banner hides it for that version for 24 hours in that browser.
- Turn the check off in **Settings > General > Version** ("Tell me when a new version is out"),
  or for the whole server with the environment variable `VO_UPDATE_CHECK=0`. Then no request is
  made at all.
- `VO_UPDATE_REPO=owner/name` checks a fork's releases instead.
