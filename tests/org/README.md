# Independent tests of the organization layer

Written from `docs/dev/ORGANIZATION-CONTRACT.md`, not from the implementation. One command starts what a suite needs, runs
it and stops everything:

    tests/tools/org-lab.sh hermes        # once: a scratch Hermes release under /tmp/mvo-org-qa (needs the network)
    tests/tools/org-lab.sh providers     # once, for the suite "providers": a scratch nanobot, MausBot and OpenCode there too (a Codex and an Antigravity program are needed as well)
    tests/tools/org-lab.sh test all      # or one of the suites below, with any pytest option after it

| Suite | File | Needs | What it proves |
|---|---|---|---|
| lab | test_org_lab.py, live_lab.py | any checkout | the lab is sealed: no real home, credential, port or network can be reached; its agents answer from their scripts |
| story | live_story.py | **integrated build** (its fourth test also needs the visuals area) | invitation, orientation, a cross-branch job with a wait, a file, a review by somebody else, a person's approval; declining, asking, handing over, broken blocks, ignored instructions, endless talk |
| faults | live_faults.py | **integrated build** | office crash or restart in the middle, a provider down before or dying during a turn, a takeover half way |
| abuse | live_abuse.py | **integrated build** | forged identities, borrowed keys, wrong credentials, other branches, injected instructions, broken and huge bodies, paths, floods, replays, every forbidden move of a job |
| passcode | live_passcode.py | **integrated build** | with a passcode only a signed-in page is a person: this machine, the office-wide token, an agent's key and any mix of them read and change nothing, cannot approve, cannot move agents between branches and cannot replace the passcode; the agents' own door from another machine |
| browser | live_browser.mjs | **integrated build** | the story at the screen in real Chrome with real clicks: live updates, a question answered in the inbox, text that stays text, a phone of 390 px, 20 people at once, one person with several tabs (pictures: /tmp/mvo-org-qa/browser) |
| groups | live_groups.mjs | **integrated build** | group chats at the screen: agents of four kinds answer in turn, @name, sessions, stop, limits, two windows, two agents with one name, files and pictures both ways, steps and thoughts, approvals and questions, the Library, pins, an export, dictation, a live conversation (the scripted model is the voice service too), deleting a chat (also at OpenClaw), a group and a branch, a phone (pictures: /tmp/mvo-org-qa/groups) |
| providers | live_providers.mjs | **integrated build**, `org-lab.sh providers` | one agent of every provider in one company and one group chat, asked the same: finding its place, a job, files each one takes, chats apart from the person's and from another session, what everybody still knows, Stop, a late answer, a chat lost at the provider, a restart of the office, deleting (pictures: /tmp/mvo-org-qa/providers). Real programs: OpenClaw, Hermes both ways, Codex, OpenCode, Antigravity, nanobot, MausBot; stand-ins with the documented interfaces (orglab/standins.mjs, orglab/scripted-cli): Letta, Agent Zero, Paperclip, Claude Code |
| stress | live_stress.py | app/office_org of the integrated build | 60 agents, 40 branches, 5,000 jobs, 100,000 events, 20 pages, an office hour at 12 times the speed, with limits on memory, threads, files, size and latency (report: /tmp/mvo-org-qa/stress-report.json) |
| upgrade | live_upgrade.py | **integrated build** | a v0.22.0 data folder opened by this build and by v0.22.0 again: nobody contacted, nothing lost |

A live suite never skips. Without its office, or on a build without the layer, it fails and says why. `tests/run_all.sh`
collects only `test_org_lab.py`; the `live_*` files are not picked up by a plain `pytest tests/`.

## Ways to run

- Another checkout (for example the integrated one) with these tests: `ORG_LAB_TREE=/path/to/checkout tests/tools/org-lab.sh test story`
- A lab that is already running: `tests/tools/org-lab.sh start`, then
  `env $(tests/tools/org-lab.sh env) python3 tests/org/run.py abuse -k replay`. ORG_URL is the base URL. The suites refuse
  the ports of real offices and any other machine: they change and break the office they test.
- `--host` (story, faults, abuse, passcode): the same tests on `orglab/host.py`, a small office around `app/office_org` alone.
  Quick, for work on that package. It proves nothing about `server.py`, OpenClaw or Hermes.

## The lab

`org-lab.sh` starts one bubblewrap box with its own network, processes and file system. Inside: an office (pl-office.sh),
an OpenClaw gateway with agents Main and Ops (lab-openclaw.sh), two `hermes serve` backends with Astra and Vega, a Hermes API
server with Nova (lab-hermes-api.sh: the other way an office connects a Hermes), Clara, an agent of the office's own Claude
Code provider behind a scripted stand-in program (orglab/scripted-cli), and the scripted model they all ask
(orglab/model.py; every call is kept in <lab>/logs/asked.jsonl). `orglab/probe.py` runs in the box before
anything starts and nothing starts when it can reach something real or find an agent program of this machine; `org-lab.sh proof` runs it again at any time.
Only the office and the scripted model are opened outside, on 127.0.0.1, inside the ports 19860-19889.

With `ORG_LAB_PROVIDERS=1` (the suite "providers" sets it) one agent of every other provider joins them: Dex, Nano, Maus, Letty, Zero,
Paper, Opal and Gravity.

A test tells a worker what to do next with `lab.script("astra", {...})` (the steps are described in model.py) and reads what
the office sent it with `lab.asked("astra")`. Parts are killed, stopped, frozen and started with `lab.order(...)`.

## Where the contract leaves names open

`orglab/office.py` accepts the few spellings the contract allows for a request, takes a tool's argument names from its own
MCP schema, and reads values in snake or camel case. Rules, states and error codes are never relaxed. When no spelling works
the test fails with ContractGap and lists what it tried.
