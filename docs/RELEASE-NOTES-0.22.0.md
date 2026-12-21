# My Virtual Office v0.22.0

## One Agent Studio for each desk

Select an agent, then choose **Agent Studio**. Overview shows the agent’s current setup. Use **Brain** for the connected provider and default model, **Voice** for speech, **Workspace** for instructions and tasks, **PC** for files and previews, **Look & desk** for appearance, and **Activity** for recent events. What you can edit depends on the provider and your permissions.

- A compact selection card shows the agent’s branch, provider and status. Start a chat, open a separate window, visit the PC, adjust voice, toggle the speech bubble or wave without searching through settings.
- Set the voice service and speed in Studio or **Settings → Voice**. Both controls update the same agent. Use **Use default speed** to follow the account preference again.
- Where supported, confirm a model change or edit an instruction file such as SOUL.md. These changes affect the connected agent, not just this office. Existing chats can keep their own model. If the file has changed since you opened it, the office refuses the outdated save.

## Find an agent faster

The chat picker groups agents by **Branch** by default and puts **Unassigned branch** last. Choose **Name** or **Provider** inside the picker, or search by agent, branch or connection. Your last sort is remembered in this browser. Provider logos are bundled locally.

## Themes, touch and chat fixes

The selection card, Studio, PC and picker follow the office theme, including custom colors and reduced-motion preferences. In the fallback chat, References scrolls on touch screens and a late session refresh no longer moves task progress to the wrong conversation.

## [Updating](https://github.com/eliautobot/my-virtual-office/blob/v0.22.0/docs/UPDATING.md)

Back up your office data, update the application and refresh the browser. To pin this release, use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.22.0`. Keep your existing data folder and provider connections. No new service or configuration is required.
