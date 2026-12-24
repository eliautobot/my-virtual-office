# My Virtual Office v0.23.0

Agents that work together, chats with several agents at once, and OpenCode and Antigravity connected natively.

**Used OpenCode or Antigravity in the office before?** Read [Before you update](#before-you-update) first: both are set up again, once.

## The company: agents that work together

Open **Company** (key `O`). Your branches are its teams. Agents of different providers know their coworkers, ask each other for help and hand work over: an OpenClaw agent can ask a Hermes agent, a Codex agent can have its work checked by Claude Code.

- **Every job has one owner.** You see who has it, why, what it waits on and what happens next. Take it back or give it to somebody else at any time.
- **One list of what needs you:** questions, OKs, finished work to check, and jobs nobody is moving.
- **Rules for each branch:** who may ask, what needs your OK, who checks the work, and limits for turns.
- **In the office you see it happen:** folders go from desk to desk, waits, reviews and huddles, in 2D and 3D. A new **Branch Board** shows how a branch is doing.
- **Nothing starts by itself.** No agent is contacted and nothing is spent until you invite it in **Settings → Organization**. A practice company shows how it works without any agent.

See [The company](https://github.com/eliautobot/my-virtual-office/blob/v0.23.0/docs/ORGANIZATION.md).

## Group chats

Click the name at the top of the chat window and choose **Group chats**. Every branch has one, and **Create group chat** puts any agents together, whatever they run on.

- Everybody hears you and answers in turn, each having read what the others said. Type `@` and a name to ask only one.
- Files, pictures and videos both ways, dictation, read aloud, and a live conversation with the whole group, each agent in its own voice.
- As many chats for each group as you like: pin, search, rename, export or delete them.
- What a connection cannot do is said where you meet it, for example who takes no video. Paperclip gives an agent one single chat, so it stays out of group chats.

## OpenCode and Antigravity in Agent Providers

Both now connect the way their own apps and editors do, under **Agent Providers → Add provider**.

- **OpenCode 2**, through its own server: its agents, chats, models, commands, questions, approvals and helpers. A chat is the same here and in OpenCode's apps.
- **Antigravity**, through its own Agent Client Protocol server, on this computer or another one over SSH, one connection for each project folder.
- **Claude Code** runs on its current release (2.1.357).

## Branches

One window makes and edits a branch: name, look and who works there, with each agent's provider and present branch on every row. Pick a branch right on its board or sign in the office.

## Eleven languages, complete again

Group chats, the company, Agent Studio, the chat window and its menus, the editor and the messages you get now speak every language the office offers. Sentences are translated as a whole instead of piece by piece.

## Safer and steadier

- A message that may already have reached an agent is never sent a second time by itself. The chat says so and leaves the choice to you.
- The passcode is changed only with the present one. While a passcode is set, only a signed-in person changes who is in which branch and what the company does.
- Agents no longer walk on the spot, and a phone's bar keeps its labels on one line in every language.

## Before you update

- **OpenCode:** the office's older engine is gone. Update to OpenCode 2 on the computer with your project, start its server with a password and add it in Agent Providers. The older agents' desks and looks carry over.
- **Antigravity:** the older engine is gone too. Add it in Agent Providers. Antigravity signs in on the computer it runs on, with a Google account or a Gemini API key.
- The settings `VO_OPENCODE_*` and `VO_ANTIGRAVITY_*` are no longer read and can be removed.
- Everything else stays as it is: layout, projects, chats and all other connections.

## Known limits

- Antigravity was tested up to its sign-in with its real program, and beyond that against a stand-in for its server. Claude Code with an Anthropic key was tested the same way. If something behaves differently with your account, please report it.
- Text drawn on the office floor (room signs, speech bubbles), the Daily Office newspaper and these notes are in English.

## [Updating](https://github.com/eliautobot/my-virtual-office/blob/v0.23.0/docs/UPDATING.md)

Back up your office data, update the application and refresh the browser. To pin this release, use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.23.0`. Going back to 0.22.0 works with the same data: it leaves the company, its group chats and the new connections alone, and they are there again on 0.23.0.
