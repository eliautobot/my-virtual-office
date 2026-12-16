# MausBot in My Virtual Office

Pair the office once per **OpenMausBot server**, not once per bot. The office is a device,
like another client of that server. MausBot continues to run the bots, store their tasks and
use its configured models. No model API key, local MausBot installation on the office host,
browser automation or MCP bridge is required.

## Connect

1. On the computer running MausBot open **Settings → Devices → Add a device → Computer**.
   Choose **Open this computer elsewhere** if asked. On server installations use **Create
   pairing code**. Keep this screen open until the office connects. Treat the link as a secret.
2. In the office open **Agent Providers → Add provider → MausBot**. Name the connection.
   For a local or private server, an administrator must choose **This installation**.
3. Paste the direct pairing link into **MausBot address**. The office separates the server
   address and the masked code. Alternatively, enter the server address and 12-character
   code separately. **Find** checks the usual local addresses and known servers; it does
   not scan your network or bypass pairing.
4. Choose **Chat only** or **Chat and management**, then **Connect MausBot**.
   Choose **Bots → Chat** or click a bot's desk. Names may repeat; each bot is linked by
   its server connection and native ID, not its display name.

The **office server** must be able to reach the MausBot server. Use a direct web address
without a path, query, credentials or redirect. Pairing links use the form
`https://your-server.example/pair#code=XXXX-XXXX-XXXX`. Phone-only QR invites and relay
sign-ins are not direct server links. Use HTTPS, especially outside a trusted network.
Plain HTTP is restricted to local/private addresses for administrators. In Docker,
`127.0.0.1` may refer to the office container rather than the computer hosting MausBot.
Use an address already reachable from the office. A proxy must support streaming responses.

## What the office can do

* **Bots and desks:** discover visible bots, follow renames and activity, and show waiting
  tasks. The office reconnects after a network interruption without resending a turn.
* **Chat:** open a native task or start a new one, stream replies, browse history, attach
  files and pictures, see tool activity, answer questions, handle supported approvals
  and stop a turn. Task titles, models, thinking levels, archive and deletion use MausBot's
  own controls when available. These are real conversations, not copies in a sandbox.
* **Management:** create or edit bots, shared channels and scheduled routines. Changes
  are reviewed before saving. **Channels → Messages** reads recent text in the active
  shared task and can send to the channel or mention a member. It does not list private DMs.
* **Access:** chat-only devices can still instruct a bot and answer its requests. Chat only
  blocks workspace management and channel posting; it is not a read-only viewer. Management
  requires permission to manage the connection in MVO, **Chat and management** in the
  connection and **Full access** on the paired MausBot device. A limited device stays limited
  even if you choose full access here. Keep machine access, device administration, provider
  keys, desktop control and advanced routine settings in MausBot itself.

## Using the chat window

* **Projects:** A project organizes office chats. If you save instructions, MVO sends
  the current project name and instructions as user context with each new message
  in that project. This is not a global change to the bot. The context is part of the
  native conversation in MausBot, visible to anyone with access to that conversation.
  Moving a chat out or clearing the instructions stops new context from being sent;
  it does not erase earlier messages. Do not put secrets in project instructions.
* **Questions and approvals:** Answer or skip questions. For supported permission
  requests, allow one action or deny it. This does not change the bot's standing
  permissions. Completed decisions are shown in history.
* **Voice:** Read aloud uses the office's voice settings. Dictation and voice mode
  require a compatible speech service or browser, microphone permission, and a
  secure browser context (HTTPS or localhost). A plain HTTP address on another
  device will not grant microphone access.
* **Files:** Play supported audio and video in the chat, or download the original.
  Use the buttons below an image to download or copy it; select the image to zoom.
  PC tabs reflect available features. A MausBot pairing does not grant screen access.
* **Keyboard:** Enter sends. Shift+Enter inserts a line break, including with a
  keyboard connected to a touch device.

## Reconnect or remove

MVO exchanges the one-time code for a server-specific device session, encrypts the session
with its normal provider credential store and discards the accepted code. A restart does not
require pairing again. For an expired code or revoked session use **Connection → Edit** and
enter a new code. Changing the address also requires a fresh code. Revoke the old device on
the previous server when moving a connection.

Switching a connection off retains its pairing. **Remove** retires its desks and asks MausBot
to sign the device out when connected. If the server was unavailable or the connection was
off, check **Settings → Devices** in MausBot and revoke **My Virtual Office** there. Removing
a connection does not delete the underlying bots.

## Verification for contributors

From the repository root with the usual office test dependencies installed:

```sh
node tests/test_pl_maus_link.mjs
node tests/test_pl_maus_chat.mjs
node tests/test_pl_maus_translation.mjs
node tests/test_pl_maus_window.cjs
node tests/test_pl_maus_menu.mjs
```

For integration tests, use Node 24+ and set `OMB_CLI` to the absolute path of an installed
`openmausbot/cli.js` (tested with 0.1.207). Run `node tests/test_pl_maus_lab.mjs` and rerun
`node tests/test_pl_maus_menu.mjs`. The lab starts disposable servers on loopback with
temporary homes and a scripted local text model, not a user's existing installation or account.
