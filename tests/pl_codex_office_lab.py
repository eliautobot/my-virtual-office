"""Codex Agent Providers acceptance through a running office (not in the offline suite): Agent Providers lists Codex; a
"this computer" connection reaches the host's Codex background service through its control socket; the office's own
older Codex agent stands down and its desk (codex-main) passes to the native one; an address connection (WebSocket, a
capability token) reaches a lab Codex whose model is tests/fixtures/codex/mock-responses.mjs; a chat there through the
office's chat routes answers, asks for an approval answered through the office, takes a permission preset and keeps its
record; an SSH connection reaches a Codex over `codex app-server proxy`; the sub-menu reads Codex's account.

  LAB_WS=ws://127.0.0.1:<port> LAB_TOKEN=<file> [SSH_HOST=127.0.0.1 SSH_USER=<user> SSH_KEY=<private key file>] \\
    python3 tests/pl_codex_office_lab.py <office port>
"""
import http.client
import json
import os
import sys
import time

PORT = int(sys.argv[1])
RESULTS = []


def req(method, path, body=None, timeout=60):
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=timeout)
    c.request(method, path, body=json.dumps(body) if body is not None else None,
              headers={"Content-Type": "application/json"} if body is not None else {})
    r = c.getresponse()
    raw = r.read()
    c.close()
    try:
        return r.status, json.loads(raw)
    except ValueError:
        return r.status, raw[:300]


def check(name, ok, detail=""):
    RESULTS.append(bool(ok))
    print(f"{'ok' if ok else 'not ok'} - {name}" + (f" — {str(detail)[:300]}" if not ok and detail else ""))


def provider(cid):
    return next((p for p in req("GET", "/api/agent-providers")[1].get("providers", []) if p["id"] == cid), None)


def wait_state(cid, want=("connected",), secs=60):
    end, st = time.time() + secs, None
    while time.time() < end:
        p = provider(cid)
        st = (p or {}).get("status") or {}
        if st.get("state") in want or st.get("state") == "error":
            return st, p
        time.sleep(0.5)
    return st, provider(cid)


def agent_of(cid, native, secs=30):
    end = time.time() + secs
    while time.time() < end:
        s, d = req("GET", "/api/pl/agents")
        for a in d.get("agents", []):
            if (a.get("provider") or {}).get("connectionId") == cid and a.get("key", "").endswith(f"-{native}"):
                return a
        time.sleep(0.5)
    return None


def run(agent, session, text, on_event=None, secs=60):
    s, r = req("POST", "/api/providers/runs", {"agent": agent, "session": session, "input": text})
    if s != 200:
        return None, [], r
    run_id, since, events, end = r["runId"], 0, [], time.time() + secs
    while time.time() < end:
        s, e = req("GET", f"/api/providers/runs/events?run={run_id}&since={since}")
        for x in e.get("events", []):
            since = max(since, x["seq"])
            events.append(x["event"])
            if on_event:
                on_event(run_id, x["event"])
        if e.get("done"):
            break
        time.sleep(0.3)
    return run_id, events, next((x for x in events if x.get("type") == "run.end"), None)


def roster_codex():
    s, d = req("GET", "/api/agents")
    rows = d if isinstance(d, list) else d.get("agents", [])
    return [r for r in rows if str(r.get("providerKind") or "") == "codex"]


end = time.time() + 60
while time.time() < end:
    try:
        s, h = req("GET", "/health")
        if s == 200 and (h.get("providerLayer") or {}).get("running"):
            break
    except OSError:
        pass
    time.sleep(1)

s, ap = req("GET", "/api/agent-providers")
kind = next((k for k in ap.get("kinds", []) if k["id"] == "codex"), None)
check("Agent Providers offers Codex, with its three ways to connect", kind and [f for f in kind["fields"] if f["key"] == "mode"][0]["options"] == ["local", "ssh", "websocket"],
      json.dumps(kind)[:200] if kind else ap)
check("the office's own older Codex agent is listed before", any(r.get("id") == "codex-main" for r in roster_codex()), roster_codex())

# this computer
s, local = req("POST", "/api/connections", {"kind": "codex", "label": "This computer", "scope": "installation",
                                             "config": {"mode": "local", "access": "full", "start": False}})
check("a 'this computer' connection is made", s == 200 and local.get("id"), local)
st, p = wait_state(local["id"])
check("it connects to the host's Codex background service", st.get("state") == "connected", st)
main = agent_of(local["id"], "main")
check("its general Codex agent is listed", main and main.get("name"), main)
time.sleep(6)
rows = roster_codex()
check("one Codex agent on the roster, the native one (its connection pl-<id>), with the old desk's id (codex-main)",
      [r.get("providerConnectionId") for r in rows if r.get("id") == "codex-main"] == [f"pl-{local['id']}"],
      [(r.get("id"), r.get("providerConnectionId"), r.get("name")) for r in rows])
s, ov = req("POST", "/api/agent-providers/call", {"id": local["id"], "method": "overview", "params": {}})
check("the sub-menu reads Codex's account and version", s == 200 and (ov.get("version") or "").startswith("0.") and ov.get("account"), ov)
s, sess = req("GET", f"/api/chat-sessions/sync?agent={main['id']}") if main else (0, {})

# an address (the lab Codex with the mock model)
token = open(os.environ["LAB_TOKEN"]).read().strip()
s, lab = req("POST", "/api/connections", {"kind": "codex", "label": "Lab Codex", "scope": "installation",
                                           "config": {"mode": "websocket", "url": os.environ["LAB_WS"], "access": "full"}, "secrets": {"token": token}})
st, p = wait_state(lab["id"])
check("an address connection with a capability token connects", st.get("state") == "connected", st)
labmain = agent_of(lab["id"], "main")
s, created = req("POST", "/api/chat-sessions/create", {"agent": labmain["id"], "label": "New chat"})
sid = created["session"]["id"]
rid, ev, end_ = run(labmain["id"], sid, "MOCK say office-e2e-ok")
check("a chat through the office answers (its events through the office's run stream)", end_ and end_.get("status") == "ok" and "office-e2e-ok" in (end_.get("text") or ""), end_)
outside = "/tmp/vo-codex-lab/e2e-outside.txt"
try:
    os.unlink(outside)
except OSError:
    pass
asked = []


def approve(run_id, e):
    if e.get("type") == "approval.requested" and not asked:
        asked.append(e)
        req("POST", "/api/providers/approvals", {"run": run_id, "approval": e["approvalId"], "approved": True, "decision": "allow-once"})


rid, ev, end_ = run(labmain["id"], sid, f"MOCK escalate touch {outside}", on_event=approve)
check("an approval card reaches the office and is answered there; the command runs", asked and asked[0].get("options") and os.path.exists(outside) and end_ and end_.get("status") == "ok",
      [asked[:1], end_])
s, perm = req("GET", f"/api/providers/permissions?agent={labmain['id']}&session={sid}")
check("the chat's permission presets (Codex's profiles) and its mode", s == 200 and any(o["id"] == "read-only" for o in perm.get("options", [])) and perm.get("modes"), perm)
s, pr = req("POST", "/api/chat-sessions/prefs", {"agent": labmain["id"], "session": sid, "permissions": "read-only"})
s, perm2 = req("GET", f"/api/providers/permissions?agent={labmain['id']}&session={sid}")
check("a preset chosen in the chat is set on Codex's thread", perm2.get("mode") == "read-only", perm2)
s, hist = req("GET", f"/api/providers/history?agent={labmain['id']}&session={sid}")
msgs = hist.get("messages", [])
check("the chat's record comes from Codex (with the command step)", any(m.get("role") == "user" for m in msgs) and any((m.get("meta") or {}).get("steps") for m in msgs), [m.get("role") for m in msgs])
s, models = req("GET", f"/api/providers/models?agent={labmain['id']}")
check("the model picker lists Codex's models with their thinking levels", s == 200 and models.get("models") and models["models"][0].get("effort"), str(models)[:200])

# another computer, over SSH
if os.environ.get("SSH_KEY"):
    key = open(os.environ["SSH_KEY"]).read()
    s, ssh = req("POST", "/api/connections", {"kind": "codex", "label": "Over SSH", "scope": "installation",
                                               "config": {"mode": "ssh", "host": os.environ.get("SSH_HOST", "127.0.0.1"), "user": os.environ.get("SSH_USER", ""), "access": "chat"},
                                               "secrets": {"key": key}})
    st, p = wait_state(ssh["id"], secs=90)
    check("an SSH connection reaches Codex there (codex app-server proxy) and learns its host key", st.get("state") == "connected", st)
    sshmain = agent_of(ssh["id"], "main")
    check("its agent is listed", bool(sshmain), sshmain)
    s, out = req("POST", "/api/agent-providers/call", {"id": ssh["id"], "method": "config.set", "params": {"key": "model", "value": "gpt-6-luna"}})
    check("Chat only access: a settings change is refused", s == 403, (s, out))
    req("POST", "/api/connections/remove", {"id": ssh["id"]})

failed = RESULTS.count(False)
print(f"\n{len(RESULTS) - failed} of {len(RESULTS)} passed")
sys.exit(1 if failed else 0)
