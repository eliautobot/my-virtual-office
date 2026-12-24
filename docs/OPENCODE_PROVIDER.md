# OpenCode in Agent Providers

My Virtual Office connects to OpenCode the way OpenCode's own terminal, desktop and web apps do: through its server
(`opencode serve`), its HTTP API and its event stream. **Agent Providers > Add provider > OpenCode**.

Needs **OpenCode 2** (2.3.0 or newer; npm package `@opencode/cli`). OpenCode 1 speaks another protocol: a connection to it
says so and names the update it needs.

Code: `app/provider-layer/server/providers/opencode/` (link, chat, translate, adapter) and
`app/provider-layer/client/js/ui/providers/opencode.js` (its page).

## Connect it

On the computer with the project, sign in to a model provider in OpenCode, then start its server with a password:

```bash
cd /path/to/your/project
OPENCODE_PASSWORD='a long password' opencode serve --hostname 0.0.0.0 --port 4096
```

| Setting | What it is |
|---|---|
| OpenCode server | Its address, like `http://100.64.0.5:4096`. Use a private network (Tailscale) or a TLS proxy (`https://`). An address on this machine or the local network needs an administrator |
| Password | The `OPENCODE_PASSWORD` it was started with. Kept sealed |
| Project folder there | Empty: the folder the server was started in. One connection is one project: add another connection, to the same server, for the next one |
| Name of the general agent | What the agent OpenCode starts with is called in the office |
| Access | **Full**: a file the chosen model cannot read itself is put into the project folder. **Chat only**: it is refused |

## What the office shows

- **Agents**: every agent of that project a person can talk to (OpenCode's Build and Plan, and your own). Helpers are not
  listed. Agents are made and changed in OpenCode; **List its agents again** picks up a new one.
- **Chats are OpenCode's sessions.** The list is OpenCode's own. Rename, branch, archive and delete act there. A chat open here
  follows what another OpenCode program sends in it.
- **The chat window**: words as they are written, thoughts, each step with its output, the plan (when OpenCode's todo list is
  on), questions, the context meter, OpenCode's commands and `/compact`, its models with their thinking levels.
- **Approvals** are OpenCode's permission rules. "Always allow" is kept by OpenCode for this project. After a denied step the
  agent goes on and knows it was denied.
- **Helpers**: a turn lasts until the helpers it started have come back with their result. Stop ends them as well.
- **Files**: pictures, PDFs, sound and video go with the message when the chosen model takes them, and texts always. Anything
  else is put into a folder `MVO-files-…` of the project, which git ignores. It is not deleted by the office.
- **A project's instructions** stand beside the conversation, under a key of their own.

A message has an id of its own, so OpenCode takes it once even when the office has to send it again after a lost connection. A
command has none: when its answer is lost, the office looks in OpenCode's record and never sends it again by itself.

## Tests

- `node tests/test_pl_opencode_translate.mjs`: recorded messages in the office's words. Nothing needed.
- `OPENCODE_BIN=… node tests/test_pl_opencode_lab.mjs`: a real OpenCode 2 server with an empty home and a scripted model. No account,
  no cost. Skips without the program.
