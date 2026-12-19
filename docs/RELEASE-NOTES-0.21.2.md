# My Virtual Office v0.21.2

## Hermes thinking levels, model by model

The thinking picker of a Hermes agent now offers the levels each model has, the way Hermes Desktop does. Before, it often showed only a short generic list (Off, Low, Medium, High) because the chat's model was not recognized.

- **Each model's own levels.** A model that declares its levels in Hermes offers exactly those. Others offer Hermes' full ladder: Off, Minimal, Low, Medium, High, Extra High, Max and Ultra. **Persistent** appears only on models that offer it, such as GPT-6.3 Astra.
- **Off** is missing where thinking is mandatory. A model that does not think has no thinking control at all.
- **What the model really uses.** When a model sends a different level than the one you picked, the pill shows both, for example **Ultra→Max**, and the menu says *Sends Max on this route*. It updates as soon as you choose a level.
- **The right model.** The chat finds its model by the names Hermes uses for the provider, including custom providers.
- **Older Hermes versions.** Hermes before 0.21.6 has no Max or Ultra, so they are not offered there.

## [Updating](https://github.com/eliautobot/my-virtual-office/blob/v0.21.2/docs/UPDATING.md)

Back up your data, update the application and refresh the browser. To pin this release use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.21.2`. Existing Hermes connections, chats and settings are kept.
