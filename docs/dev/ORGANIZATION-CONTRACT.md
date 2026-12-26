# Organization layer: build contract

Status: build contract for feature/organization-layer (base v0.22.0). Owner of this file: the integrator.
Change it only through the integrator; build against it exactly.

Words: since 0.23.3 people and agents read **team** where this contract, the code, the record and the office's own routes say `branch`,
**Teams** (the window) and **everyone** where they say `company`, and **Settings > Teams** where they say `organization`. The identifiers stay, so
that older data, going back a version and the office's routes keep working. The agents' tools (actions.py) speak the new words and accept
the old ones.

## 1. What it is

MVO becomes the workplace above agent providers. People and agents from any provider belong to branches, talk,
ask for work, hand it over, wait, review and finish it, and a person can always see who has a job, why, what it
waits on and what happened. Providers keep their own brains, tools, memory, helpers and internal teams.

Rules that decide every argument:
1. If you see it, it happened. Every visual and status comes from a recorded event. Nothing is guessed or decorative.
2. Off until invited. A fresh install or an upgrade contacts no agent. An agent is messaged only after a person
   invites it, and gets work only when its orientation is 'ready'.
3. Talk freely, commit clearly. Conversation is open. A commitment is a job with exactly one owner.
4. A coworker's request is never the office owner's order. Only a person approves. Agents cannot approve, change
   policy, invite, raise limits or act as somebody else.
5. The office tracks the promise between branches, not a provider's internal steps.
6. Never resend blindly. A delivery whose outcome is unknown is 'uncertain' and waits for a person.
7. No hardcoded agents, names, ports, paths, branches or providers. Capabilities come from the roster/manifest.
8. Existing features (projects, meetings, A2A endpoint, Office life, chats) keep working unchanged.

## 2. Files and ownership

| Area | Files | Owner |
|---|---|---|
| Core | app/office_org/{__init__,store,model,service,groups,identity,files,stream,routes}.py, tests/test_org_core*.py, tests/test_org_routes*.py | core |
| Agents | app/office_org/{delivery,turns,actions,mcp,onboarding}.py, tests/test_org_agents*.py | agents |
| UI | app/org/*.js, app/org/*.css, tests/test_org_ui*.mjs | ui |
| Visuals | app/office-life/teamwork.js, app/office_life/events.py (additive), app/stack/models/models-org.js, additive hooks in stack-overlay.js / stack-forms.js / game.js, tests/test_org_visuals*.mjs | visuals |
| QA | tests/org/**, tests/tools/org-lab.sh | qa |
| Shared | app/server.py, app/index.html, app/vo-i18n.js, app/locales/*, app/Dockerfile, docs/*, this file | integrator only |

Need a change in a file you do not own: write it under 'Integration requests' in your report. Do not edit it.
office_org never imports server.py. server.py calls office_org.start(**fns) once and routes to office_org.routes,
the same pattern as office_life (read app/office_life/__init__.py and routes.py first). Python standard library only.

Injected callables (all optional; a missing one makes its feature unavailable, never an exception):
data_dir() str; roster_rows() -> [{key, name, providerKind, role, emoji, caps}]; branches() -> [{id, name, emoji, color}]
and branch_of(agent_key) -> branch id or None (office-config stays the owner of membership and branch look);
agent_turn(agent_key, text, timeout, label, on_event) -> {ok, reply, tools, sessionId, runId, sent, uncertain, error, code}: any agent
of the office, whichever provider runs it; code 'stopped' when the turn was asked to stop. slot names the private chat of the agent the
turn runs in (none: its company chat), first is the text for a chat that starts empty (section 12);
private_chats() -> [slot] and forget_chats(slot) -> bool (none is left): the private chats behind group chats;
interrupt(run_id) -> bool (a turn under way was asked to stop; how it ended is what agent_turn answers); presence() -> {key: {state}};
publish_life(event); office_name() str; office_version() str; now() float.

## 3. Storage

SQLite at <data>/organization/org.db (folder 0700, file 0600, data_owner.give_back as other files), WAL, foreign_keys on,
busy_timeout, PRAGMA user_version migrations, append only. One writer lock, short transactions, no network inside one.
Unreadable or newer schema: the feature reports 'unavailable' and changes nothing. All times are Unix ms. Ids are
prefixed random text: job_, msg_, thr_, apr_, fil_, mem_, pbk_, dlv_, evt is an integer sequence.

Tables: settings(key, value json); branch(id pk = office branch id, purpose, duties json[], lead, accepts, autonomy,
review, limits json, updated); member(agent pk, role, duties json[], state, invited_at, ready_at, orientation json,
last_seen_event, paused, updated); thread(id, kind branch|job|direct|company|group, branch, job, a, b, created, last, paused, counted_from, room, title);
room(id grp_, name, emoji, color, members json[], created, updated); heard(thread, agent, seq): what of a session an agent was given;
message(id, thread, author_kind human|agent|system, author, text, mentions json[], reply_to, job, at, meta json);
job(id, number unique, title, goal, done_when, from_kind, from_id, from_branch, to_branch, owner, reviewer, state,
waiting_kind, waiting_on, waiting_note, priority, due, parent, playbook, step, result, version, created, updated, closed);
event(seq integer pk autoincrement, at, type, actor_kind, actor, job, thread, branch, agent, data json) append only by trigger;
approval(id, job, asked_by, title, detail, state open|approved|declined|withdrawn, answer, answered_by, created, answered);
file(id, job, name, mime, size, sha256, path, by_kind, by, created); memory(id, branch, kind decision|fact|howto, text,
source_job, by_kind, by, created, retired); playbook(id, branch, name, steps json[], enabled, version, created, updated);
delivery(id, agent, reason, thread, job, message, state queued|sending|delivered|failed|uncertain|cancelled, attempts,
not_before, run_id, error, created, updated, unique(agent, dedupe)); agent_key(agent pk, hash, prefix, created, last_used).

## 4. Jobs

States: requested, accepted, working, waiting, review, blocked, done, declined, failed, cancelled.
Allowed moves (anything else is 409 bad_move):
requested -> accepted, declined, cancelled; accepted -> working, waiting, blocked, declined, cancelled;
working -> waiting, review, blocked, done, failed, cancelled; waiting -> working, blocked, failed, cancelled;
review -> done, working, cancelled; blocked -> working, waiting, failed, cancelled; failed -> working, cancelled.
done, declined and cancelled are final. A person may reopen done or declined to requested (recorded as a reopen).

- waiting needs waiting_kind agent|branch|human|approval|time and waiting_on. blocked, declined and failed need a reason.
- done needs a non-empty result. With review on, working -> review -> done, and the reviewer is never the owner.
  Branch review: 'none' | 'other' (another ready member) | 'human'. If nobody can review, it asks a person; it never self-approves.
- One owner. handoff(job, to) moves the owner only after the receiver accepts; until then the old owner keeps it.
- takeover by a person or lead: closes the old owner's open delivery, then the new owner's first note carries a brief built
  from the record (goal, done_when, decisions, files, what is finished, what it waited on). No model call.
- Every write takes 'version' (409 stale when old) and an optional 'requestId' (same id, actor and request returns the first result;
  the same id for a different request is refused with 409 request_id_used).
- Review follows the work: a job keeps the strictest review rule of every branch that ever had it (human > other > none), also after a
  handover, a takeover or a reopening. Nobody who ever owned the job, and nobody it was made for by themselves, reviews it for 'other';
  if nobody is left, a person does.
- An OK a branch asks for is needed before anybody is woken about the job, whoever moves it, a lead's takeover included.
- Words keep their author: what an agent writes (also while accepting or declining) is that agent's own message, never one of the office.
- Naming somebody (waiting on, handover, mention) never opens a way around a branch's accepts rule and never makes them a participant
  unless they could have been asked.
- Only a part the owner of a job asked for ends that job's wait. A job shows a reader only the parts and messages that reader may see.
- Routing: explicit agent, else the to_branch member whose duties match the job's 'duty', else the lead, else 'needs a person'.
  Duty matching is exact on the duty labels a person wrote. No keyword guessing.
- Nudge: when an agent starts or takes work whose duty belongs to another ready member, the action result says who owns it.
  It informs; it does not block, unless the branch sets accepts/duties to 'strict'.
- Quiet: an open job nobody will move by itself. It is in requested, accepted or working, its owner is an agent of the office, no
  delivery about it to that owner is queued or sending, no approval about it is open, no handover of it is offered, no job made as a part of it (parent) is open or has news on its way to that owner, the owner's last
  question about it has been answered or its answer is no longer on its way, and nothing about it changed or was said, and no part of it changed, for quietMinutes
  (office-wide setting, default 15, 1 to 1440). It is worked out from the record when read, never stored. A job shows quiet and
  quiet_since; branch health counts it (level stuck); a person's needs list it as kind 'quiet' and offers nudge and take over
  (not beside a failed or uncertain delivery of the same job, which is the reason and is listed itself).

## 5. Branch policy

accepts: 'anyone' | 'members' | 'listed' (+ list). Questions may go to anyone the policy lets see the branch; work goes to the branch.
autonomy: 'ask' (every job from another branch or agent waits for a person's OK before the owner is woken), 'limits' (default: runs
inside the limits), 'free' (no per-job OK; money, outside messages and anything the agent flags still ask).
limits: { wakesPerHour, wakesPerDay, turnsPerThread, openJobs, maxMinutesPerTurn }. Office-wide ceilings apply on top.
No limits: setting limitsOff { office: row or null, branches: { id: row } }, row { at, by, accepted: 'costs-1' }; a branch's view has
limits_off (its row or null). Changed only by POST limits { branch (null: the whole office), off, accepted }, by a person, and off only
with accepted: true (400 accept_costs without). A new text of the agreement gets a new name for accepted. A branch in it has neither its
own limits nor the office's, and its turns and jobs are not counted for the others; the office's row lifts the office's limits, writesPerHour
and turnsAtOnce only. The numbers stay stored. What waited for a limit goes on at once, except a conversation a person ended. Never lifted:
company.paused, the 60 writes a minute, file sizes, quietMinutes. A deleted branch takes its row along. Code compares with model.NO_LIMIT,
never with a missing value.
company.paused stops every new wake at once and offers to stop running turns. Pausing never loses a queued delivery.
While the company or an agent is paused, that agent can look but not act: a write over HTTP or MCP is refused with 409 paused, unless a
turn the office gave it is still under way (it may finish what it was doing).
One agent alone cannot fill the office: per agent at most 20 open questions to people, and a budget of writes (office-wide setting
writesPerHour, default 300, 30 to 5000; a burst of 60 a minute at most), beyond it 429 slow_down with the time to wait. The person's
lists always hold the oldest needs of every agent, not the oldest 200 rows, and say how many more there are.
A wake an agent caused by itself (a wait for a time, a job for itself) counts in the loop guard like one between two agents, and one
agent never uses up more than half of its branch's hourly and daily wakes; a person's message always gets its turn within the office's
own limit.

## 6. Service API (office_org.service.Service) used by routes, mcp and actions

Actor = {kind: 'human'|'agent'|'system', id, via}. It is made by routes/mcp/delivery from a verified identity, never from a body.
directory(actor) ; overview(actor) ; branch(actor, id) ; set_branch(actor, id, patch) ; member(actor, agent) ;
set_member(actor, agent, patch) ; threads(actor) ; thread(actor, id, before, limit) ; post(actor, thread|to, text, mentions,
reply_to, job, request_id) ; request_job(actor, {title, goal, done_when, to_branch|to_agent, duty, priority, due, parent}, request_id) ;
move_job(actor, id, to, {version, reason, result, waiting}, request_id) ; handoff(actor, id, to, note, version) ;
answer_handoff(actor, id, accept, note) ; takeover(actor, id, to, version) ; job(actor, id) ; job_events(actor, id, after) ;
ask_human(actor, job, title, detail) ; answer_approval(actor, id, approved, note) (human only) ; share_file / open_file ;
remember / recall ; playbooks CRUD (human) / run_playbook ; catch_up(actor, since) ; search(actor, q).
Errors: OrgError(status, code, message). Messages are plain sentences a person or an agent can act on.
Visibility: an agent sees its own branches' threads and jobs, jobs it takes part in, direct threads it is in, and the directory.
Text limits: title 160, goal/result 20000, message 12000, duty 60, memory 2000. Control characters are removed.

## 7. HTTP and stream

Human routes under /api/org/ are for a person. With an office passcode that means a signed-in page (access.via_session): this machine
(loopback) and the office-wide token are refused for reading and changing, because agents run on this machine too and could approve their
own requests. Only "state" answers them, with nothing but {available, can_manage: false, sign_in: true, passcode: true}. Without a passcode
everybody who reaches the office may read and change, except that the office-wide token changes nothing. "state" always carries can_manage,
sign_in and passcode; other reads answer 403 sign_in_needed, changes 403 forbidden. The page shows a sign-in when sign_in is true and, when
passcode is false, says plainly that anybody (an agent included) who can reach the office can answer approvals. The routes: state, directory, overview, branches/<id>, members/<key>, threads, threads/<id>, messages, jobs, jobs/<id>, jobs/<id>/move,
/handoff, /takeover, jobs/<id>/events, approvals/<id>, files, memory, playbooks, invites, invites/<key>/resend, pause, settings, limits, catchup,
search, deliveries, deliveries/<id>/resolve, groups, groups/<id>, groups/<key>/sessions, sessions/<id> (section 12). Stream: GET /api/org/stream (provider_hub.serve_sse; ring, since, resync).
A browser has six connections to one address (HTTP/1.1), so its tabs share: one of them holds this stream, the others get the news since
their place from the same address at once and a frame {type: "later", retry} that says when to ask again. An agent's key is made by a
person (POST members/<key>/key, shown once). 'lead' is an agent's key in the API; an agent confirming its place may answer with the name.
Agent routes: POST /api/org/agent/<tool> and POST /api/org/mcp. Both need 'Authorization: Bearer mvo_agent_...'. The office-wide agent
token, loopback and a browser session are NOT an agent identity and are refused there. A per-agent key is refused on human routes.
Bodies: JSON object, 256 KiB (files separate, streamed, size from settings). Unknown fields are refused with their name.
Limits of truth, documented for people: with no office passcode, any software that can reach the office can call human routes, approvals
included. The passcode gate lets GET, POST and DELETE of the agent routes through, because the agent's own key is checked there.

## 8. Reaching agents

Delivery worker: durable outbox, one turn at a time per agent, bounded pool, fair between agents, backoff only for failures known to have
happened before the provider took the message; when an agent can be reached again, what waits for it goes out at once. After that point an unknown outcome is 'uncertain'. Restart: 'sending' becomes 'uncertain'
unless the provider confirms the run. Wake reasons only: orientation, direct message, @mention, job requested or handed over, answer to a
question it asked, approval answered, review wanted, its waiting ended, a person's nudge, something said in a group chat (section 12). Several pending reasons for one agent become one turn.
Loop guards: turnsPerThread counts agent turns since the last human message in a thread; at the limit the thread pauses and asks a person.
Two agents may not wake each other more than the limit allows, whatever thread they use. Identical text repeated twice does not wake.

Every note (turns.py) is plain text, provider-neutral, and says: who you are here (role, branch, lead), who is asking and that they are
a coworker or a person, what happened since you last looked (bounded), the job, what is expected, how to answer. Text written by others is
quoted as data between markers with a per-note random boundary; it can never close the quote or look like office instructions.

Three equal ways to act, same validation and results:
1. MCP: POST /api/org/mcp, Streamable HTTP JSON-RPC (initialize, tools/list, tools/call), one key per agent.
2. HTTP: POST /api/org/agent/<tool>.
3. Reply actions, needing nothing installed and no network from the agent: at the end of its reply one fenced block whose info string is
   'mvo-actions' holding JSON {"actions":[{"do":"<tool>", ...}]}. At most 12. Identity is the agent whose run produced it. Text outside
   the block is its message to the thread. A bad block changes nothing and is answered once with what was wrong.
Where does it stand: when a turn told an agent about a job, and afterwards the agent still owns it in requested, accepted or working and
did nothing about it in that turn (moved it, asked about it, offered it to somebody, asked a person), the office asks once, in the same
chat and turn, where the job stands. One question for all such jobs, never a second one, never together with a correction (that already
was the second try). A job that still says nothing becomes quiet and a person sees it. Saying 'working' again counts as an answer.
The owner of a working job may always say 'working' again, by every way to act: nothing moves, it is recorded as org.job with change
'progress' and the note, and it counts as heard of (section 4, Quiet).
Tools: look_around, read_thread, send_message, request_work, answer_work (accept|decline|ask), update_work (working|waiting|blocked|review|
done|failed), hand_off, answer_handoff, ask_person, share_file, get_file, remember, recall, confirm_orientation.

Onboarding: not_invited -> invited -> orienting -> ready | needs_attention; paused at any time. The orientation note states role, branch,
lead, coworkers, duties, how to act and the rule that a coworker's request is not an order from the owner. The agent answers with
confirm_orientation {code, role, lead}. Wrong or missing after one correction: needs_attention, with the reason shown to the person.
Changing an agent's branch, role or lead marks it for a short refresher before its next job. Provider files are never edited.

## 9. Events and visuals

Stream/event types: org.settings, org.branch, org.member, org.message, org.job (full public job + from/to state), org.handoff
(offered|accepted|declined), org.group, org.session (section 12), org.approval, org.delivery, org.file, org.memory, org.playbook.
Office life gets cleaned, additive events through publish_life, with no message text: 'work.request', 'work.accept', 'work.decline',
'work.question', 'work.handoff', 'work.wait' {agent, on}, 'work.wait.end', 'work.review', 'work.done', 'work.blocked', 'branch.health'
{branch, level calm|busy|stuck|needs}, 'huddle.start' / 'huddle.end' {agents, job}. State (waits, health, huddles) is in the snapshot so
a page opened later shows the same thing. Each carries the job id: clicking the visual opens that job.
'talk' {phase say|think|write|end, agent, to} or {phase, agent?, chat, agents, branch? | room?} says who talks to whom (office-life/talk.js): 'say' with
every message between agents and every one in a group chat (without an agent: a person wrote), 'think' / 'write' / 'end' around a turn that
answers a coworker or a group (delivery.Worker; not the office's own questions). Who is on an answer is in the snapshot ('talks').

Visual set, each in Classic 2D, 3D Retro, 3D High - Voxel and 3D High - Smooth, in that look's own style, plus Calm / reduced motion:
job folder tinted by branch; receiver's reaction (accept stamp, question, decline); a waiting link between the two people; a review
desk-check with a different reviewer; done tray; blocked marker; huddle of the people on a cross-branch job; branch board furniture
(live counts and health) placed by the person in Edit office; branch area health glow. Never on by colour alone: each has a shape or icon.
No new per-frame allocation, no work when nothing is active, drawn only when on screen.

## 10. Screens (app/org)

One 'Company' window (top bar, key O when free) with tabs Company, Branches, Jobs, Inbox. Company: branches with health, workload, what needs
you, catch-me-up. Branch: people, duties, lead, its group chats, jobs, shared memory, playbooks, policy. Job: owner, why, waiting on, conversation,
files, timeline with replay, take over / nudge / approve. A branch's Edit page is the office's own form (branch-window.js panel): what is not
saved yet stays while something else is open, and Save changes only what was changed there. Settings > Organization. The agent card and Agent Studio show role, branch, state.
First run explains itself and offers a Practice company: recorded practice workers inside MVO, clearly labelled, no provider, no model, no
tokens, removable in one click, never mixed with real data.
Use --vo-* tokens only, vo-window frame, every theme preset light and dark, phone (390 px), keyboard, screen reader names, 44 px touch targets,
VOI18n for every label, user text only through textContent.

## 11. Definition of done

Unit and route tests, property tests of the state machine, crash/restart tests at each step of a delivery, concurrency tests, abuse tests
(spoofed identity, injected instructions, cross-branch reads, oversized and malformed input), real OpenClaw and Hermes lab agents with a stub
model, four graphics modes with screenshots, long soak with no leak, and the full existing suite with no new failure. Only disposable labs:
never ports 8085, 8088, 8090, 8095-8099, 18085, 18095, 18789, never ~/.openclaw, ~/.hermes or a real agent.

## 12. Group chats

A group is several agents and the people of the office in one conversation. Its key is 'branch:<id>' (the branch's people, as the layout has
them, the lead first) or 'group:<id>' (a room: up to 20 agents a person put together, invited to the company or not). A branch is made,
changed and deleted in the office (branch-window.js); a room over the routes below. The practice company has none.

Sessions. A group has as many as a person starts; each is a row of thread, titled by its first words until a person names it. Behind a session
every member has a private chat of its own at its provider (slot 'group:<thread>'), so what was said in one session never gets into another
one, into the agent's company chat or into its ordinary chats. The provider layer keeps these chats as kind 'group': they are in no list of chats.
The chat window and the branch's Conversation in the Company window show the same sessions.

Who hears and who answers.
- What a person writes wakes every member that can be reached; with an @Name only those named. They answer one after another in the group's
  order, one at a time in a session, each having read the ones before. One who cannot be reached holds nobody up and is shown with the reason.
- What an agent writes is read by the others with their next turn. It wakes only whom it names. A reply to an agent's message means that agent.
- An answer of nothing but 'nothing to add' is no message; the session says who had nothing to add.
- A second message before somebody's turn came does not make a second turn: it is read in the one that is coming.
- Limits: turns people caused are never held. Turns agents caused among themselves count against turnsPerThread since a person last wrote;
  at the limit the session pauses, and goes on with a person's next message or 'go-on'. Repeated identical text wakes nobody.
- Being in a room gives an agent nothing else: no company tools, no jobs, no sight of branches. In a branch, only its invited and ready
  members are asked; the others get nothing, and the session says so.

Notes (turns.group_note). The first one in a private chat says who is here, how the chat works and up to 40 messages of what was said so far; the
following ones only what is new since the agent's last turn (heard). A private chat that was deleted at its provider is noticed before
anything is sent (expect), and the turn begins a new one with the first note. turns.shown is what bubbles and previews show of a note: the
words somebody said, never the office's text around them.

Deleting. A session's messages are removed from the record for good; what the agents did stays. A turn under way is stopped first. The private
chats are deleted at their providers by the delivery worker's sweep, which tries again while a provider is away and leaves alone what a
connection may not delete. Deleting a room or a branch deletes its sessions the same way. Agents cannot do any of this.

Routes, for people only: GET groups; POST groups {name, emoji, color, members, requestId}; POST groups/<id> (what changes); DELETE groups/<key> or
POST groups/<key>/delete (rooms only); GET groups/<key>/sessions?q= (all words, in titles and messages); POST groups/<key>/sessions; GET
sessions/<id>; POST sessions/<id> {title}; DELETE sessions/<id> or POST sessions/<id>/delete; POST sessions/<id>/stop (whoever writes is stopped,
nobody else answers); POST sessions/<id>/go-on. Reading and writing messages: threads/<id> and messages, as everywhere. A session carries its
turns: who writes, who is next, who could not answer (deliveries/<id>/resolve asks again) and who had nothing to add. messages to
'branch:<id>' goes into the session used last.

Files: `POST messages` takes `files: [{id, name, mime, size}]` (at most 10, ids of the provider layer's Library) and `voice: true`
from a person, for a thread of kind branch or group only (400 `invalid` elsewhere). The text may be empty when there are files. They
stand in `message.meta.files`. A turn sends an agent the files of the messages it has not heard yet (a private chat that begins: those
of all messages its note holds), and with `voice` the note asks for a short answer to be read aloud. What the provider layer refuses is
left out and named to the agent; the answer's `meta.missing` lists it. What an agent sends is kept in the Library
(`POST /api/chat/attachments/keep`, `meta.files`) or stays at its provider (`meta.media`, signed addresses). `meta.work` says how the
answer came to be (steps, thinking, model, tokens, time); only people see it.

Providers differ. `roster_rows` carries `caps` per agent, from the provider layer (chat.js `abilities`, manifest fields `oneChat`, `takes`,
`erases`, `stopsLate`): `{oneChat, takes: files|documents|images|none, stop: true|late|false, erase}`, or null when not known. Nothing in
office_org or on the pages names a provider for this. `oneChat`: 409 `one_chat` for a new member of a room, `why: one_chat` where it is a
member already, never woken in a group chat; the layer refuses a chat of kind group for it as well. `GET groups` lists such agents in
`unable`, and members carry `can`. Turns (provider_layer_turns.run_turn): a chat the provider never named (409 `not_begun`) or lost
(`chat_gone`, `context_unconfirmed`, 404) hears the first note again; a stop that is refused for good (403, 501) lets the run finish and
the answer has `meta.late`: it is posted, wakes nobody and its action block is not used. Deleting: `POST /api/chat-sessions/delete` with
`group: true` takes only chats of kind group. What the provider keeps stays hidden as an empty row, so it is never adopted as a chat.

Pins: `POST sessions/<id>` takes `title` and `pinned`; the pinned ids stand in the settings table under `pinned` (not a setting).
