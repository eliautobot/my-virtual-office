# Agent PC Architecture

Status: production feature contract  
Applies to: My Virtual Office

## Product intent

Agent PC shows what an agent works on, where it works: the file it has open
right now, the files of its work so far, and its folders. A text can be edited
there. It is not a task dashboard, an approval queue, or a second agent
filesystem.

Three rules hold for every provider:

1. **The provider first.** A file is opened, listed and saved through the
   provider's own file service, the one its own app uses.
2. **The office covers the gaps.** What a provider cannot hand over, take back
   or show is covered by My Virtual Office itself. It is part of the office:
   there is nothing to install, no second service and no setting to make.
3. **Nothing is guessed.** Only a file that was really found is shown, and a
   file that cannot be opened or changed says why.

Every route opens the same window:

- a Preview Bubble opens the relevant resource in the Agent PC;
- an agent character's PC action opens that agent's last PC state;
- an assigned desk monitor opens that agent's PC even when no live preview
  exists.

While an agent works, the window opens on **Live**.

The character action launcher also exposes in-world speech, full chat, and
agent settings. Agents without an assigned desk anchor live Preview Bubbles to
their character.

## Data ownership

Agent PC keeps four kinds of data separate:

| Data | Owner | Persistence |
|---|---|---|
| Home and connected files | Agent provider / user's filesystem | Existing provider or host storage |
| Recent, Sources, Outputs | My Virtual Office index | SQLite under `VO_STATUS_DIR` |
| Saved items | My Virtual Office | Content-addressed copies under `VO_STATUS_DIR/agent-pc/saved` |
| Open tabs and navigation state | My Virtual Office | SQLite per agent |

| Files opened through a provider | Agent provider | Private copy under `VO_PROVIDER_DATA/pc-files` until the file changes (bounded, emptied at start) |

Files are never copied merely because they are listed. Repeated
activity against the same canonical resource updates one indexed row. Only an
explicit Save action creates a durable managed copy.

## Agent lifecycle

An immutable My Virtual Office agent key owns the Agent PC profile. Display
names do not control ownership.

When an agent is created or first discovered:

1. My Virtual Office creates or refreshes its Agent PC profile.
2. The provider's declared workspace becomes the Home root when available.
3. The PC is immediately callable, including when Home is temporarily offline.
4. Existing Home files are browsable but are not bulk indexed.

When an agent is removed or deleted:

1. Its Agent PC profile is archived.
2. New activity tracking stops.
3. Recent metadata, Saved items, and UI provenance remain.
4. Provider or project files are not deleted by Agent PC.

Provider-agent deletion and filesystem deletion remain separate provider
operations. Reusing a display name never inherits an archived profile unless
the immutable provider identity is deliberately reconnected.

## Roots and cross-platform paths

The browser never receives unrestricted host filesystem access. It addresses
resources with an opaque `rootId` and a safe relative path.

Root kinds:

- `home`: the provider-declared workspace;
- `computer`: the computer the agent works on, as its provider sees it. It takes
  full paths, and only of files the agent worked on (or listed by the provider
  below the agent's own folder);
- `connected`: an administrator-approved external root;
- `saved`: My Virtual Office's managed Saved area.

Provider paths are resolved into server-visible paths. A configured mapping is
required when the provider and My Virtual Office use different namespaces:

```json
[
  {
    "id": "windows-projects",
    "label": "Windows Projects",
    "hostPath": "C:\\Users\\you\\Projects",
    "containerPath": "/agent-mounts/windows-projects",
    "readOnly": true
  }
]
```

Configure mappings with `VO_AGENT_PC_PATH_MAPPINGS_JSON`. The container path
must already exist. Agent PC does not mutate Docker mounts at runtime.

Supported deployment patterns:

| Deployment | Access path |
|---|---|
| Native Linux/macOS/Windows server and local provider | Provider workspace path directly |
| Docker and provider on same host | Bind mount plus host/container path mapping |
| Docker Desktop and provider on Windows | Windows host path mapped to a Linux container path |
| Server and provider on different computers | Authenticated Agent Files Connector (transport contract below) |

The included connector transport is capability-based: list approved roots,
enumerate a root, stat/read an allowed file, and stream byte ranges. It does
not expose arbitrary absolute paths or command execution. When disconnected,
cached metadata and Saved items remain visible while live resources show
Offline.

My Virtual Office points at the connector with the same mapping variable:

```json
[
  {
    "id": "remote-windows-projects",
    "label": "Windows Projects",
    "hostPath": "D:\\Projects",
    "connectorUrl": "https://windows-provider.example:8765",
    "connectorToken": "a-long-random-secret",
    "connectorRootId": "projects",
    "readOnly": true
  }
]
```

On the provider computer, copy
`integrations/agent-files-connector.example.json`, set a random token and the
approved roots, then run:

```shell
python app/agent_files_connector.py --config connector.json
```

The connector binds to loopback by default. Remote deployments should use its
TLS certificate settings or a trusted encrypted overlay. My Virtual Office
rejects non-loopback HTTP connectors unless
`VO_AGENT_PC_ALLOW_INSECURE_CONNECTORS=true` is explicitly configured.

The connector is optional. It is for a folder on another computer that no
provider reaches. An agent's own files need neither a mapping nor a connector:
its provider opens them.

## The agent's computer

`app/agent_pc_files.py` asks the provider layer, which answers for every provider
through one contract, `app/provider-layer/server/providers/pc-files.js`. Each
adapter supplies a source (`<provider>/pc-files.js`); its manifest says what it can
(`pcFiles`).

| Provider | Opens | Lists | Takes changes back |
|---|---|---|---|
| OpenClaw | its gateway's session files, any type | its workspace | texts up to 256 KB of the workspace |
| Codex | its app server's file service | any folder | yes |
| Hermes | its file service, for the agent's profile | any folder | yes |
| OpenCode | its server's files, in the project folder | any folder | yes |
| Claude Code | here: the office runs its program | any folder | yes |
| Antigravity | where its program runs, here or over the connection's SSH | any folder | yes |
| nanobot | texts and pictures of its workspace | no | no |
| Agent Zero | any file by its full path | no | no |
| MausBot, Letta, Paperclip, Hermes through its older API | no | no | no |

An agent of the last row keeps a history of the files it names. Connect a folder
to open them.

Where a provider has a file but will not hand it over, or not take it back, the
office may use the file it sees itself (same computer, a mount, a shared
folder). It does so only after the provider's own answer has shown that both are
the same file: same path or known mapping, same size and time, or same bytes. If
that cannot be shown, the file stays read only.

### Opening

- Up to 100 MB. A file is fetched once and kept until the provider reports
  another version.
- Texts, code, Markdown, HTML, pictures, PDF, audio and video are shown by the
  browser.
- Word, Excel, PowerPoint, OpenDocument, RTF, e-mail, ZIP and TAR, notebooks,
  CSV and texts in UTF-16 are shown by the built-in reader,
  `app/agent_pc_view.py`. It uses Python's standard library alone, treats every file
  as hostile (bounded size, depth and count; no scripts, no outside parts, no
  entities) and hands the browser one plain page in a sandbox.
- Anything else gets a card with its size and a download.

### Editing

Any plain text up to 2 MB, in the window, with Save and Undo.

- A save names the version that was opened. If the agent changed the file in
  the meantime, the save is refused and the person chooses: keep my text, or
  take the new version. The person's text is never lost.
- A saved file is read back and compared. Line ends, byte order mark, file mode
  and links are kept.
- A connection with Chat only access changes nothing.
- Only a person who may manage the office can open or save an agent's files;
  an agent's own token cannot.

## The live view

Every provider's steps say which files they work on, from the full arguments of
its tools (`step-files.js`; field `files` on the bus events `tool.start`,
`tool.update`, `tool.end` and `run.end`). Agents the office server runs without the
layer report through `agent_pc_steps.py`. 
Runs that were started outside the office, in the provider's own app or by a
schedule, are followed too, with no chat open:

- **OpenClaw, Hermes, OpenCode:** from their beginning. For a chat nobody has
  open, only the files a step works on are taken from OpenClaw's session events,
  also for steps made inside Code Mode; their words are not.
- **Codex** tells other clients nothing by itself. The office asks every 8
  seconds and then reads the steps the turn has already taken. A turn shorter
  than that can be missed.
- **nanobot, Agent Zero, Antigravity** do not tell the office about work in their
  own programs. What the office asks of them is shown.

`app/agent_pc_live.py` looks each file up where the agent works, puts it into the
agent's work, and keeps what is happening now: which agents are at work, on which
files, the newest first. Pages get it with `GET /api/previews` (`live`), whether a
chat is open or not:

- a bubble over the agent's desk shows the file it works on, and goes 25 seconds
  after the work is done (Settings, Preview bubbles);
- **Live** in the Agent PC follows the agent from file to file and stays where a
  person picks one, until they choose **Follow the agent**.

The field `files` never reaches a browser. Nothing of the live view is stored: it
fills again with the next step.

## Activity ingestion

Meaningful file and source activity can arrive from:

1. explicit `/api/previews` publications;
2. provider events observed by the server (the live view above);
3. the browser chat event stream while connected;
4. future remote connector change records.

All inputs pass through the same classifier and idempotent upsert. The index
distinguishes:

- `source`: read/view/fetch activity;
- `output`: write/edit/patch/generate activity;
- `recent`: the union ordered by last touch;
- `browser`: a live shared viewer, not a filesystem artifact.

Opening, checking or editing a file in the Agent PC is deliberately not
recorded as agent activity. Live version polling is limited to the visible
Preview Bubble resource for each agent and the one actively viewed PC tab;
background and Saved tabs do not continuously probe provider files.

The default retention is 100 recent resources per agent and 90 days. Saved
items never expire automatically. Cleanup never deletes provider-owned files.

## HTTP contract

Agent PC endpoints are rooted at `/api/agent-pc`:

- `GET /api/agent-pc/{agentId}`: profile, roots, recent lists, saved items,
  capabilities, and persisted UI state;
- `GET /api/agent-pc/{agentId}/tree?rootId=...&path=...`: bounded directory
  listing;
- `GET /api/agent-pc/{agentId}/descriptor?...`: safe preview descriptor;
- `GET /api/agent-pc/{agentId}/content?...`: streamed file or Saved content
  (`download=1` as a download, `head=1` only the beginning of a long text);
- `GET /api/agent-pc/{agentId}/view?...`: the built-in reader's page of a file no
  browser can show;
- `PUT /api/agent-pc/{agentId}/file`: `{rootId, path, content, revision}`, saves a
  text over the version named by `revision`; `409` when the file changed;
- `POST /api/agent-pc/{agentId}/activity`: idempotent recent/source/output
  upsert;
- `POST /api/agent-pc/{agentId}/roots`: connect an approved mapping/subfolder;
- `DELETE /api/agent-pc/{agentId}/roots/{rootId}`: disconnect metadata only;
- `POST /api/agent-pc/{agentId}/saved`: save a file snapshot or URL bookmark;
- `DELETE /api/agent-pc/{agentId}/saved/{savedId}`: remove a managed Saved
  item;
- `PUT /api/agent-pc/{agentId}/state`: persist open tabs and navigation state.

## Security invariants

- Every filesystem operation resolves an opaque root plus a normalized
  relative path and verifies the real path remains inside the root.
- Symlink escapes are rejected.
- Credentials are never opened, listed or saved, whoever asks and whatever the
  provider would allow. The list is one file for the provider layer and the
  office server, `app/provider-layer/server/providers/protected-files.json`; a text
  that holds a private key is refused by its content. The office's own data is
  closed too.
- Listings are bounded and skip noisy dependency/cache directories.
- Preview size limits are type-specific and content is served with `nosniff`,
  no-store caching, sandbox CSP, and byte-range support.
- A connected root is read-only when its mapping says so, whatever its mount
  allows.
- A file outside the agent's folders opens only if it is part of the agent's
  work. The browser cannot name any other path.
- External folders are never deleted when an agent is removed.

## UX contract

The expanded window is titled `<Agent Name>'s PC` and contains:

- Live
- Recent
- Sources
- Outputs
- Files (Home and Connected Folders)
- Saved

Files open in tabs in the existing preview surface. Closing a tab closes only
the view. The source file and index remain. Each agent restores its own tabs,
selected section, and last selection.

Connect Folder selects from server-approved mappings and explains missing
Docker/remote connectivity rather than pretending a browser can mount a host
folder. The PC remains usable in a clear offline/read-only state.

## Non-goals

- creating, moving, renaming, or deleting provider files;
- editing Word, Excel and other documents;
- task assignment, approvals, or review workflow;
- cloning every provider workspace;
- silently exposing a whole host filesystem;
- dynamically changing Docker bind mounts;
- treating session deletion as artifact deletion.

## Verification

The focused backend, HTTP, connector, provider-observer, and browser-hub tests
live under `tests/`. Two suites run the real programs, with an empty home each and
no account:

```shell
node tests/test_pl_pc_files_lab.mjs                        # each provider's file service
ORG_LAB_PROVIDERS=1 tests/tools/org-lab.sh start           # a whole office with real agents
tests/tools/org-lab.sh test files                          # live view, opening, editing, at the screen
```

The repeatable load suite is:

```shell
python3 tests/stress_agent_pc.py
```

It exercises bounded large-directory listing, concurrent idempotent activity
upserts, retention, Saved-blob deduplication/cleanup, and persisted tab state.
