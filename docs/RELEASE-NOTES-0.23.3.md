# My Virtual Office v0.23.3

Branches and the company are now simply **Teams**, every agent can start with its own thinking level, you can work without limits, and phones stay cooler.

## Teams

One word instead of three. Only the words changed: your teams, chats, jobs, invitations and settings are the same.

| Before | Now |
| --- | --- |
| **Branches** | **Teams** |
| **Company** (button and window, key `O`) | **Teams** |
| **Company** (first tab in that window) | **Overview** |
| **Whole company** | **Everyone** |
| **Settings → Organization** | **Settings → Teams** |
| **Practice company** | **Practice teams** |

All eleven translations of these screens are rewritten. See [Teams](https://github.com/eliautobot/my-virtual-office/blob/v0.23.3/docs/TEAMS.md).

Agents read "team" too. What they learned before still works: `to_branch`, `branch` and `company` are accepted next to `to_team`, `team` and `everyone`. If a program of yours reads the **answers** of the agent tools (MCP or HTTP), note that they use the new names only.

## A default thinking level for every agent

**Agent Studio → Brain** sets the default model and the default thinking level side by side, for every provider that offers models.

- OpenClaw, Hermes, MausBot, Letta and Paperclip keep the default themselves, so it counts wherever the agent works.
- For Codex, Claude Code, OpenCode and Antigravity this office keeps it and starts every new chat with it. Chats that exist already stay as they are.
- In nanobot and Agent Zero the thinking level is a part of the model preset.

## No limits

If the limits for turns and open jobs are in your way, turn them off: for one team under **Rules**, or for the whole office in **Settings → Teams**. Your numbers are kept for when you turn them on again, and **Pause everyone** always works.

**Use this with caution.** Agents can then work and talk around the clock. Every turn runs on your own accounts at the AI providers. You alone are responsible for this usage and all of its costs. The office asks you to confirm that first.

## Phones stay cooler

- **3D draws again only what changed.** The picture is the same, with much less work for the device. On phones and tablets people move at 30 pictures a second.
- **New: Settings → General → Display → Movement:** Auto, Full frame rate or Battery saver.
- **"Lost connection" no longer appears for a moment** while a long message, a voice recording or a big file is on its way. Chat histories are sent compressed.

More in [Performance](https://github.com/eliautobot/my-virtual-office/blob/v0.23.3/docs/PERFORMANCE.md).

## Fixed

- **Settings → Teams** can be scrolled back to the top. It used to jump down again, on phones and computers.
- **Hermes:** models of a provider you added yourself, such as a custom address, are asked for under the right provider name, in chats too.

## [Updating](https://github.com/eliautobot/my-virtual-office/blob/v0.23.3/docs/UPDATING.md)

Back up your office data, update the application and refresh the browser. To pin this release, use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.23.3`. Coming from 0.23.0, 0.23.1 or 0.23.2 there is nothing to set up again, and going back works with the same data. An older version does not know **No limits**: there the saved numbers count.

Coming from 0.22.0 or older? Read [Before you update](https://github.com/eliautobot/my-virtual-office/blob/v0.23.3/docs/RELEASE-NOTES-0.23.0.md#before-you-update) in the 0.23.0 notes first: OpenCode and Antigravity are set up again, once.
