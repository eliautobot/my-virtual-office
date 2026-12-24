"""The page stream of one company (docs/dev/ORGANIZATION-CONTRACT.md sections 7 and 9).

"OrgBus" is a provider_hub.ChatHub with one key, like office life's bus, so provider_hub.serve_sse serves it unchanged.
Its numbers are the numbers of the recorded events: "state.seq" and the stream fit together without a gap, and nothing
is ever shown that was not recorded first.

Frame: {"seq", "ts", "scope": "connection", "session": "", "event": {"type", "at", "actor_kind", "actor", "job",
"thread", "branch", "agent", "data", ...}}. The subject of an "org.<x>" event is the whole public object under <x>
("job" in org.job, with "change", "from" and "to"); otherwise job, thread, branch and agent are ids. The last frame of
a change carries "health": {branch id: health} for the branches it touched.
"""

import collections

import provider_hub

ORG_KEY = ("org", provider_hub.STAR, provider_hub.STAR)
RING_MAX = 600        # (a frame can hold a whole job; a page that missed more reads the state again)


class OrgBus(provider_hub.ChatHub):
    def __init__(self, **kwargs):
        super().__init__(ring_max=RING_MAX, **kwargs)

    def start_at(self, seq):
        """The last recorded event at start: a page that saw less than this reads the state again."""
        with self._lock:
            self.base = self._seq = int(seq)
            self._rings.clear()
            self._evicted.clear()

    def publish(self, event, *_args, **_kwargs):
        """Fan out one recorded event (it carries its own "seq"; the store calls this in the order of the record)."""
        body = {name: value for name, value in event.items() if name != "seq"}
        if event["type"] == "org.job":
            body.update({name: event["data"].get(name) for name in ("change", "from", "to")})
        frame = {"seq": event["seq"], "ts": event["at"], "scope": "connection", "session": "", "event": body}
        with self._lock:
            self._seq = max(self._seq, event["seq"])
            ring = self._rings.setdefault(ORG_KEY, collections.deque())
            ring.append(frame)
            self._trim(ORG_KEY, ring)
            targets = list(self._subs)
        for sub in targets:
            sub.put(frame)
        return frame

    def end(self):
        """Close every open page stream (the practice company was removed): each page is told to read the state again."""
        with self._lock:
            targets = list(self._subs)
        for sub in targets:
            sub.overflowed = True
