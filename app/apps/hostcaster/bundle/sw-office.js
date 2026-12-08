// Host-Caster in My Virtual Office: only Your devices' songs (<scope>_hc_remote/<device>/<song>, sw-remote.js), read
// through the page that plays them. No cache: the office serves whole copies of the app. Built by build-office.mjs.
importScripts('sw-remote.js?v=2');
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(self.hcRemote.PREFIX)) return;
  let settle;
  const over = new Promise((resolve) => (settle = resolve));
  if (typeof event.waitUntil === 'function') event.waitUntil(over);
  const bridge = self.hcRemote;
  const noPage = () => {
    settle();
    return bridge.failResponse(503, 'No Host-Caster window to read the song');
  };
  event.respondWith(
    bridge
      .findClient(self.clients, event.clientId)
      .then((client) => (client ? bridge.respond(req, client, { onSettled: settle }) : noPage()))
      .catch(noPage),
  );
});
self.addEventListener('message', (event) => self.hcRemote.answerPing(event));
