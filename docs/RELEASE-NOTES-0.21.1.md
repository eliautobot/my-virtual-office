# My Virtual Office v0.21.1

## Hermes connections recover by themselves

A Hermes backend that was slow, restarting or briefly answered with an error page (for example a proxy's "502 Bad Gateway") could leave its connection stuck at *No Hermes backend answered here* until someone clicked **Reconnect**. While it was stuck, the model picker stayed empty and some chats would not open. The office now rides out these moments.

- **Agent Providers** shows the connection *offline* with the reason and reconnects by itself, usually within seconds.
- Only problems you have to fix stop a connection: a wrong address, password or session token, a host name Hermes refuses, or a sign-in route a proxy blocks. A wrong password is never tried again by itself, so your Hermes account cannot be locked out. An address that answered as something else is still checked now and then, and connects once Hermes answers there.
- **Test** now tries to connect again at once instead of repeating the last error.

## Long Hermes chats

- While Hermes is still preparing a large answer, the connection stays open as long as the network link itself responds. A backend that sends nothing of its own for more than two minutes is reconnected instead of being kept forever.
- A long chat with a reply that was stopped part-way reads Hermes' full transcript once, not on every open. Open such a chat twice: the second time it appears much faster.
- A reconnect while the sign-in is being renewed keeps the renewed sign-in, so Hermes does not ask for the password again.
- An answer from Hermes that breaks off midway is reported as an error instead of an empty chat or chat list. Chat lists ask for at most 100 sessions at a time, the most Hermes 1.0 accepts.

## [Updating](https://github.com/eliautobot/my-virtual-office/blob/v0.21.1/docs/UPDATING.md)

Back up your data, update the application and refresh the browser. To pin this release use `VO_IMAGE=ghcr.io/eliautobot/my-virtual-office:0.21.1`. Existing Hermes connections, their sign-ins and your conversations are kept.
