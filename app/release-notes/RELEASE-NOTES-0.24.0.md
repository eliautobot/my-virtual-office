# My Virtual Office v0.24.0

See what your agents are working on, open it, and edit it.

## Live: the file each agent is working on

While an agent works, a small window over its desk shows the file it is reading or writing. Click it, or the agent's monitor, and its PC opens on **Live**: it follows the agent from file to file. Pick a file to stay with it, and choose **Follow the agent** to go on.

No chat has to be open for it. With OpenClaw, Hermes, OpenCode and Codex it also shows work you started in their own app or by a schedule. To turn the windows over the desks off, open **Settings → General → Preview bubbles**.

## Open files where the agent works

The Agent PC opens a file through the agent's own provider, inside and outside its workspace. There is nothing to install and no folder to connect.

- **Shown right away:** texts, code, Markdown, web pages, pictures, PDF, audio and video.
- **Read by the office itself:** Word, Excel, PowerPoint, OpenDocument, RTF, e-mails, ZIP and TAR archives, notebooks and tables. Everything else can be downloaded.

## Edit texts

Click the pencil, change the text, save. **Undo** takes it back. If the agent changed the file in the meantime, nothing is overwritten: you choose between your text and the new version.

## What each provider allows

| Provider | Open | Edit |
|---|---|---|
| OpenClaw, Codex, Hermes, OpenCode, Claude Code, Antigravity | Yes | Yes |
| Agent Zero | Yes | Only where the office sees the same file itself |
| nanobot | Texts and pictures of its workspace | Only where the office sees the same file itself |
| MausBot, Letta, Paperclip | No, a history only | No |

OpenClaw takes back texts of up to 256 KB in the agent's workspace. For others the office must see the same file itself, for example because both run on one computer.

## Shared network? Set a passcode

Without a passcode, everyone who can open your office can also open and edit these files. If other people share your network, set one in **Settings → Security**.

## Also in this version

- Editing a file of an OpenClaw chat works again with OpenClaw 2026.12.
- The Agent PC's lists no longer show files that were never there, and tabs no longer open by themselves.
- After a start, the office lists its agents sooner when one provider is slow to answer.

## Known limits

- Very short work in Codex's own app (under about 8 seconds) can be missed.
- Files of more than 100 MB are not opened, texts of more than 2 MB are not edited.
- Sign-in files and keys (such as `.env`, `.pem` or `auth.json`) are never opened.
- Word, Excel and other documents are shown, not edited, and without their exact layout.

## [Updating](https://github.com/eliautobot/my-virtual-office/blob/v0.24.0/docs/UPDATING.md)

Back up your office data, update the application and refresh the browser. To pin this release, use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.24.0`. Coming from any 0.23 version there is nothing to set up again. Your license key keeps working.

Coming from 0.22.0 or older? Read [Before you update](https://github.com/eliautobot/my-virtual-office/blob/v0.24.0/docs/RELEASE-NOTES-0.23.0.md#before-you-update) in the 0.23.0 notes first: OpenCode and Antigravity are set up again, once.
