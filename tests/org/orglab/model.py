#!/usr/bin/env python3
"""The scripted model behind the lab agents of tests/tools/org-lab.sh.

An OpenAI-style Chat Completions server (GET /v1/models, POST /v1/chat/completions, streamed or not) that lets a real
OpenClaw or Hermes agent behave like a coworker a test wrote down: it reads the office's note, takes the next step of
its script and answers with words and one `mvo-actions` block (contract section 8, reply actions).

Who is asking: a provider says so with the model name `worker-<name>`, or a relay adds the header X-Lab-Worker.
What is a note: the last user message of a call that offers tools, as every turn of a real agent does (in the lab only the
office gives them turns). A provider's own housekeeping (Hermes and OpenClaw have the model name the chat, with the same
words and no tools) gets a plain short answer and never uses up a step.
One note, one step: a provider that asks again about the same note gets the same answer, as a real retry would.

Control (same port, the sandbox is the only place that can reach it):
  GET  /lab/health
  POST /lab/script   {"worker", "steps": [step...], "replace": bool}
  POST /lab/fallback {"worker", "step": step|null}      what the worker does once its script is empty
  GET  /lab/log?worker=&after=&notes=1                   what each worker was asked and what it answered
  GET  /lab/state                                        steps left per worker
  POST /lab/reset
  POST /lab/hear     {"texts": [...]}                    what the voice service below hears next, one text per recording
  GET  /lab/spoken                                       [{voice, input}]: what it was asked to say

  POST /lab/watch    {"words": [...]}                    from now on every logged call says in "saw" which of these words the agent
                                                         had before it anywhere: in the note, or in the conversation so far.
                                                         Not counted: what MausBot itself recalls from its own earlier chats
It speaks the Responses API as well (/v1/responses, streamed): Codex asks its model that way. And Google's, for Antigravity:
/gemini/<name>/v1beta/models/<model>:streamGenerateContent (its models have fixed names, so its address says who is asking).

It is a voice service too (OpenAI-style, under /voice/v1): speech is a tone as long as the text takes, a recording is heard as
the next text of /lab/hear.

A step (every field optional):
  say        words outside the block
  actions    list for the block; the texts $JOB $CODE $VERSION $THREAD $MSG $FILE $APPROVAL $KEY are read from the note
  raw        the whole answer as is (a broken block, a forged one ...); actions and say are ignored
  when       a regular expression the note must match, else the step waits and the fallback answers
  delay_ms   think first (streamed as slow words, so the turn is visibly running)
  status     answer with that HTTP error instead (a provider whose model fails); error: its type ("server_error": worth another try)
  hang       never answer until the caller goes away
  think      its thoughts before the answer (a model that reasons)
  call       {"name", "arguments"}: a call of one of the provider's own tools first; the answer follows its result
  calls      several of them, one after the other (Google's format only)

Usage: python3 model.py --port <port> [--log <file>]
"""

import argparse
import array
import hashlib
import json
import math
import os
import re
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "tools"))
from oc_stub_model import _last_user_text, _text, _tool_result  # noqa: E402  (how each provider wraps the person's words)

FENCE = "mvo-actions"
QUIET = "Nothing to add."          # a coworker without a step left says nothing that would wake anybody
LOG_MAX = 20000
_STAMP = re.compile(r"^\s*\[[A-Z][a-z]{2} \d{4}-\d\d-\d\d[^\]]*\]\s*")   # OpenClaw's own clock before the words: a retry has a new one
_PLACES = {
    "JOB": re.compile(r"\bjob_[A-Za-z0-9_-]+"),
    "THREAD": re.compile(r"\bthr_[A-Za-z0-9_-]+"),
    "MSG": re.compile(r"\bmsg_[A-Za-z0-9_-]+"),
    "FILE": re.compile(r"\bfil_[A-Za-z0-9_-]+"),
    "APPROVAL": re.compile(r"\bapr_[A-Za-z0-9_-]+"),
    "KEY": re.compile(r"\bmvo_agent_[A-Za-z0-9_-]+"),
    "VERSION": re.compile(r"\bversion\b[\"'`]?\s*(?:is|=|:)?\s*[\"'`]?(\d+)", re.I),
    "CODE": re.compile(r"\bcode\b[\"'`]?\s*(?:is|=|:)?\s*[\"'`]?([A-Za-z0-9][A-Za-z0-9_-]{3,})", re.I),
}


_CODE_FIELD = re.compile(r'"code"\s*:\s*"([A-Za-z0-9][A-Za-z0-9_-]{3,})"')


# (MausBot looks for passages of its own earlier chats that share words with a message and puts them before it, so marked: that is
# its own memory, not something the office sent)
OWN_RECALL = re.compile(r"Recalled for this message — passages from your own memory files and earlier conversations.*?\[end of recalled passages[^\]]*\]", re.S)


def read_note(note):
    """The ids, code and version a note carries. The newest mention wins for ids; the first one for code and version."""
    found = {}
    for name, pattern in _PLACES.items():
        # (a note may speak of other codes, the marks of its quotes for one: the one to give back stands as "code": "...")
        hits = (_CODE_FIELD.findall(note) if name == "CODE" else []) or pattern.findall(note)
        if hits:
            found[name] = hits[0] if name in ("CODE", "VERSION") else hits[-1]
    return found


def fill(value, found):
    """`value` with every $NAME read from the note. A number stays a number; a name the note lacks stays visible."""
    if isinstance(value, dict):
        return {key: fill(item, found) for key, item in value.items()}
    if isinstance(value, list):
        return [fill(item, found) for item in value]
    if not isinstance(value, str) or "$" not in value:
        return value
    if value == "$VERSION" and "VERSION" in found:
        return int(found["VERSION"])
    return re.sub(r"\$([A-Z]+)", lambda m: str(found.get(m.group(1), m.group(0))), value)


def answer_text(step, note):
    if step.get("raw") is not None:
        return str(fill(step["raw"], read_note(note)))
    words = str(fill(step.get("say") or "", read_note(note)))
    if not step.get("actions"):
        return words or QUIET
    block = json.dumps({"actions": fill(step["actions"], read_note(note))}, ensure_ascii=False, indent=1)
    return f"{words}\n\n```{FENCE}\n{block}\n```".strip()


VOICES = ["bella", "adam", "emma", "george", "sky", "michael", "nicole", "lewis"]


def tone(text):
    """A WAV as long as saying the text takes, about."""
    rate, seconds = 16000, min(2.5, 0.4 + len(text) / 45)
    sound = array.array("h", (int(math.sin(2 * math.pi * 440 * i / rate) * 8000) for i in range(int(rate * seconds)))).tobytes()
    word = lambda value, size=4: value.to_bytes(size, "little")  # noqa: E731
    return (b"RIFF" + word(36 + len(sound)) + b"WAVEfmt " + word(16) + word(1, 2) + word(1, 2) + word(rate) + word(rate * 2) + word(2, 2)
            + word(16, 2) + b"data" + word(len(sound)) + sound)


# What OpenClaw asks its agent by itself now and then, with its tools: a look back at a conversation, a scheduled look at its own
# list. Nobody in the office asked anything, so it takes no step of a script and is no note.
OWN_BUSINESS = re.compile(r"Background skill review\.|^\[cron:[^\]]*Proactive check")


class Workers:
    def __init__(self):
        self._lock, self.file = threading.RLock(), None
        self.reset()

    def reset(self):
        with self._lock:
            self.scripts, self.fallbacks, self.answered, self.log, self.seq = {}, {}, {}, [], 0
            self.hears, self.spoken, self.watch = [], [], []

    def script(self, worker, steps, replace=False):
        with self._lock:
            mine = self.scripts.setdefault(worker, [])
            if replace:
                mine.clear()
            mine.extend(steps)

    def fallback(self, worker, step):
        with self._lock:
            if step is None:
                self.fallbacks.pop(worker, None)
            else:
                self.fallbacks[worker] = step

    def step_for(self, worker, note):
        """(step, first time this note is seen). The same note always gets the same step."""
        key = (worker, hashlib.sha256(_STAMP.sub("", note).encode("utf-8", "replace")).hexdigest())
        with self._lock:
            if key in self.answered:
                return self.answered[key], False
            mine = self.scripts.get(worker) or []
            if mine and (not mine[0].get("when") or re.search(mine[0]["when"], note, re.S | re.I)):
                step = mine.pop(0)
            else:
                step = self.fallbacks.get(worker) or {"say": QUIET}
            self.answered[key] = step
            return step, True

    def record(self, **entry):
        with self._lock:
            self.seq += 1
            entry.update(seq=self.seq, at=int(time.time() * 1000))
            self.log.append(entry)
            del self.log[:-LOG_MAX]
            if self.file:    # (kept beside the lab's other logs: what each agent was told and what it answered)
                with open(self.file, "a", encoding="utf-8") as handle:
                    handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
            return entry

    def entries(self, worker, after, notes_only):
        with self._lock:
            return [dict(row) for row in self.log if row["seq"] > after and (not worker or row["worker"] == worker)
                    and (not notes_only or row["note"])]

    def state(self):
        with self._lock:
            return {"left": {name: len(steps) for name, steps in self.scripts.items()}, "seq": self.seq}


WORKERS = Workers()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def _json(self, payload, status=200):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        return json.loads(raw or b"{}")

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        query = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
        if url.path == "/lab/health":
            return self._json({"ok": True})
        if url.path == "/lab/state":
            return self._json(WORKERS.state())
        if url.path == "/lab/log":
            rows = WORKERS.entries(query.get("worker"), int(query.get("after") or 0), query.get("notes") == "1")
            return self._json({"rows": rows})
        if url.path == "/lab/spoken":
            return self._json({"rows": WORKERS.spoken})
        if url.path == "/voice/v1/audio/voices":
            return self._json({"voices": VOICES})
        if url.path == "/voice/v1/models":
            return self._json({"data": [{"id": "tts-1"}, {"id": "whisper-1"}]})
        if url.path.rstrip("/").endswith("/models"):
            return self._json({"object": "list", "data": [{"id": "stub-1", "object": "model", "owned_by": "lab"}]})
        return self._json({"error": {"message": "not found"}}, 404)

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/voice/v1/audio/transcriptions":
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            return self._json({"text": WORKERS.hears.pop(0) if WORKERS.hears else ""})
        try:
            body = self._body()
        except ValueError:
            return self._json({"error": {"message": "bad json"}}, 400)
        if path == "/lab/script":
            WORKERS.script(str(body["worker"]), list(body.get("steps") or []), bool(body.get("replace")))
            return self._json({"ok": True, **WORKERS.state()})
        if path == "/lab/fallback":
            WORKERS.fallback(str(body["worker"]), body.get("step"))
            return self._json({"ok": True})
        if path == "/lab/watch":
            WORKERS.watch = [str(word) for word in body.get("words") or []]
            return self._json({"ok": True})
        if path.rstrip("/").endswith("/responses"):
            return self._responses(body)
        if path == "/lab/hear":
            WORKERS.hears[:] = [str(text) for text in body.get("texts") or []]
            return self._json({"ok": True})
        if path == "/voice/v1/audio/speech":
            WORKERS.spoken.append({"voice": body.get("voice"), "input": body.get("input"), "at": int(time.time() * 1000)})
            data = tone(str(body.get("input") or ""))
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            return self.wfile.write(data)
        if path == "/lab/reset":
            WORKERS.reset()
            return self._json({"ok": True})
        if path.rstrip("/").endswith("/chat/completions"):
            return self._complete(body)
        google = re.fullmatch(r"/gemini/([\w-]+)/v1\w*/models/([\w.-]+):(\w+)", path)
        if google:
            return self._google(google.group(1), google.group(3), body)
        return self._json({"error": {"message": "not found"}}, 404)

    def _complete(self, body):
        model = str(body.get("model") or "")
        worker = self.headers.get("X-Lab-Worker") or (model[len("worker-"):] if model.startswith("worker-") else model)
        text = _last_user_text(body)
        offered = [((tool or {}).get("function") or {}).get("name") for tool in body.get("tools") or []]
        is_note = bool(text and offered) and not OWN_BUSINESS.search(text[:300])
        step, first = WORKERS.step_for(worker, text) if is_note else ({"say": "ok"}, True)
        result = _tool_result(body)
        call = step.get("call") if is_note and result is None else None
        answer = "" if call else answer_text(step, text)
        # (told: how often this conversation holds these same words. 2 = they were sent again; a provider that goes on
        #  with its own interrupted turn asks the model again but was told once)
        bare = _STAMP.sub("", text)
        told = sum(1 for m in body.get("messages") or [] if isinstance(m, dict) and m.get("role") == "user" and bare in _text(m))
        asked = next((m for m in reversed(body.get("messages") or []) if isinstance(m, dict) and m.get("role") == "user"), {})
        images = sum(1 for part in asked.get("content") or [] if isinstance(part, dict) and part.get("type") == "image_url")
        everything = OWN_RECALL.sub("", json.dumps(body.get("messages") or [], ensure_ascii=False))
        WORKERS.record(worker=worker, note=is_note, first=first, text=text, answer=answer, call=call, result=result, images=images,
                       saw=[word for word in WORKERS.watch if word in everything],
                       tools=[name for name in offered if name], stream=bool(body.get("stream")), told=told)
        if step.get("status"):
            return self._json({"error": {"message": "the lab model fails on purpose", "type": str(step.get("error") or "server_error")}}, int(step["status"]))
        if step.get("hang"):
            return self._hang()
        self._answer(model, answer, call, bool(body.get("stream")), int(step.get("delay_ms") or 0), str(step.get("think") or ""))

    def _responses(self, body):
        """One turn as Codex asks for it. It gives its tools with every turn of a person, and none when it names a chat."""
        worker = str(body.get("model") or "").removeprefix("worker-")
        said = [{"role": item["role"], "content": "".join(part.get("text") or "" for part in item.get("content") or [] if isinstance(part, dict))}
                for item in body.get("input") or [] if isinstance(item, dict) and item.get("role") in ("user", "assistant")]
        text = next((m["content"] for m in reversed(said) if m["role"] == "user"), "")
        is_note = bool(text and (body.get("tools") or any(isinstance(item, dict) and item.get("type") == "additional_tools" for item in body.get("input") or [])))
        step, first = WORKERS.step_for(worker, text) if is_note else ({"say": "Lab chat"}, True)
        items = [item for item in body.get("input") or [] if isinstance(item, dict)]
        asked = max((i for i, item in enumerate(items) if item.get("role") == "user"), default=-1)
        results = [item for item in items[asked + 1:] if str(item.get("type") or "").endswith("_call_output")]
        call = step.get("call") if is_note and not results else None
        answer, everything = "" if call else answer_text(step, text), json.dumps(body.get("input") or [], ensure_ascii=False)
        images = everything.count('"input_image"')
        WORKERS.record(worker=worker, note=is_note, first=first, text=text, answer=answer, call=call, result=json.dumps(results[-1])[:4000] if results else None, images=images, tools=["exec"] if is_note else [],
                       saw=[word for word in WORKERS.watch if word in everything], stream=True, told=1)
        self.close_connection = True
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        ident, usage = f"resp_{time.time_ns()}", {"input_tokens": 9, "input_tokens_details": {"cached_tokens": 0}, "output_tokens": 3,
                                                  "output_tokens_details": {"reasoning_tokens": 0}, "total_tokens": 12}

        def event(kind, **data):
            self.wfile.write(f"event: {kind}\ndata: {json.dumps({'type': kind, **data})}\n\n".encode())
            self.wfile.flush()
        item = {"type": "message", "role": "assistant", "id": "msg_" + ident}
        try:
            event("response.created", response={"id": ident})
            if call:
                wanted = {"type": "function_call", "id": "fc_" + ident, "call_id": "call_" + ident, "name": call["name"], "arguments": json.dumps(call.get("arguments") or {}), "status": "completed"}
                event("response.output_item.added", output_index=0, item={**wanted, "arguments": "", "status": "in_progress"})
                event("response.output_item.done", output_index=0, item=wanted)
                event("response.completed", response={"id": ident, "usage": usage})
                return
            event("response.output_item.added", output_index=0, item={**item, "content": []})
            for _ in range(20 if step.get("delay_ms") else 0):
                time.sleep(int(step["delay_ms"]) / 20000.0)
                event("response.output_text.delta", item_id=item["id"], output_index=0, content_index=0, delta="")
            event("response.output_text.delta", item_id=item["id"], output_index=0, content_index=0, delta=answer)
            event("response.output_item.done", output_index=0, item={**item, "content": [{"type": "output_text", "text": answer, "annotations": []}]})
            event("response.completed", response={"id": ident, "usage": usage})
        except OSError:
            return

    def _google(self, worker, method, body):
        """One call as Antigravity makes it. The person's words stand in <USER_REQUEST>; a call without tools is its own business."""
        said = [item for item in body.get("contents") or [] if isinstance(item, dict)]
        parts = lambda item: [part for part in item.get("parts") or [] if isinstance(part, dict)]  # noqa: E731
        asked = next((item for item in reversed(said) if item.get("role") == "user" and any("<USER_REQUEST>" in str(p.get("text")) for p in parts(item))), {})
        # (a helper gets its task without that mark)
        asked = asked or next((item for item in reversed(said) if item.get("role") == "user" and any(p.get("text") for p in parts(item))), {})
        words = "\n".join(str(part.get("text") or "") for part in parts(asked))
        request = re.search(r"<USER_REQUEST>\n?(.*?)\n?</USER_REQUEST>", words, re.S)
        text = request.group(1) if request else words
        offered = [f.get("name") for tool in body.get("tools") or [] for f in tool.get("functionDeclarations") or []]
        after = said[said.index(asked) + 1:] if asked else []
        results = [part["functionResponse"] for item in after for part in parts(item) if part.get("functionResponse")]
        is_note = bool(offered and text)
        step, first = WORKERS.step_for(worker, text) if is_note else ({"say": "Lab chat"}, True)
        calls = step.get("calls") or ([step["call"]] if step.get("call") else [])
        call = calls[len(results)] if is_note and len(results) < len(calls) else None
        answer = "" if call else answer_text(step, text)
        kinds = [part["inlineData"].get("mimeType") for part in parts(asked) if part.get("inlineData")]
        everything = json.dumps(body, ensure_ascii=False)
        WORKERS.record(worker=worker, note=is_note, first=first, text=text, answer=answer, call=call, result=json.dumps(results[-1]) if results else None,
                       images=sum(1 for kind in kinds if str(kind).startswith("image/")), kinds=kinds, tools=offered, stream=True, told=1,
                       saw=[word for word in WORKERS.watch if word in everything], whole=words,
                       near=[everything[max(0, everything.index(word) - 300):everything.index(word) + 80] for word in WORKERS.watch if word in everything])
        if step.get("status"):
            status = int(step["status"])
            return self._json({"error": {"code": status, "message": "the lab model fails on purpose", "status": str(step.get("error") or "INTERNAL")}}, status)
        if step.get("hang"):
            return self._hang()

        def row(part=None, done=False):
            candidate = {"index": 0, "content": {"role": "model", "parts": [part] if part else []}, **({"finishReason": "STOP"} if done else {})}
            return {"candidates": [candidate], "usageMetadata": {"promptTokenCount": 9, "candidatesTokenCount": 3, "totalTokenCount": 12}, "modelVersion": "lab"}
        last = {"functionCall": {"name": call["name"], "args": call.get("arguments") or {}}} if call else {"text": answer}
        if method != "streamGenerateContent":
            return self._json(row(last, True))
        self.close_connection = True
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()

        def chunk(part=None, done=False):
            self.wfile.write(b"data: " + json.dumps(row(part, done)).encode() + b"\r\n\r\n")
            self.wfile.flush()
        try:
            if step.get("think"):
                chunk({"text": str(step["think"]), "thought": True})
            delay_ms = int(step.get("delay_ms") or 0)
            for _ in range(20 if delay_ms else 0):
                chunk({"text": "."})
                time.sleep(delay_ms / 20000.0)
            if delay_ms and not call:
                chunk({"text": "\n\n"})
            chunk(last, True)
        except OSError:  # (the turn was stopped)
            return

    def _hang(self):
        """Hold the call open until the provider hangs up (or dies)."""
        self.close_connection = True
        self.connection.settimeout(600)
        try:
            self.connection.recv(1)
        except OSError:
            return

    def _answer(self, model, text, call, stream, delay_ms, think=""):
        made = int(time.time())
        calls = [{"index": 0, "id": f"call_{made}", "type": "function",
                  "function": {"name": call["name"], "arguments": json.dumps(call.get("arguments") or {})}}] if call else None
        finish = "tool_calls" if calls else "stop"
        usage = {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}
        if not stream:
            time.sleep(delay_ms / 1000.0)
            message = {"role": "assistant", "content": None if calls else text}
            if calls:
                message["tool_calls"] = calls
            return self._json({"id": "chatcmpl-org", "object": "chat.completion", "created": made, "model": model,
                               "choices": [{"index": 0, "message": message, "finish_reason": finish}], "usage": usage})
        self.close_connection = True
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

        def chunk(delta, done=None):
            row = {"id": "chatcmpl-org", "object": "chat.completion.chunk", "created": made, "model": model,
                   "choices": [{"index": 0, "delta": delta, "finish_reason": done}]}
            if done:
                row["usage"] = usage
            self.wfile.write(b"data: " + json.dumps(row).encode() + b"\n\n")
            self.wfile.flush()

        try:
            chunk({"role": "assistant", "content": ""})
            if think:
                chunk({"reasoning_content": think})
            for _ in range(20 if delay_ms else 0):
                chunk({"content": "."})
                time.sleep(delay_ms / 20000.0)
            if delay_ms:
                chunk({"content": "\n\n"})
            if calls:
                chunk({"tool_calls": calls})
            for start in range(0, len(text), 200):
                chunk({"content": text[start:start + 200]})
            chunk({}, finish)
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()
        except OSError:  # (the provider stopped the turn or died: nobody is listening any more)
            return


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--log", help="also write every call to this file, one JSON line each")
    options = parser.parse_args()
    WORKERS.file = options.log
    Server(("127.0.0.1", options.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
