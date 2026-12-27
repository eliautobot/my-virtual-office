# My Virtual Office v0.23.5

A small release for the license key and the first page of the setup wizard. Nothing else in the office changes.

- **A license key has to be a My Virtual Office key.** The office now checks that a key was bought for My Virtual Office before it unlocks the full version. A key of another product is refused, and the activation it used is given back.
- **The setup wizard shows no old prices.** The current price is always at [myvirtualoffice.ai](https://myvirtualoffice.ai).
- **The setup wizard says correctly what the free version leaves out:** Agent Studio, the office editor, Cron jobs, the SMS panel and the agent browser. Voice is free and was listed as locked by mistake. Corrected in every language.

**You already have a key?** There is nothing to do. An unlocked office stays unlocked, and your key keeps working when you install again.

## [Updating](https://github.com/eliautobot/my-virtual-office/blob/v0.23.5/docs/UPDATING.md)

Back up your office data, update the application and refresh the browser. To pin this release, use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.23.5`. Coming from any 0.23 version there is nothing to set up again, and going back works with the same data.

Coming from 0.22.0 or older? Read [Before you update](https://github.com/eliautobot/my-virtual-office/blob/v0.23.5/docs/RELEASE-NOTES-0.23.0.md#before-you-update) in the 0.23.0 notes first: OpenCode and Antigravity are set up again, once.
