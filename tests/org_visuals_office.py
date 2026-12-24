"""The real office server for tests/test_org_visuals_live.mjs (no tests of its own): scratch data, made-up agents, no provider.

Started with an empty environment and an empty PATH (the test sees to both), so importing the server finds no installed
agent program. Prints one JSON line when it listens, then answers one JSON line for each on standard input:
{"by": agent key or "person", "do": method of the organization service, "args": [...], "kw": {...}}, or {"passcode": "..."}.
"""

import json
import os
import shutil
import sys
import threading
from pathlib import Path

for _name in ("hermes", "claude", "codex", "openclaw", "opencode", "agy"):
    if shutil.which(_name):
        raise SystemExit(f"not sealed: {_name} is on the PATH")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
import office_org  # noqa: E402
import server  # noqa: E402
from office_org import model  # noqa: E402


def main():
    port = int(sys.argv[1])
    layout = json.loads((Path(server.STATUS_DIR) / "office-config.json").read_text(encoding="utf-8"))
    rows = [{"id": agent["id"], "statusKey": agent["statusKey"], "name": agent["name"], "role": "Agent", "emoji": "",
             "providerKind": "lab"} for agent in layout["agents"]]
    server.get_roster = lambda: [dict(row) for row in rows]
    server._life_start()
    server._org_start()
    service, person = office_org.CTX.space().service, model.person("test")
    service.claim = lambda limit: []                  # (nobody is woken: there is no provider here)
    for row in rows:
        service.invite(person, [row["statusKey"]])
        service.set_onboarding(row["statusKey"], "orienting")
        service.set_onboarding(row["statusKey"], "ready")
    httpd = server.VirtualOfficeThreadingHTTPServer(("127.0.0.1", port), server.OfficeHandler)
    httpd.block_on_close = False
    threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    out = os.fdopen(os.dup(3), "w", encoding="utf-8")

    def say(value):
        out.write(json.dumps(value, default=str) + "\n")
        out.flush()
    say({"ok": True})
    for line in sys.stdin:
        ask = json.loads(line)
        try:
            if "passcode" in ask:
                server.ACCESS_STORE.set_passcode(ask["passcode"])
                say({"ok": True})
                continue
            actor = person if ask["by"] == "person" else model.agent_actor(ask["by"], "test")
            say({"ok": True, "result": getattr(service, ask["do"])(actor, *ask.get("args", []), **ask.get("kw", {}))})
        except model.OrgError as exc:
            say({"ok": False, "error": exc.code, "message": exc.message})
    httpd.shutdown()
    office_org.shutdown()


if __name__ == "__main__":
    main()
