# Antigravity in Agent Providers

My Virtual Office connects to Antigravity the way editors do: through its own [Agent Client Protocol server](https://antigravity.google/docs/ide/extensions/acp)
(`agy acp`), which Google documents for this. **Agent Providers > Add provider > Antigravity**.

Needs the **Antigravity CLI 1.6.3 or newer**.

Code: `app/provider-layer/server/providers/antigravity/` (link, chat, translate, notes, adapter) and
`app/provider-layer/client/js/ui/providers/antigravity.js` (its page). SSH: `app/provider-layer/server/providers/ssh.js`.

## Two ways to connect

| Where Antigravity runs | How the office reaches it |
|---|---|
| **This computer, directly** | The office starts `agy acp` itself. For an office that runs on the computer, not in Docker |
| **Over SSH** | `ssh <computer> agy acp`, also for this computer from an office in Docker. Nothing listens on the network there. The computer's host key is learnt on the first connection and required after it. Files go over sftp |

**Signing in.** Run `agy login` once on that computer, under the same account. Or give the connection a **Gemini API key**: it is
kept sealed, given to the program in its environment (over SSH through its input, never in a command line) and written to no file.

**A second Google account.** Name a **Home folder of its account**: the sign-in, the chats and the office's own folder are then in that
folder instead of the account's own. It must exist; sign in there once with `env -u DBUS_SESSION_BUS_ADDRESS -u XDG_RUNTIME_DIR
HOME=/that/folder agy login` (both variables lead to the desktop's key store, which all homes of a person share). Its agent's commands
run with that home too, so they do not see your own `~/.gitconfig` or `~/.ssh`. Direct and over SSH, on Linux and macOS.

This is also the way when something else uses Antigravity on that computer under another system user (a container that mounts your
`~/.gemini`, for example): two users in one folder lock each other out of the sign-in.

**Project folder.** One connection is one folder and one agent. Leave it empty for a folder of its own
(`~/.my-virtual-office/antigravity`). Add a connection for each further project.

## What the office shows

- **Chats are Antigravity's conversations** of that folder, the same its terminal program lists. Each is opened for a use and closed
  after it, so what was said in the terminal in between is there. **Use a chat in one place at a time**: Antigravity itself does not
  bring two programs in one conversation together.
- **Kept by the office**, because Antigravity keeps it for nobody else: a name given here, the model, thinking level and permission
  mode of a chat, when a message was sent, and that a chat was removed here. The conversation itself stays with Antigravity:
  it cannot be deleted from outside.
- **The chat window**: words as they are written, thoughts, each step with its output, changed files, approvals, questions, its list
  of steps as the plan, the context meter, its commands, its models with their thinking levels.
- **Permissions**: Antigravity's own modes (Default, Accept edits, Auto where the account has it, Plan). A **Chat only** connection
  offers only the ones that ask first. After a denied step Antigravity ends the turn.
- **Files**: pictures, sound, video and PDFs go with the message (20 MB each, 30 MB together, Antigravity's own limits). Anything else,
  up to the office's limit, is put into `~/.my-virtual-office/files` on that computer, where its agent can open it. The office does
  not delete it.
- A turn lasts until the helpers it started are done. Branching copies a whole chat.

The program rests ten minutes after its last use and starts again with the next one.

## Tests

- `node tests/test_pl_antigravity_translate.mjs`: recorded messages in the office's words. Nothing needed.
- `node tests/test_pl_antigravity_lab.mjs`: the real `agy` with an empty home, whose model service is a scripted one on this machine
  (`GOOGLE_GEMINI_BASE_URL`): no account, nothing sent to Google. The second half does it over a real SSH server of its own.
  Skips without the program. Not covered: a turn with a Google account, and Windows as the other computer.
