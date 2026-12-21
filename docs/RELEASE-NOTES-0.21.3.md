# My Virtual Office v0.21.3

## Start a Hermes chat directly in the office

Some Hermes servers let you continue a chat from Hermes Desktop but rejected a new one with `invalid_params`. You can now start a new chat in the office and send the first message with your chosen model and thinking level. You don't need to open Desktop first.

## Edit, regenerate and answer prompts

- Edit a message or regenerate an answer. The office waits for Hermes to confirm where the new turn should start. If the conversation changed in the meantime, it stops instead of adding a duplicate message.
- Choose Allow or Deny on a tool request, or answer a question. The response goes to the turn that asked. After a reconnect, only prompts that Hermes still considers open are restored.

The office checks which session protocol the server offers on every connection, just as Hermes Desktop does. Older servers keep their existing request format. There is no new setting to choose.

## [Updating](https://github.com/eliautobot/my-virtual-office/blob/v0.21.3/docs/UPDATING.md)

Back up your data, update the application and refresh the browser. To pin this release use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.21.3`. You can keep your existing Hermes connections, chats and settings.
