"""run_turn: what may be sent again and what may not, against a stand-in for the provider layer's HTTP routes."""
import json
import os
import socket
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
import provider_layer_turns as turns  # noqa: E402

DROP = object()     # close the connection without an answer


class FakeLayer:
    """Answers the routes a turn uses. ``runs``: what each POST of a message gets, in order; ``polls``: each look at the run;
    ``library``: the ids that are still in the Library; ``keep``: what the Library says about each file an agent sent."""

    def __init__(self, runs=None, polls=None, create=None, interrupt=None, library=(), keep=None, stopping=None):
        self.runs, self.polls, self.create = list(runs or []), list(polls or []), create
        self.interrupt, self.sent, self.chats, self.stops, self.up = interrupt, [], 0, 0, True
        self.library, self.keep, self.kept, self.files = library, list(keep or []), [], []
        self.stopping, self.asked, self.expects = list(stopping or []), [], []      # stopping: what each request to stop gets
        self.created, self.listed, self.renamed, self.rename = [], [], [], (200, {})       # listed: the agent's chats as the layer has them
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, answer):
                if answer is DROP:
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.close_connection = True
                    return
                status, body = answer
                raw = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                if self.path == "/api/chat-sessions/create":
                    fake.chats += 1
                    fake.created.append(body)
                    return self.reply(fake.create or (200, {"session": {"id": fake.chats}}))
                if self.path == "/api/chat-sessions/rename":
                    fake.renamed.append(body)
                    return self.reply(fake.rename)
                if self.path == "/api/providers/interrupt":
                    fake.stops += 1
                    fake.asked.append(body)
                    answer = fake.stopping.pop(0) if fake.stopping else (200, {"ok": True})
                    if answer[0] != 200:
                        return self.reply(answer)
                    if fake.interrupt:
                        fake.polls = list(fake.interrupt)
                    return self.reply((200, {"ok": True}))
                if self.path == "/api/providers/approvals":
                    fake.asked.append(body)
                    return self.reply((200, {"ok": True}))
                if self.path == "/api/chat-sessions/delete":
                    fake.asked.append(body)
                    return self.reply(fake.stopping.pop(0) if fake.stopping else (200, {"deleted": body["session"]}))
                if self.path == "/api/chat/attachments/keep":
                    fake.kept.append(body)
                    return self.reply(fake.keep.pop(0) if fake.keep else (502, {"error": "no", "code": "unavailable"}))
                fake.sent.append((body["session"], body["input"]))
                fake.files.append(body.get("attachments"))
                fake.expects.append(body.get("expect"))
                return self.reply(fake.runs.pop(0) if fake.runs else (200, {"runId": "r1"}))

            def do_GET(self):
                if self.path.startswith("/api/chat-sessions?"):
                    return self.reply((200, {"sessions": fake.listed}))
                if urlsplit(self.path).path == "/api/chat/attachments":
                    return self.reply((200, {"attachments": [{"id": ident} for ident in fake.library]}))
                parse_qs(urlsplit(self.path).query)
                answer = fake.polls[0] if len(fake.polls) == 1 else fake.polls.pop(0) if fake.polls else (200, {"done": False, "events": []})
                return self.reply(answer)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()

    def office_principal(self):
        return "signed"

    def ready(self):
        return self.up

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def end(status="ok", text="done", seq=2, **more):
    return 200, {"done": True, "events": [{"seq": seq, "event": {"type": "run.end", "status": status, "text": text, **more}}],
                 "uncertain": more.get("uncertain", False)}


@pytest.fixture
def layer(monkeypatch):
    made = []
    monkeypatch.setattr(turns, "chat_agent", lambda office_id: 7 if office_id == "ada" else None)
    monkeypatch.setattr(turns, "POLL_S", 0.01)
    monkeypatch.setattr(turns, "RECONNECT_S", 0.15)
    monkeypatch.setattr(turns, "STOP_WAIT_S", 0.15)
    monkeypatch.setattr(turns, "STOP_AGAIN_S", 0.03)

    def make(**kwargs):
        made.append(FakeLayer(**kwargs))
        return made[-1]
    yield make
    for fake in made:
        fake.close()


def turn(fake, **kwargs):
    return turns.run_turn(fake, "ada", "hello", chats=kwargs.pop("chats", turns.Chats()), **kwargs)


def test_a_turn_tells_its_run_before_its_steps_and_returns_the_answer(layer):
    fake, seen = layer(polls=[(200, {"events": [{"seq": 1, "event": {"type": "tool.start", "name": "read"}}]}), end()]), []
    out = turn(fake, on_event=seen.append)
    assert (out["ok"], out["reply"], out["tools"], out["runId"], out["sent"], out["uncertain"]) == (True, "done", ["read"], "r1", True, False)
    assert [e["type"] for e in seen] == ["run.accepted", "tool.start", "run.end"]


def test_an_uncertain_send_is_never_repeated(layer):
    fake = layer(runs=[(502, {"error": "It may or may not have started", "code": "run_uncertain"})])
    out = turn(fake)
    assert out["uncertain"] and out["sent"] and not out["ok"] and len(fake.sent) == 1


def test_an_answer_lost_after_sending_is_uncertain_and_not_repeated(layer):
    fake = layer(runs=[DROP])
    out = turn(fake)
    assert out["uncertain"] and out["code"] == "run_uncertain" and len(fake.sent) == 1


@pytest.mark.parametrize("status,code", [(502, "provider_error"), (502, "timeout"), (500, ""), (503, "")])
def test_an_unclear_failure_counts_as_maybe_sent(layer, status, code):
    fake = layer(runs=[(status, {"error": "no", "code": code})])
    out = turn(fake)
    assert out["uncertain"] and len(fake.sent) == 1


@pytest.mark.parametrize("status,code", [(409, "busy"), (400, "bad_request"), (403, "forbidden"), (501, "unsupported"),
                                         (502, "host_down"), (409, "context_unconfirmed")])
def test_a_refusal_is_known_not_to_have_been_sent(layer, status, code):
    fake = layer(runs=[(status, {"error": "no", "code": code})])
    out = turn(fake)
    assert not out["sent"] and not out["uncertain"] and out["code"] == code and len(fake.sent) == 1


def test_a_removed_chat_is_replaced_once(layer):
    chats = turns.Chats()
    chats.set(("7", "Office task"), 99)
    fake = layer(runs=[(404, {"error": "No such session", "code": "not_found"}), (200, {"runId": "r2"})], polls=[end()])
    out = turn(fake, chats=chats)
    assert out["ok"] and [chat for chat, _ in fake.sent] == [99, 1] and chats.get(("7", "Office task")) == 1
    again = layer(runs=[(404, {"code": "not_found"})] * 3)
    assert not turn(again)["sent"] and len(again.sent) == 2


def test_nothing_is_sent_when_the_layer_is_down_or_the_agent_is_unknown(layer):
    fake = layer()
    fake.up = False
    assert turn(fake)["code"] == "layer_down" and not fake.sent
    fake.up = True
    assert turns.run_turn(fake, "nobody", "x")["code"] == "unknown_agent"
    port, fake.port = fake.port, 1
    out = turn(fake)
    fake.port = port
    assert out["code"] == "layer_down" and not out["sent"] and not out["uncertain"]


def test_a_short_drop_while_following_a_run_is_survived(layer):
    fake = layer(polls=[DROP, (500, {"error": "hiccup"}), DROP, end()])
    assert turn(fake)["ok"]


@pytest.mark.parametrize("polls", [[DROP], [(404, {"error": "No such run"})], [(200, {"done": True, "events": []})]])
def test_a_run_that_can_no_longer_be_followed_is_uncertain(layer, polls):
    out = turn(layer(polls=polls))
    assert out["uncertain"] and out["code"] == "run_lost" and out["runId"] == "r1"


def test_a_timeout_stops_the_run_and_says_whether_it_stopped(layer):
    fake = layer(interrupt=[end("interrupted", "half")])
    out = turn(fake, timeout=0.05)
    assert out["code"] == "timeout" and out["_status"] == 504 and not out["uncertain"] and out["reply"] == "half" and fake.stops == 1
    silent = layer()
    out = turn(silent, timeout=0.05)
    assert out["code"] == "stop_unconfirmed" and out["uncertain"] and silent.stops == 1


def test_a_stop_can_be_asked_for(layer):
    fake = layer(interrupt=[end("interrupted", "")])
    out = turn(fake, stopped=lambda: True)
    assert out["code"] == "stopped" and fake.stops == 1


def test_any_agent_of_the_office_has_one_that_answers(monkeypatch):
    class Layer:
        subscribers = []

        def ready(self):
            return True
    ids = turns.provider_layer_ids.OfficeIds(Layer())
    answers = [{"agents": [{"officeId": "main", "layerId": 1}], "own": [{"officeId": "claude", "layerId": 5}, {"officeId": "main", "layerId": 9}]},
               {"agents": [{"officeId": "main", "layerId": 1}], "own": [{"officeId": "fresh", "layerId": 6}]}]

    def refresh(timeout=1.5):
        if len(answers) == 0:
            return False
        answer = answers.pop(0)
        ids.rows = {row["officeId"]: row for row in answer["agents"]}
        ids.own = {row["officeId"]: row["layerId"] for row in answer["own"]}
        ids.loaded_at = turns.time.time() - 10       # (old enough to look again for one that is missing)
        return True
    ids.refresh = refresh
    monkeypatch.setattr(turns.provider_layer_ids, "_IDS", ids)
    assert turns.chat_agent("claude") == 5 and turns.layer_agent("claude") is None    # (its other features stay the office's own)
    assert turns.chat_agent("main") == 9                                              # (the office shows its own under a shared id)
    assert turns.chat_agent("fresh") == 6                                             # (added since the last look)
    assert turns.chat_agent("nobody") is None and turns.chat_agent("") is None


def test_the_layer_knows_the_offices_own_agents_by_their_key_and_the_others_by_their_id(monkeypatch):
    class Layer:
        subscribers = []

        def ready(self):
            return True
    looked, ids = [], turns.provider_layer_ids.OfficeIds(Layer())
    ids.rows, ids.own, ids.loaded_at = {"main": {"layerId": 1}}, {"opencode:opal": 5, "main-2": 8}, turns.time.time() - 10

    def refresh(timeout=1.5):
        looked.append(1)
        ids.own["antigravity:gravity"], ids.loaded_at = 6, turns.time.time()
        return True
    ids.refresh = refresh
    monkeypatch.setattr(turns.provider_layer_ids, "_IDS", ids)
    known = turns.provider_layer_ids.known_as
    assert known("opencode:opal", "opencode-opal") == "opencode:opal"      # (its key and its agent id differ)
    assert known("elix", "main") == "main" and known("main", None) == "main"
    assert known("main-2", "main") == "main-2"                             # (not the gateway's agent that has its id)
    assert known("antigravity:gravity", "antigravity-gravity", look=False) == "antigravity-gravity" and not looked
    assert known("antigravity:gravity", "antigravity-gravity") == "antigravity:gravity" and len(looked) == 1
    assert known("nobody", "n1") == "n1" and len(looked) == 1              # (looked a moment ago)
    assert all(turns.chat_agent(known(*pair)) == lid for pair, lid in ((("opencode:opal", "opencode-opal"), 5), (("elix", "main"), 1)))


def test_a_run_somebody_stopped_elsewhere_says_so(layer):
    out = turn(layer(polls=[end("stopped", "half")]))
    assert out["code"] == "stopped" and out["sent"] and not out["uncertain"] and out["reply"] == "half"


def test_contact_lost_during_a_turn_is_uncertain(layer):
    """Every provider ends such a run as 'interrupted': what the agent did, and may still be doing, is unknown."""
    out = turn(layer(polls=[end("interrupted", "half")]))
    assert (out["code"], out["sent"], out["uncertain"], out["ok"]) == ("run_uncertain", True, True, False)


def test_a_provider_that_is_not_there_got_nothing(layer):
    fake = layer(runs=[(502, {"error": "The gateway did not answer in time", "code": "not_sent"})])
    out = turn(fake)
    assert (out["sent"], out["uncertain"], out["code"], len(fake.sent)) == (False, False, "not_sent", 1)


def test_a_failing_listener_never_ends_the_turn(layer):
    def boom(event):
        raise RuntimeError("listener")
    assert turn(layer(polls=[end()]), on_event=boom)["ok"]


def test_chats_outlive_the_process_and_stay_bounded(monkeypatch):
    kept = {}
    save = lambda rows: (kept.clear(), kept.update(rows))  # noqa: E731
    turns.Chats(lambda: dict(kept), save).set(("7", "Job 1"), 12)
    assert turns.Chats(lambda: dict(kept), save).get(("7", "Job 1")) == 12
    monkeypatch.setattr(turns.Chats, "LIMIT", 3)
    chats = turns.Chats(lambda: dict(kept), save)
    for n in range(5):
        chats.set(("7", f"n{n}"), n)
    assert len(kept) == 3 and chats.get(("7", "n4")) == 4 and chats.get(("7", "Job 1")) is None


def test_a_chat_that_cannot_be_saved_is_not_used_as_if_it_was():
    def full(rows):
        raise OSError("disk full")
    chats = turns.Chats(dict, full)
    with pytest.raises(OSError):
        chats.set(("7", "x"), 1)
    assert chats.get(("7", "x")) is None


def test_nothing_is_sent_when_the_chat_cannot_be_saved(layer):
    def full(rows):
        raise OSError(28, "No space left on device")
    fake = layer()
    out = turn(fake, chats=turns.Chats(dict, full))
    assert out["code"] == "not_saved" and not out["sent"] and not out["uncertain"] and not fake.sent


def test_projects_and_a2a_keep_their_answer_shape(layer):
    out = turns.agent_turn(layer(polls=[end()]), "ada", "hello")
    assert out["ok"] and out["reply"] == "done" and out["sessionId"] and out["runId"] == "r1"
    bad = turns.agent_turn(layer(), "nobody", "hello")
    assert not bad["ok"] and bad["error"] and bad["_status"] == 404


# ── files with a message, and with an answer ──
PLAN = {"id": 11, "name": "plan.png", "mime": "image/png", "size": 10}
CLIP = {"id": 12, "name": "clip.mp4", "mime": "video/mp4", "size": 900}
NOTE = {"id": 13, "name": "note.txt", "mime": "text/plain", "size": 5}


def refused(code):
    return 400, {"error": "no", "code": code}


def test_files_go_with_the_message_and_only_when_there_are_some(layer):
    fake, chats = layer(polls=[end()]), turns.Chats()
    turn(fake, chats=chats, files=[PLAN], first_files=[PLAN, NOTE])
    turn(fake, chats=chats, files=[PLAN])
    turn(fake, chats=chats)
    assert fake.files == [[11, 13], [11], None]


@pytest.mark.parametrize("code, library, went, missing", [
    ("unsupported_file", (), [11, 13], ["clip.mp4"]),               # (a connection without video and sound)
    ("too_large", (), [11, 13], ["clip.mp4"]),                      # (the largest)
    ("attachment_gone", (11, 13), [11, 13], ["clip.mp4"]),          # (deleted from the Library since)
    ("attachment_refused", (), None, ["plan.png", "clip.mp4", "note.txt"]),
])
def test_what_a_connection_does_not_take_is_left_out_and_named(layer, code, library, went, missing):
    fake = layer(runs=[refused(code)], polls=[end()], library=library)
    out = turn(fake, files=[PLAN, CLIP, NOTE])
    assert out["ok"] and out["missing"] == missing
    assert fake.files == [[11, 12, 13], went]
    assert "hello" in fake.sent[1][1] and all(name in fake.sent[1][1] for name in missing)


@pytest.mark.parametrize("refusals, went", [(1, ["plan.png", "note.txt", "plan.docx"]), (2, ["plan.png", "note.txt"]), (3, ["plan.png"]), (4, None)])
def test_a_connection_gets_the_kinds_of_files_it_takes(layer, refusals, went):
    """Refused without a word on which: first without video and sound, then what a model reads itself, then pictures only."""
    files = [PLAN, CLIP, NOTE, {"id": 14, "name": "plan.docx", "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "size": 9}]
    fake = layer(runs=[refused("unsupported_file")] * refusals, polls=[end()])
    out = turn(fake, files=files)
    assert out["ok"] and fake.files[-1] == ([one["id"] for one in files if one["name"] in went] if went else None)
    assert sorted(out["missing"]) == sorted(one["name"] for one in files if one["name"] not in (went or []))


def test_a_refusal_that_is_not_about_files_is_not_tried_without_them(layer):
    fake = layer(runs=[(400, {"error": "no", "code": "bad_request"})])
    out = turn(fake, files=[PLAN])
    assert not out["ok"] and len(fake.sent) == 1


def test_an_uncertain_send_with_files_is_never_repeated(layer):
    fake = layer(runs=[(502, {"error": "maybe", "code": "run_uncertain"})])
    assert turn(fake, files=[PLAN])["uncertain"] and len(fake.sent) == 1


def test_what_an_agent_sends_is_kept_or_stays_where_it_is(layer):
    media = [{"src": "/api/providers/media?agent=7&session=1&r=abc&s=def", "name": "drawing.png", "kind": "image"},
             {"src": "/api/providers/media?agent=7&session=1&r=big&s=def", "name": "film.mp4", "kind": "video", "size": 5, "secret": 1},
             {"src": "https://elsewhere.example/x.png", "name": "x.png", "kind": "image"}]
    kept = {"id": 21, "name": "drawing.png", "mime": "image/png", "size": 9, "created": 1}
    fake = layer(polls=[end(media=media)], keep=[(200, {"attachment": kept})])
    out = turn(fake, slot="group:thr_1")
    assert out["files"] == [{"id": 21, "name": "drawing.png", "mime": "image/png", "size": 9}]
    assert out["media"] == [{"src": media[1]["src"], "kind": "video", "name": "film.mp4", "size": 5}]
    assert fake.kept[0] == {"agent": "7", "session": "1", "r": "abc", "s": "def", "name": "drawing.png"}
    # (outside a group chat nothing is copied)
    fake = layer(polls=[end(media=media)])
    assert not turn(fake).get("files") and not fake.kept


def test_how_the_answer_came_to_be(layer):
    steps = [{"type": "tool.start", "toolId": "a", "name": "exec", "toolKind": "execute", "input": "ls"},
             {"type": "tool.update", "toolId": "a", "text": "one "}, {"type": "tool.update", "toolId": "a", "text": "two"},
             {"type": "tool.end", "toolId": "a", "ok": False, "exitCode": 2, "ms": 40, "tab": {"targetId": "t", "url": "https://x.example/", "title": "X", "more": 1}}]
    events = [{"seq": n + 1, "event": event} for n, event in enumerate(steps)]
    fake = layer(polls=[(200, {"events": events}), end(seq=9, model="m", thinking="Hm.", tokensIn=3, ms=70)])
    work = turn(fake)["work"]
    assert work == {"model": "m", "thinking": "Hm.", "tokensIn": 3, "ms": 70, "steps": [
        {"id": "a", "name": "exec", "kind": "execute", "input": "ls", "output": "one two", "ok": False, "exitCode": 2, "ms": 40,
         "tab": {"targetId": "t", "url": "https://x.example/", "title": "X"}}]}


@pytest.mark.parametrize("thoughts", ["done", " done ", "Claude Code completed.", ""])
def test_what_is_no_thought_is_not_shown_as_one(layer, thoughts):
    assert "thinking" not in turn(layer(polls=[end(thinking=thoughts)]))["work"]


# ── providers that differ: chats they lose or never had, runs they cannot stop ──
SLOT = "group:thr_1"


def test_a_provider_that_keeps_no_chat_hears_the_whole_story_every_time(layer):
    """Its chat never gets a name of its own (not_begun): what was said before must come with each message."""
    chats, fake = turns.Chats(), layer(polls=[end()], runs=[(200, {"runId": "r1"}), (409, {"code": "not_begun"}), (200, {"runId": "r2"})])
    assert turn(fake, chats=chats, slot=SLOT, first="everything 1", files=[PLAN], first_files=[PLAN])["ok"]
    out = turn(fake, chats=chats, slot=SLOT, first="everything 2", files=[], first_files=[PLAN])
    assert out["ok"] and [text for _chat, text in fake.sent] == ["everything 1", "hello", "everything 2"]
    assert (fake.files, fake.expects, fake.chats) == ([[11], None, [11]], [False, True, False], 1)


@pytest.mark.parametrize("code", ["context_unconfirmed", "chat_gone"])
def test_a_chat_that_was_lost_at_the_provider_is_begun_again_with_the_whole_story(layer, code):
    chats, seen = turns.Chats(), []
    chats.set(("7", SLOT), 99)
    if code == "chat_gone":           # (the program says so when it is run)
        fake = layer(runs=[(200, {"runId": "r1"}), (200, {"runId": "r2"})], polls=[end("error", "", code=code, error="session not found"), end()])
    else:
        fake = layer(runs=[(409, {"code": code}), (200, {"runId": "r2"})], polls=[end()])
    out = turn(fake, chats=chats, slot=SLOT, first="everything", on_event=seen.append)
    assert out["ok"] and out["runId"] == "r2" and fake.sent == [(99, "hello"), (1, "everything")] and chats.get(("7", SLOT)) == 1
    assert [e["runId"] for e in seen if e["type"] == "run.accepted"][-1] == "r2"


def test_what_is_left_of_a_lost_chat_goes_at_once_or_with_the_group(layer):
    """A group's private chat that is replaced leaves nothing behind; the lost one of a person's label is left alone."""
    for slot, stopping, left in ((SLOT, [], [1]), (SLOT, [(502, {})], [99, 1]), (None, [], None)):
        kept = {}
        chats = turns.Chats(lambda kept=kept: dict(kept), lambda rows, kept=kept: (kept.clear(), kept.update(rows)))
        chats.set(("7", slot or "Office task"), 99)
        fake = layer(runs=[(200, {"runId": "r1"}), (200, {"runId": "r2"})], polls=[end("error", "", code="chat_gone"), end()], stopping=stopping)
        assert turn(fake, chats=chats, slot=slot, first="everything")["ok"]
        assert [body["session"] for body in fake.asked] == ([99] if slot else [])
        if slot:
            assert sorted(chat for _agent, chat in chats.of(slot)) == sorted(left) and chats.get(("7", slot)) == 1 and chats.names() == [slot]
            assert turns.forget(fake, chats, slot) and not kept       # (what could not be deleted then is deleted with the group)
            assert [body["session"] for body in fake.asked][1:] == sorted(left, reverse=True) or left == [1]


def test_a_chat_that_is_gone_again_at_once_is_not_begun_for_ever(layer):
    chats = turns.Chats()
    chats.set(("7", SLOT), 99)
    fake = layer(polls=[end("error", "", code="chat_gone", error="session not found")])
    out = turn(fake, chats=chats, slot=SLOT, first="everything")
    assert not out["ok"] and out["code"] == "run_failed" and len(fake.sent) == 2


@pytest.mark.parametrize("refusal", [(403, {"code": "forbidden"}), (501, {"code": "unsupported"})])
def test_who_cannot_be_stopped_finishes_and_the_answer_counts_as_late(layer, refusal):
    fake = layer(stopping=[refusal], polls=[(200, {"events": []})] * 8 + [end(text="Finished all the same.")])
    out = turn(fake, stopped=lambda: True, slot=SLOT)
    assert out["ok"] and out["late"] is True and out["reply"] == "Finished all the same." and fake.stops == 1


def test_who_cannot_be_stopped_and_never_answers_ends_with_its_time(layer):
    fake = layer(stopping=[(403, {})])
    out = turn(fake, stopped=lambda: True, timeout=0.4)
    assert out["uncertain"] and out["code"] == "stop_unconfirmed" and "cannot be stopped" in out["error"]


def test_a_stop_is_asked_again_and_an_open_approval_is_denied_first(layer):
    ask = {"seq": 1, "event": {"type": "approval.requested", "approvalId": "a1"}}
    seen = []
    fake = layer(stopping=[(409, {"code": "conflict"}), (409, {"code": "stale"})], interrupt=[end("stopped", "")], polls=[(200, {"events": [ask]})])
    out = turn(fake, stopped=lambda: bool(seen and seen[-1]["type"] == "approval.requested"), on_event=seen.append)
    assert out["code"] == "stopped" and not out["uncertain"]
    stop, deny = {"run": "r1", "confirmConversation": True}, {"run": "r1", "approval": "a1", "decision": "deny"}
    assert fake.asked == [stop, deny, stop, stop]


def test_an_answer_that_was_not_stopped_is_not_late(layer):
    assert "late" not in turn(layer(polls=[end()]), slot=SLOT)


def test_only_a_group_s_own_chats_are_forgotten_and_a_provider_that_is_away_is_asked_again(layer):
    chats = turns.Chats()
    for agent, name in (("7", SLOT), ("8", SLOT), ("7", "Company")):
        chats.set((agent, name), 90 + int(agent))
    fake = layer(stopping=[(502, {}), (200, {"kept": True})])
    assert not turns.forget(fake, chats, SLOT) and chats.of(SLOT) == [("7", 97)]
    assert turns.forget(fake, chats, SLOT) and chats.of("Company") == [("7", 97)]
    assert all(body["group"] is True for body in fake.asked) and len(fake.asked) == 3


def test_a_chat_is_found_by_its_label_and_shown_by_its_title(layer):
    chats = turns.Chats()
    fake = layer(polls=[end()])
    assert turn(fake, chats=chats, label="Company", title="Teams")["ok"]
    assert chats.names() == ["Company"] and fake.created[-1]["label"] == "Teams" and fake.renamed == []


@pytest.mark.parametrize("label, renamed", [("Company", True), ("My own name for it", False)])
def test_an_older_chat_gets_the_title_once_unless_a_person_named_it(layer, label, renamed):
    turns._TITLED.clear()
    chats = turns.Chats()
    chats.set(("7", "Company"), 41)
    fake = layer(polls=[end(), end()])
    fake.listed, fake.rename = [{"id": 40, "label": "Company"}, {"id": 41, "label": label}], (502, {"error": "not now"})
    for _ in range(2):
        assert turn(fake, chats=chats, label="Company", title="Teams")["ok"], "a title that cannot be changed stops nothing"
    assert [(body["session"], body["label"]) for body in fake.renamed] == ([(41, "Teams")] if renamed else []) and fake.chats == 0
