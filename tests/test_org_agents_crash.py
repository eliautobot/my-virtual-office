"""The office is killed (SIGKILL) at every step of a delivery and started again: the agent never gets the same note twice,
nothing is claimed that nobody saw, and what was already carried out is not carried out again.

Each case runs a real second process on the same record. ``python3 test_org_agents_crash.py child <folder> <step>`` is that
process."""

import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from test_org_agents_lib import block, finish, is_question
from test_org_core_lib import Company

from office_org import actions, delivery, service, store

AGENT = "dee"
# step -> (what became of the delivery after the restart, whether the agent had been given the note)
STEPS = {
    "in the claim": ("queued", False),
    "after the claim": ("uncertain", False),
    "before the provider took it": ("uncertain", False),
    "after the provider took it": ("uncertain", True),
    "after the run was noted": ("uncertain", True),
    "after the message was posted": ("uncertain", True),
    "between two actions": ("uncertain", True),
    "after all actions": ("uncertain", True),
    "in the last mark": ("uncertain", True),
    "after the last mark": ("delivered", True),
}

# The same for the question where a silent job stands. Its note was answered, so the delivery is delivered in every case.
# step -> (whether the agent had the question, what became of the job)
QUESTION_STEPS = {
    "between note and question": (False, "requested"),
    "after the agent took the question": (True, "requested"),
    "after the question was carried out": (True, "accepted"),
}


def die(*_args, **_kwargs):
    os.kill(os.getpid(), signal.SIGKILL)


def after(owner, name, when=lambda count: True):
    """Let a method do its work, then die."""
    real, count = getattr(owner, name), [0]

    def wrapper(*args, **kwargs):
        out = real(*args, **kwargs)
        count[0] += 1
        if when(count[0]):
            die()
        return out
    setattr(owner, name, staticmethod(wrapper) if isinstance(owner.__dict__.get(name), staticmethod) else wrapper)


def child(folder, step):
    company = Company(folder, clock=time.time)
    job = company.service.jobs(company.me)["jobs"][0]["id"]

    def turn(agent, text, timeout, label, on_event):
        if step == "before the provider took it":
            die()
        with open(os.path.join(folder, "taken"), "a", encoding="utf-8") as log:
            log.write(("question" if is_question(text) else agent) + "\n")
        if step in QUESTION_STEPS:
            if not is_question(text):
                return {"ok": True, "reply": "Sure!", "runId": "run-1", "sent": True, "uncertain": False}
            if step == "after the agent took the question":
                die()
            return {"ok": True, "reply": block({"do": "answer_work", "job": job, "answer": "accept"}), "runId": "run-2", "sent": True, "uncertain": False}
        if step == "after the provider took it":
            die()
        on_event({"type": "run.accepted", "runId": "run-1"})
        if step == "after the run was noted":
            die()
        return {"ok": True, "reply": finish(job, "Green."), "runId": "run-1", "sent": True, "uncertain": False}
    if step == "in the claim":
        after(store.Outbox, "start")
    elif step == "after the claim":
        delivery.Briefing.write = die
    elif step == "after the message was posted":
        after(service.Service, "post")
    elif step == "between two actions":
        after(service.Service, "move_job")
    elif step == "after all actions":
        after(actions.Toolbox, "apply")
    elif step == "in the last mark":
        move = store.Outbox.move

        def broken(tx, ident, to, *args, **kwargs):
            out = move(tx, ident, to, *args, **kwargs)
            if to == "delivered":
                die()
            return out
        store.Outbox.move = staticmethod(broken)
    elif step == "after the last mark":
        service.Service.mark_seen = die
    elif step == "between note and question":
        mark = service.Service.mark

        def noted(self, ids, state, run_id=None, error=None, not_before=None):
            out = mark(self, ids, state, run_id, error, not_before)
            if error == delivery.ASKING:
                die()
            return out
        service.Service.mark = noted
    elif step == "after the question was carried out":
        after(service.Service, "move_job")
    delivery.Worker(company.service, turn).start()
    time.sleep(20)


class KillTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="mvo-org-agents-", dir=os.environ.get("ORG_TEST_DIR"))
        self.addCleanup(temp.cleanup)
        self.folder = temp.name
        company = Company(self.folder, clock=time.time)
        self.job = company.job("person", to_agent=AGENT, title="Paint the door")
        company.close()

    def kill_at(self, step):
        done = subprocess.run([sys.executable, str(Path(__file__).resolve()), "child", self.folder, step], cwd=Path(__file__).parent,
                              capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, -signal.SIGKILL, done.stdout + done.stderr)

    def start_again(self, **more):
        """The office after the crash. Anything it sends to the agent is counted in ``sent``."""
        self.sent = []

        def turn(agent, text, timeout, label, on_event):
            self.sent.append(agent)
            on_event({"type": "run.accepted", "runId": "run-2"})
            return {"ok": True, "reply": finish(self.job["id"], "Green."), "runId": "run-2", "sent": True, "uncertain": False}
        self.company = Company(self.folder, clock=time.time)
        self.addCleanup(self.company.close)
        worker = delivery.Worker(self.company.service, turn, **more)
        self.addCleanup(worker.stop)
        worker.start()
        end = time.monotonic() + 15
        while (self.row()["state"] in ("queued", "sending") or worker.turns()) and time.monotonic() < end:
            time.sleep(0.01)
        time.sleep(0.05)
        self.assertEqual(self.company.store._writer.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        return worker

    def row(self):
        with self.company.store.read() as tx:
            return tx.rows("delivery", "WHERE agent = ? AND reason = 'job_requested'", (AGENT,))[0]

    def taken(self):
        """How often the agent was given the note before the crash."""
        path = Path(self.folder, "taken")
        return len(path.read_text(encoding="utf-8").split()) if path.exists() else 0

    def said(self):
        thread = self.company.service.job(self.company.me, self.job["id"])["thread"]
        return [row["text"] for row in self.company.service.thread(self.company.me, thread)["messages"] if row["author"] == AGENT]

    def state(self):
        return self.company.service.job(self.company.me, self.job["id"])["state"]

    def test_the_agent_never_gets_it_twice(self):
        for step, (state, had_it) in STEPS.items():
            with self.subTest(step=step):
                self.setUp()
                self.kill_at(step)
                self.assertEqual(self.taken(), int(had_it))
                self.start_again()
                if state == "queued":           # (nothing had been saved: this is its first delivery)
                    self.assertEqual((self.sent, self.row()["state"], self.state()), ([AGENT], "delivered", "done"))
                else:
                    self.assertEqual((self.sent, self.row()["state"]), ([], state))
                self.assertLessEqual(self.taken() + len(self.sent), 1)
                self.assertLessEqual(len(self.said()), 1)

    def test_a_question_that_was_cut_off(self):
        for step, (had_it, state) in QUESTION_STEPS.items():
            with self.subTest(step=step):
                self.setUp()
                self.kill_at(step)
                taken = Path(self.folder, "taken").read_text(encoding="utf-8").split()
                self.assertEqual(taken, [AGENT] + ["question"] * had_it)
                self.start_again()
                self.assertEqual((self.sent, self.row()["state"], self.row()["error"]), ([], "delivered", delivery.ASKED_AND_CLOSED))
                self.assertEqual((self.state(), self.said()), (state, ["Sure!"]))

    def test_an_answer_the_provider_kept_is_carried_out_once(self):
        answer = {"ok": True, "reply": finish(self.job["id"], "Green."), "runId": "run-1", "uncertain": False}
        for step in ("after the run was noted", "after the message was posted", "between two actions", "after all actions", "in the last mark"):
            with self.subTest(step=step):
                self.setUp()
                answer["reply"] = finish(self.job["id"], "Green.")
                self.kill_at(step)
                self.start_again(find_run=lambda run: answer)
                self.assertEqual((self.sent, self.row()["state"], self.state(), self.said()), ([], "delivered", "done", ["On it."]))
                changes = [row["data"]["to"] for row in self.company.service.job_events(self.company.me, self.job["id"])["events"]
                           if row["type"] == "org.job"]
                self.assertEqual(changes, ["requested", "accepted", "working", "done"])

    def test_a_person_can_send_it_after_all(self):
        self.kill_at("before the provider took it")
        worker = self.start_again()
        self.assertEqual((self.sent, self.state()), ([], "requested"))
        self.company.service.resolve_delivery(self.company.me, self.row()["id"], "resend")
        end = time.monotonic() + 15
        while self.state() != "done" and time.monotonic() < end:
            time.sleep(0.01)
        worker.stop()
        self.assertEqual((self.sent, self.state(), self.row()["state"]), ([AGENT], "done", "delivered"))


if __name__ == "__main__":
    if sys.argv[1:2] == ["child"]:
        child(*sys.argv[2:4])
    else:
        unittest.main()
