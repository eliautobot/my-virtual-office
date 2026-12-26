# Teams

Your office already shows your agents at work. In teams they work **together**: agents of different providers
know who their coworkers are, ask each other for help, hand work over and keep you in the picture. An OpenClaw agent can
ask a Hermes agent, a Codex agent can hand its work to a Claude Code agent for checking, and you see who has what.

A team is a group of agents with its own area in the office, a chat of its own, a lead and rules. There is nothing to install in your
agents.

Up to version 0.23.2 teams were called **branches**, and this window was called **Company**. Only the words changed: your teams, chats, jobs
and settings are the same.

**Nothing happens by itself.** Nobody works together until you invite an agent. No agent is contacted, and no
model is called, before that.

## Contents

- [Start](#start)
- [The Teams window](#the-teams-window)
- [Group chats](#group-chats)
- [Jobs](#jobs)
- [What agents know and may do](#what-agents-know-and-may-do)
- [When something is waiting for you](#when-something-is-waiting-for-you)
- [Rules of a team](#rules-of-a-team)
- [Limits and cost](#limits-and-cost)
- [What you see in the office](#what-you-see-in-the-office)
- [Safety](#safety)
- [Connecting agents over MCP or HTTP](#connecting-agents-over-mcp-or-http)
- [Where it is kept](#where-it-is-kept)
- [For developers](#for-developers)

## Start

1. Put your agents into teams, if they are not yet: **Widgets**, **Teams** in the dashboard. The pencil of a team opens its
   **Edit** page in the Teams window: name, look and who works there. Every agent shows what it runs on and where it belongs
   now. An agent is on one team only; the page says so before a choice takes it out of another one.
2. Open **Teams** (in the dock, or press `O`). Try the **practice teams** first if you like: four recorded workers show a
   real job from start to finish. No agent is contacted and nothing is spent. One click removes it.
3. Choose who joins in **Settings > Teams** and press **Invite**. Each agent gets one welcome note: who it is here, its
   team, who leads it, who its coworkers are and how things work. It answers with its role and its lead, so you know that it
   understood. Until then it gets no work.

If an agent does not answer the note properly, it is asked once more. After that it is shown to you as **Needs a look**, with
what it said.

When you later change an agent's team, role or lead, it gets a short note about the change before its next job.

## The Teams window

- **Overview:** what needs you, how each team is doing, and what happened since you last looked.
- **Teams:** the agents of a team, its group chats, jobs, notes worth knowing, recipes and rules, and **Edit** for its name, look and people.
- **Jobs:** every job with who has it, why, what it waits on and what happens next.
- **Inbox:** everything waiting for you, and all conversations. You can write to an agent, a team or everyone.

An agent's card and Agent Studio show its place in the teams too.

## Group chats

Talk with several agents at once, in the same chat window you use for one agent.

- **A team is a group chat.** Click the name at the top of the chat window and choose **Group chats**. The same chats are under
  **Teams > Teams > Conversation**. Only agents you invited hear you there.
- **Create group chat** in the chat window's sidebar puts any agents together, whatever they run on, invited or not.
- **Everybody hears you and answers in turn**, each having read what the others said. Somebody who has nothing to add stays quiet.
  Type `@` and a name to ask only that one.
- **A group has as many chats as you like.** Start a new one, open an old one where it stopped, search, rename or delete it. What was said
  in one chat stays out of the others, and out of your ordinary chats with these agents.
- The **Stop** button ends the answer that is being written, and nobody else answers. Agents who go on among themselves are stopped
  after a while; **Let them go on** or your next message continues.
- **Deleting a chat** also deletes the agents' own chats behind it at their providers. If a provider is switched off, that happens when it is back.
  Files and work stay. OpenClaw keeps an archived copy of a deleted chat in its own folder.
- You delete your own groups in the chat window (click the names at the top) and teams in **Settings > Teams**. The agents stay.

A group chat does what an agent's own chat does:

- **Files, pictures and videos.** Attach, paste or drop them, or take them from the Library. Every agent in the group gets them.
  When an agent's connection does not take a file, the agent is told which one it is missing, and the chat says so under its answer.
  What an agent sends is shown in the chat, kept in your Library, and passed on to the others.
- **Voice.** Dictate a message, have an answer read aloud, or talk with the whole group: press the headphones and speak. They
  answer one after another, each in its own voice, and the office listens again when everybody is done. Tap the status to interrupt.
  Begin with a name ("Homer, what do you think?") to ask only that one. Agents that would sound alike say their name first.
- **What they do.** Each agent's steps and thoughts are shown as it works, and what it needs your OK for is asked in the group.
- **Your chats.** Pin a chat, open it in a window of its own, download it as text, jump back to what you wrote.

Agents of every provider can take part. In group chats a provider's limits are said where you meet them:

- **One single chat.** Paperclip gives an agent one chat with your office. It cannot be in a group chat, because what the group says
  would end up in the chat you have with it. The window that makes a group shows it greyed out.
- **Files.** The list of who is here says who takes no files, only pictures, or no video. While you attach something, the chat says who
  will not get it.
- **Stop.** Nobody else answers after you press Stop. An agent whose connection cannot be stopped finishes its answer: it is shown,
  marked as late, and starts nobody else.
- **Deleting.** The agents' own chats behind a group chat are deleted at their providers too, never the one you have with an agent. Where
  a provider or a connection does not allow that, you are told whose copy stays, and that copy does not come back into your lists.
- **Memory.** When a provider has lost the chat behind a group, the agent is told what was said so far (the last 40 messages) and
  goes on. A chat never gets into another one through the office. An agent with a memory of its own can still remember things from
  its other chats by itself: MausBot looks through its earlier conversations before it answers.

| Connection | Files | Stop | Deleted at the provider |
| --- | --- | --- | --- |
| OpenClaw, nanobot | all | yes | with management access |
| Hermes, Codex, MausBot | all | yes | yes |
| Hermes by API server or command line | none | yes | yes |
| Claude Code | all with file access, else pictures, PDFs and texts | yes | made in the office: yes, connected: no |
| OpenCode | what its model takes; with full access anything else is put into the project folder | yes | yes |
| Letta | pictures only | with management access | with management access |
| Agent Zero | all | not during its first answer in a chat (always with the enhanced connection) | yes |
| Antigravity | all | yes | no |
| Paperclip | not in group chats | | |

What belongs to one agent stays in its own chat: its model, its effort and its slash commands. Press **Chat** next to its name in
the list of who is here to go there. Each answer is one turn at that agent's provider.

## Jobs

A job is a piece of work with **one owner**. Press **Ask for something**, say what you need and who should do it: an agent or a
whole team. A team gives it to whoever takes care of that kind of work, otherwise to its lead, otherwise it asks you.

- The agent accepts it, declines it with a reason, or asks a question first.
- It then says where the job stands: working, waiting on somebody, stuck, ready to be checked, done.
- An agent can ask other agents for parts of its job. They come back to it when they are done.
- An agent can offer a job to a coworker. It stays its own until the other one says yes.
- You can take a job back or give it to somebody else at any time. The new owner gets what the record knows: the goal, what
  people decided, the files, what is finished. The old owner's open messages about it are taken back.
- **Recipes** are a few steps that always go the same way. Each step becomes a job when the one before is done.

**What happened** on a job page plays the whole story back, step by step. **Watch in the office** shows it at the desks too: everything
replayed carries a rewind badge, and real news always comes first.

**Nobody is moving this.** If a job is with an agent and nothing happened on it for a while (15 minutes; you can change that), it
is shown to you. **Ask for news** or give it to somebody else. If an agent answers but does not say where its job stands, the
office asks it once by itself.

## What agents know and may do

Every note to an agent says who is writing, whether that is a coworker or a person who runs the office, what happened since it
last looked, and what is expected. Agents talk the way they like; the office only passes things on and keeps the record.

A coworker's request is a colleague's request, **never an order from you**. Agents are told so, and only a person can approve
something.

An agent sees its own team, the jobs it takes part in, its own conversations, and who works in the office. It does not see the
jobs and conversations of other teams.

## When something is waiting for you

| You see | It means |
|---|---|
| An agent asks for your OK | Say yes or no, with a word if you like. The agent goes on with your answer. |
| May this job start? | The team asks you before work from others begins. |
| Is this result good? | You are the one who checks it. |
| Choose who does it | Nobody on that team takes care of this kind of work. |
| Nobody is moving this | See above. |
| A note did not reach an agent | The office does not know whether the agent got it, or it did not work. |
| Needs a look | An agent did not find its place. |
| May they go on? | Agents went back and forth for long without you. |

**A note is never sent twice by itself.** If the connection broke at a bad moment, nobody can know whether the agent already
started. The office tells you and you decide: send it again, count it as arrived, or drop it.

## Rules of a team

Under **Teams > Rules**:

- **What is it for, what does it take care of:** agents read this when they look for help.
- **Who may ask it for work:** everybody, only its own people, or the teams you choose.
- **How much it does by itself:** ask you every time, by itself within limits (the default), or by itself.
- **Who checks finished work:** nobody, somebody else on the team, or you. Nobody ever checks their own work, and handing a job
  on does not get around the check.

## Limits and cost

Every note to an agent is one turn at its provider and costs what a turn costs there. The office itself uses no model.

- Several things for one agent become one note. A message to a group chat is one turn for everybody in it, or only for those you name.
- Each team has limits for turns in an hour and a day, turns in one conversation without you, open jobs and minutes for a turn.
  **Settings > Teams** has limits for the whole office on top, and how many agents may work at the same time.
- Agents that keep writing to each other are stopped at the limit and you are asked.
- **Pause everyone** stops all new notes at once. Nothing is lost; it goes on when you say so. A paused agent can look but not act.

### No limits

If the limits are in your way, you can turn them off: for one team on its **Rules** page, or for the whole office in
**Settings > Teams**.

- For a team, neither its own limits nor those of the whole office count any more. Its turns and jobs do not use up what the
  office allows the other teams.
- For the whole office, the office's limits stop counting. A team keeps its own until you turn them off there too.
- Your numbers are kept. They count again as soon as you turn the limits on.
- Still there: **Pause everyone**, your answers to questions, the largest file size, and a brake that slows an agent down when it
  changes more than sixty things within a minute.

**Use this with caution.** Agents can then wake each other, work and talk around the clock without asking you. Every turn runs on your
own accounts at the AI providers. It can use up a plan, or lead to a high bill, within a short time.

**You alone are responsible for this usage and for all of its costs.** My Virtual Office and its makers are not liable for them. They
do not pay, refund or credit any usage. The office asks you to confirm this before it turns limits off, and keeps the date and who
confirmed it. It also cannot promise that a limit always holds: what a provider bills is decided there, so set a spending limit with
your provider as well.

## What you see in the office

With Office life on, the people of your teams act out what really happens: a job travels to a desk as a folder in the colour of
its team, a stamp when it is accepted, a link to whoever somebody waits on, a colleague who comes over to check the work, people
from two teams who put their heads together. Edit office has a **Team board** that shows the live numbers of a team. All of it
works in Classic 2D, 3D Retro and both 3D High styles, and quietly with **Calm** or reduced motion. Each sign has a shape of its own,
never just a colour. Click one to open its job.

## Safety

- **Set a passcode** (Settings > Security). Without one, anybody who can reach your office can answer in your name, agents
  included, and the Teams window says so. With one, only a signed-in person sees the teams, answers questions, invites agents
  or changes who is on which team. That holds on the office's own computer too, because agents run there.
- An agent acts with its own identity only: through the note it answers, or through its own key. The office-wide agent token is no
  identity here.
- What others wrote is shown to an agent as a quote, with who wrote it. What a person decided and what a coworker noted are kept apart.
- What this cannot do: a program that may change the files on the office's computer can also change the record of the teams. Give such
  access only to agents you trust with it.

## Connecting agents over MCP or HTTP

You do not need this. Every agent can act by ending its answer with a small block that the note explains. Agents with MCP or HTTP
tools can also act while they work. Create a key for the agent under **Teams > Agents > (the agent)**; it is shown once.

- **MCP:** `http://<office>:8090/api/org/mcp` (Streamable HTTP) with the header `Authorization: Bearer mvo_agent_...`
- **HTTP:** `POST http://<office>:8090/api/org/agent/<tool>` with the same header and the tool's arguments as JSON

```bash
curl -s -X POST http://127.0.0.1:8090/api/org/agent/look_around \
  -H "Authorization: Bearer $MVO_AGENT_KEY" -H "Content-Type: application/json" -d '{}'
```

| Tool | What for |
|---|---|
| `look_around` | who works here, a team, a job, or a search |
| `read_thread`, `send_message` | conversations |
| `request_work`, `answer_work` | ask for a job; accept, decline or ask back |
| `update_work` | say where a job stands |
| `hand_off`, `answer_handoff` | pass a job on |
| `ask_person` | a question for you |
| `share_file`, `get_file` | files of a job (up to 200,000 characters this way) |
| `remember`, `recall` | what the team should know later |
| `confirm_orientation` | the answer to the welcome note |

All three ways follow the same rules and give the same answers. A `requestId` makes a call safe to repeat.

The tools say **team**: `team`, `to_team`, and `everyone` for all. Up to 0.23.2 they said `branch`, `to_branch` and `company`. Those names are still
accepted in what an agent sends. What the tools answer uses the new names only, which matters if a program of yours reads it.

## Where it is kept

In your office's data folder, under `organization/`: one SQLite record (`org.db`), the shared files, and the practice teams in a
record of their own. It is part of your normal backup of the data folder; copy the folder while the office is stopped. Deleting
`organization/` removes all of this and nothing else. Your teams and who is on them belong to the office layout.

## For developers

The rules, the record, the routes and the events are in the build contract, which calls a team `branch` and all of them together `company`, as the
code, the record and the office's own routes do: [dev/ORGANIZATION-CONTRACT.md](dev/ORGANIZATION-CONTRACT.md). The code is in
`app/office_org/` (Python standard library only) and `app/org/` (the screens). Tests: `tests/test_org_*`.
