"""Organization layer, the record: private files, migrations, refusals, crash safety, one writer, two companies."""

import io
import os
import random
import signal
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from test_org_core_lib import APP_ROOT, Company, CompanyCase, OrgError, Roster, model, together
from office_org import CTX, Context, PracticeCompany, store

TESTS = Path(__file__).resolve().parent


class StoreCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="mvo-org-core-")
        self.addCleanup(temp.cleanup)
        self.data = temp.name

    def open(self, space="real"):
        made = store.Store(self.data, space)
        self.addCleanup(made.close)
        return made

    def raw(self, sql, name="org.db"):
        conn = sqlite3.connect(os.path.join(self.data, "organization", name))
        conn.execute(sql)
        conn.commit()
        conn.close()


class FileTest(StoreCase):
    def test_everything_is_private(self):
        old = os.umask(0)
        self.addCleanup(os.umask, old)
        db = self.open()
        self.assertTrue(db.open(), db.problem)
        with db.write() as tx:
            tx.event("org.settings", model.OFFICE)
        self.assertEqual(stat.S_IMODE(os.stat(db.folder).st_mode), 0o700)
        names = os.listdir(db.folder)
        self.assertIn("org.db-wal", names)
        for name in names:
            self.assertEqual(stat.S_IMODE(os.stat(os.path.join(db.folder, name)).st_mode), 0o600, name)

    def test_an_opened_up_file_becomes_private_again(self):
        db = self.open()
        db.open()
        db.close()
        os.chmod(db.path, 0o666)
        os.chmod(db.folder, 0o777)
        self.assertTrue(db.open())
        self.assertEqual([stat.S_IMODE(os.stat(p).st_mode) for p in (db.path, db.folder)], [0o600, 0o700])

    def test_the_data_folders_owner_gets_what_root_makes(self):
        with mock.patch("data_owner.adopt_fd") as adopted, mock.patch("private_files.private_dir",
                                                                      side_effect=lambda p: os.makedirs(p, 0o700)) as folder:
            db = self.open()
            db.open()
        self.assertEqual(folder.call_args.args[0], db.folder)
        self.assertEqual(adopted.call_args.args[1], db.folder)

    def test_settings_of_the_connection(self):
        db = self.open()
        db.open()
        with db.read() as tx:
            self.assertEqual(tx.value("PRAGMA journal_mode"), "wal")
            self.assertEqual(tx.value("PRAGMA foreign_keys"), 1)
            self.assertEqual(tx.value("PRAGMA user_version"), store.SCHEMA_VERSION)
            with self.assertRaises(sqlite3.OperationalError):
                tx.conn.execute("DELETE FROM job")                 # a reader cannot write


class RefusalTest(StoreCase):
    def refuse(self, words, space="real"):
        """The database is refused with these words and stays byte for byte as it was."""
        db = self.open(space)
        before = Path(db.path).read_bytes()
        with mock.patch("builtins.print"):
            self.assertFalse(db.open())
        self.assertIn(words, db.problem)
        self.assertEqual(Path(db.path).read_bytes(), before)
        for use in (db.read, db.write):
            with self.assertRaises(OrgError) as caught, use():
                self.fail("it was opened")
            self.assertEqual((caught.exception.status, caught.exception.code), (503, "unavailable"))
        return db

    def make(self, space="real"):
        db = self.open(space)
        db.open()
        db.close()
        return db

    def test_a_newer_schema(self):
        self.make()
        self.raw(f"PRAGMA user_version = {store.SCHEMA_VERSION + 1}")
        self.refuse("newer version")

    def test_a_file_that_is_no_database(self):
        db = self.make()
        Path(db.path).write_bytes(b"this is not a database, but it is somebody's file" * 100)
        self.refuse("cannot be opened")

    def test_a_damaged_database(self):
        db = self.make()
        data = bytearray(Path(db.path).read_bytes())
        for at in range(4096, len(data) - 4096, 4096):
            data[at:at + 200] = os.urandom(200)
        Path(db.path).write_bytes(data)
        with mock.patch("builtins.print"):
            self.assertFalse(db.open())
        with self.assertRaises(OrgError), db.read():
            self.fail("it was opened")

    def test_somebody_elses_database(self):
        os.makedirs(os.path.join(self.data, "organization"))
        self.raw("CREATE TABLE theirs(a)")
        self.refuse("not the real company's record")

    def test_practice_and_real_are_never_taken_for_each_other(self):
        """Even a file renamed by hand is refused, in both directions."""
        real, practice = self.make(), self.make("practice")
        os.replace(practice.path, real.path)
        self.refuse("belongs to the practice company")
        os.replace(real.path, practice.path)
        self.make()
        os.replace(real.path, practice.path)
        self.refuse("belongs to the real company", "practice")

    @unittest.skipIf(os.geteuid() == 0, "root reads every file")
    def test_a_file_it_may_not_read(self):
        db = self.make()
        os.chmod(db.path, 0)
        os.chown(db.path, -1, -1)
        with mock.patch("builtins.print"), mock.patch("os.chmod", side_effect=PermissionError("not yours")):
            self.assertFalse(db.open())
        self.assertIn("cannot be opened", db.problem)

    def test_a_link_in_its_place(self):
        db = self.make()
        elsewhere = os.path.join(self.data, "elsewhere.db")
        os.replace(db.path, elsewhere)
        os.symlink(elsewhere, db.path)
        with mock.patch("builtins.print"):
            self.assertFalse(db.open())
        self.assertIn("not a regular file", db.problem)

    def test_a_failed_migration_leaves_nothing_half_done(self):
        broken = store.MIGRATIONS + (("CREATE TABLE extra(a)", "CREATE TABLE extra(a)"),)
        db = self.make()
        with mock.patch.object(store, "MIGRATIONS", broken), mock.patch.object(store, "SCHEMA_VERSION", len(broken)), \
                mock.patch("builtins.print"):
            self.assertFalse(db.open())
        self.assertTrue(db.open(), db.problem)
        with db.read() as tx:
            self.assertEqual(tx.value("SELECT COUNT(*) FROM sqlite_master WHERE name = 'extra'"), 0)
            self.assertEqual(tx.value("PRAGMA user_version"), store.SCHEMA_VERSION)

    def test_a_later_version_migrates_what_is_there(self):
        db = self.make()
        db.open()
        with db.write() as tx:
            tx.event("org.settings", model.OFFICE, data={"kept": True})
        later = store.MIGRATIONS + (("CREATE TABLE extra(a)",),)
        with mock.patch.object(store, "MIGRATIONS", later), mock.patch.object(store, "SCHEMA_VERSION", len(later)):
            self.assertTrue(db.open(), db.problem)
            with db.read() as tx:
                self.assertEqual(tx.rows("event")[0]["data"], {"kept": True})
                self.assertEqual(tx.value("SELECT COUNT(*) FROM extra"), 0)


class ChangeTest(StoreCase):
    def setUp(self):
        super().setUp()
        self.db = self.open()
        self.assertTrue(self.db.open(), self.db.problem)

    def test_events_can_only_be_added(self):
        with self.db.write() as tx:
            first = tx.event("org.settings", model.OFFICE)
        for sql in ("DELETE FROM event", "UPDATE event SET at = 1", "UPDATE OR REPLACE event SET type = 'x'",
                    f"INSERT OR REPLACE INTO event(seq, at, type, actor_kind, actor, data) VALUES({first['seq']}, 1, 'x', 'a', 'b', '{{}}')",
                    f"REPLACE INTO event(seq, at, type, actor_kind, actor, data) VALUES({first['seq']}, 1, 'x', 'a', 'b', '{{}}')"):
            with self.subTest(sql=sql), self.assertRaises(sqlite3.IntegrityError), self.db.write() as tx:
                tx.run(sql)
        with self.db.read() as tx:
            self.assertEqual([row["type"] for row in tx.rows("event")], ["org.settings"])

    def test_a_failed_change_leaves_nothing_and_tells_nobody(self):
        told = []
        with self.assertRaises(ZeroDivisionError), self.db.write() as tx:
            tx.event("org.settings", model.OFFICE)
            tx.after.append(lambda: told.append(1))
            raise ZeroDivisionError
        with self.db.read() as tx:
            self.assertEqual(tx.last_seq(), 0)
        self.assertEqual(told, [])
        with self.db.write() as tx:                                  # and the next one works
            tx.event("org.settings", model.OFFICE)

    def test_a_change_inside_a_change_is_a_mistake(self):
        with self.assertRaises(RuntimeError), self.db.write(), self.db.write():
            self.fail("nested")

    def test_what_is_told_follows_the_record(self):
        """Under many writers every listener hears the events in the order of the record, after they are saved."""
        told = []

        def tell(seq):
            with self.db.read() as tx:                              # (already visible to everybody)
                self.assertIsNotNone(tx.row("event", seq, "seq"))
            told.append(seq)

        def write(_n):
            for _ in range(20):
                with self.db.write() as tx:
                    seq = tx.event("org.settings", model.OFFICE)["seq"]
                    tx.after.append(lambda seq=seq: tell(seq))
        self.assertEqual(together(8, write), [None] * 8)
        self.assertEqual(told, list(range(1, 161)))

    def test_a_listener_that_fails_or_writes_does_not_stop_the_office(self):
        def write_again():
            with self.db.write() as tx:
                tx.event("org.branch", model.OFFICE)
        with mock.patch("builtins.print") as printed, self.db.write() as tx:
            tx.event("org.settings", model.OFFICE)
            tx.after.append(lambda: 1 / 0)
            tx.after.append(write_again)
        self.assertIn("ZeroDivisionError", printed.call_args.args[0])
        with self.db.read() as tx:
            self.assertEqual([row["type"] for row in tx.rows("event", "ORDER BY seq")], ["org.settings", "org.branch"])

    def test_a_reader_sees_one_moment(self):
        with self.db.read() as tx:
            before = tx.last_seq()
            with self.db.write() as other:
                other.event("org.settings", model.OFFICE)
            self.assertEqual(tx.last_seq(), before)

    def test_a_full_disk_is_an_answer_and_saves_nothing(self):
        # (a page limit makes SQLite itself report a full disk)
        self.db._writer.execute(f"PRAGMA max_page_count = {self.db._writer.execute('PRAGMA page_count').fetchone()[0]}")
        with self.assertRaises(OrgError) as caught, self.db.write() as tx:
            for _ in range(200):
                tx.event("org.settings", model.OFFICE, data={"x": "y" * 4000})
        self.assertEqual((caught.exception.status, caught.exception.code), (503, "not_saved"))
        self.db._writer.execute("PRAGMA max_page_count = 1000000")
        with self.db.write() as tx:
            self.assertEqual(tx.event("org.settings", model.OFFICE)["seq"], 1)

    def test_damage_found_while_running_closes_the_feature(self):
        with mock.patch("builtins.print"), self.assertRaises(OrgError) as caught, self.db.read():
            raise sqlite3.DatabaseError("database disk image is malformed")
        self.assertEqual(caught.exception.code, "unavailable")
        self.assertFalse(self.db.available)

    def test_two_processes_share_the_file_without_losing_a_write(self):
        code = ("import sys; sys.path.insert(0, sys.argv[1])\nfrom office_org import store, model\n"
                "db = store.Store(sys.argv[2]); assert db.open(), db.problem\n"
                "for n in range(60):\n    with db.write() as tx: tx.event('org.settings', model.OFFICE, data={'who': sys.argv[3], 'n': n})\n"
                "db.close()\n")
        running = [subprocess.Popen([sys.executable, "-c", code, str(APP_ROOT), self.data, str(n)]) for n in range(2)]
        self.assertEqual([child.wait(60) for child in running], [0, 0])
        with self.db.read() as tx:
            rows = [row["data"] for row in tx.rows("event", "ORDER BY seq")]
        for who in "01":
            self.assertEqual([row["n"] for row in rows if row["who"] == who], list(range(60)))


_WRITER = """
import random, sys
sys.path[:0] = [sys.argv[1], sys.argv[2]]
from test_org_core_lib import Company, OrgError
company = Company(sys.argv[3])
rng = random.Random(int(sys.argv[4]))
print("ready", flush=True)
while True:
    company.clock.now += 120
    try:
        job = company.job("ada", to_agent="dee")
        company.move("dee", job, "accepted")
        company.move("dee", job, "working")
        company.service.claim(3)
        question = company.service.ask_human(company.agent("dee"), job["id"], "May I?")
        company.move("dee", job, "waiting", waiting={"kind": "approval", "on": question["id"]})
        company.service.answer_approval(company.me, question["id"], rng.random() < .5)
        company.service.takeover(company.me, job["id"], "eve")
        company.move("eve", job, "done", result="ok")
    except OrgError as exc:
        if exc.code != "limit_reached":
            raise
        for row in company.service.jobs(company.me, state="open")["jobs"]:
            company.move("person", row, "cancelled")
"""


class CrashTest(StoreCase):
    def test_killed_in_the_middle_of_writing(self):
        """SIGKILL at random moments, again and again on the same record: it always opens, nothing is half done."""
        rng = random.Random(4)
        kills = int(os.environ.get("ORG_TEST_KILLS", "12"))
        for round_ in range(kills):
            child = subprocess.Popen([sys.executable, "-c", _WRITER, str(TESTS), str(APP_ROOT), self.data, str(round_)],
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                self.assertEqual(child.stdout.readline(), b"ready\n")
                time.sleep(rng.uniform(0.01, 0.35))
                self.assertIsNone(child.poll(), "the writer stopped by itself: " + (child.stderr.read().decode()[-500:] if child.poll() else ""))
                child.send_signal(signal.SIGKILL)
            finally:
                child.kill()
                child.communicate(timeout=30)
            company = Company(self.data)
            check_record(self, company)
            company.close()
        self.assertGreater(len(company.store.path), 0)


def check_record(test, company):
    """What must hold for any record, whatever happened to it: each job is exactly what its events say."""
    with company.store.read() as tx:
        test.assertEqual(tx.value("PRAGMA integrity_check"), "ok")
        test.assertEqual(tx.query("PRAGMA foreign_key_check"), [])
        jobs = {job["id"]: job for job in tx.rows("job")}
        events = {}
        for row in tx.rows("event", "WHERE type = 'org.job' ORDER BY seq"):
            events.setdefault(row["job"], []).append(row)
        test.assertEqual(set(events), set(jobs))
        for ident, job in jobs.items():
            history = [row["data"] for row in events[ident]]
            test.assertEqual([row["version"] for row in history], list(range(1, job["version"] + 1)))
            test.assertEqual((history[-1]["to"], history[-1]["owner_kind"], history[-1]["owner"]),
                             (job["state"], job["owner_kind"], job["owner"]))
            for before, after in zip(history, history[1:]):
                test.assertEqual(after["from"], before["to"])
        # (a delivery that was sent back after its job ended is dropped by the next claim)
        for table, where in (("approval", "state = 'open'"), ("delivery", "state = 'queued' AND reason <> 'answer' AND message IS NULL "
                                                                          "AND attempts = 0")):
            for row in tx.rows(table, f"WHERE {where} AND job IS NOT NULL"):
                test.assertNotIn(jobs[row["job"]]["state"], model.FINAL_STATES, row)
        numbers = [job["number"] for job in jobs.values()]
        test.assertEqual(sorted(numbers), list(range(1, len(numbers) + 1)))


class PracticeTest(CompanyCase):
    def play(self, practice):
        while True:
            now = practice.play()
            if now["waiting_for"]:
                self.assertEqual(practice.play(), now)               # it waits for the person
                practice.service.answer_approval(self.me, now["waiting_for"], False)
            elif now["finished"]:
                return now

    def test_the_recording_plays_to_its_end_and_never_touches_the_real_company(self):
        before = self.dump()
        practice = PracticeCompany(self.folder)
        self.addCleanup(practice.store.close)
        self.assertTrue(practice.open(), practice.store.problem)
        self.assertEqual(self.play(practice)["ended"], "")
        self.assertEqual({job["state"] for job in practice.service.jobs(self.me)["jobs"]}, {"done"})
        self.assertEqual(self.dump(), before)
        with practice.store.read() as tx:
            self.assertEqual(tx.value("SELECT COUNT(*) FROM delivery"), 0)
        self.assertEqual(practice.service.claim(10), [])
        self.refused("practice", practice.service.enqueue, "practice-sage", "nudge")
        self.refused("unavailable", practice.service.issue_key, self.me, "practice-sage")
        self.refused("unknown_agent", practice.service.request_job, self.me, {"title": "Real work", "to_agent": "ada"})
        self.assertEqual(self.co.life[-1]["type"], "branch.health")   # (from setting up the real one; practice added nothing)
        self.assertFalse([event for event in self.co.life if str(event.get("agent")).startswith("practice")])

    def dump(self):
        with self.co.store.read() as tx:
            return {table: tx.query(f"SELECT * FROM {table}") for table in ("event", "job", "message", "member", "delivery")}

    def test_it_goes_on_after_a_restart_and_a_step_happens_once(self):
        practice = PracticeCompany(self.folder)
        practice.open()
        practice.play()
        kept = practice._keep
        practice._keep = mock.Mock(side_effect=KeyboardInterrupt)     # cut off after the step, before it was noted
        with self.assertRaises(KeyboardInterrupt):
            practice.play()
        practice._keep = kept
        practice.store.close()
        practice = PracticeCompany(self.folder)
        self.addCleanup(practice.store.close)
        practice.open()
        self.play(practice)
        self.assertEqual(len(practice.service.jobs(self.me)["jobs"]), 2)

    def test_a_question_and_the_wait_for_its_answer_are_one_step(self):
        """In between, the person could answer a question the recording is not waiting for yet, which would end it."""
        practice = PracticeCompany(self.folder)
        self.addCleanup(practice.store.close)
        practice.open()
        while not practice.service.approvals(self.me)["approvals"]:
            now = practice.play()
        self.assertTrue(now["waiting_for"])
        job = practice.service.jobs(self.me)["jobs"][0]
        self.assertEqual((job["state"], job["waiting_kind"], job["waiting_on"]), ("waiting", "approval", now["waiting_for"]))

    def test_a_changed_story_ends_the_recording(self):
        practice = PracticeCompany(self.folder)
        self.addCleanup(practice.store.close)
        practice.open()
        practice.play()
        practice.play()
        job = practice.service.jobs(self.me)["jobs"][0]
        practice.service.move_job(self.me, job["id"], "cancelled")
        now = practice.play()
        self.assertTrue(now["finished"])
        self.assertIn("changed the story", now["ended"])

    def test_context_never_answers_with_the_other_company(self):
        context = Context()
        context.fns.update(data_dir=lambda: self.folder + "/office", roster_rows=lambda: [], branches=lambda: [])
        self.refused("unavailable", context.space)
        self.refused("invalid", context.space, "Practice")
        context.started = True
        context.open_spaces()
        self.addCleanup(context.close)
        self.refused("no_practice", context.space, "practice")
        practice = context.start_practice()
        self.assertIs(context.start_practice(), practice)
        self.assertNotEqual(context.space().store.path, practice.store.path)
        self.assertNotEqual(context.space().files.folder, practice.files.folder)
        practice.service.share_file(self.me, self.first_job(practice), "a.txt", "text/plain", io.BytesIO(b"data"))
        real = Path(context.space().store.path).stat().st_ino
        context.remove_practice()
        self.assertFalse(os.path.exists(practice.store.path) or os.path.exists(practice.files.folder))
        self.assertEqual(Path(context.space().store.path).stat().st_ino, real)
        self.refused("no_practice", context.space, "practice")
        with self.assertRaises(ValueError):
            context.space().store.remove()

    def first_job(self, practice):
        practice.play()
        practice.play()
        return practice.service.jobs(self.me)["jobs"][0]["id"]

    def test_missing_callables_are_a_quiet_office_not_an_error(self):
        context = Context()
        with mock.patch("builtins.print"):
            context.open_spaces()
        self.refused("unavailable", context.space)
        context.fns["data_dir"] = self.folder + "/bare"
        context.started = True
        context.open_spaces()
        self.addCleanup(context.close)
        state = context.service.state(self.me)
        self.assertEqual((state["members"], state["branches"], state["jobs"], state["roster_known"]), ([], [], [], False))
        self.assertEqual(context.service.claim(4), [])
        context.fns["presence"] = lambda: 1 / 0
        with mock.patch("builtins.print") as printed:
            context.service.directory(self.me)
            context.service.directory(self.me)
        self.assertEqual(printed.call_count, 1)                        # said once, not on every call


class InstallTest(StoreCase):
    def test_a_fresh_install_contacts_nobody(self):
        """Contract rule 2: starting the layer alone queues nothing, invites nobody, writes no agent row."""
        context = Context()
        turns = []
        roster = Roster()
        context.fns.update(data_dir=self.data, agent_turn=lambda *a, **k: turns.append(a), **{
            name: (lambda *args, name=name: roster.call(name, *args)) for name in ("roster_rows", "branches", "branch_of")})
        context.started = True
        context.open_spaces()
        self.addCleanup(context.close)
        self.assertEqual(context.service.claim(10), [])
        state = context.service.state(model.person("test"))
        self.assertEqual({member["state"] for member in state["members"]}, {"not_invited"})
        with context.store.read() as tx:
            self.assertEqual((tx.last_seq(), tx.value("SELECT COUNT(*) FROM delivery"), tx.value("SELECT COUNT(*) FROM member")), (0, 0, 0))
        self.assertEqual(turns, [])
        self.assertFalse(CTX.started)


if __name__ == "__main__":
    unittest.main()
