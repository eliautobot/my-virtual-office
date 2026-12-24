"""The organization's record on disk (docs/dev/ORGANIZATION-CONTRACT.md section 3).

One SQLite file per space: "org.db" for the real company, "practice.db" for the practice company. The two never
mix: each file carries its own application id, and a store refuses a file that is not of its kind.

- The folder is private (0700), the database and its WAL files 0600, and what the office makes as root keeps the
  data folder's owner (data_owner).
- One writer at a time: a lock in this process and BEGIN IMMEDIATE for anything else that has the file open.
  Every change is one short transaction (synchronous=FULL: a finished write survives a power cut) and either
  happens whole, with its events and deliveries, or not at all.
- "event" is append only, held by triggers.
- An unreadable, foreign or newer database is left exactly as it is: "problem" says why (to the person in charge and the
  log, it names the file) and every use raises OrgError 503 "unavailable".
- What a change publishes (page stream, office life) goes out after its commit, in commit order.
"""

import collections
import contextlib
import json
import os
import pathlib
import secrets
import sqlite3
import stat
import threading
import time

import data_owner
import private_files

from . import model
from .model import OrgError

ORG_DIR = "organization"
BUSY_MS = 10000
LOCK_WAIT_SEC = 30.0
READERS_KEPT = 6
# What everybody hears when the record cannot be used. Why, with its path, is for the log and the person in charge (problem).
UNUSABLE = "The company's record cannot be used right now. The office owner sees why on the Company page."
REAL, PRACTICE = "real", "practice"
# "MVO" + kind in SQLite's application id: a practice file can never be opened as the real company, or the reverse.
SPACES = {REAL: ("org.db", 0x4D564F01), PRACTICE: ("practice.db", 0x4D564F02)}

_STATES = ", ".join(f"'{name}'" for name in model.JOB_STATES)
_DELIVERY = ", ".join(f"'{name}'" for name in model.DELIVERY_STATES)
_MEMBER = ", ".join(f"'{name}'" for name in model.MEMBER_STATES)
_REVIEW = ", ".join(f"'{name}'" for name in model.REVIEW)

# One tuple of statements per schema version, append only: a released version never changes.
MIGRATIONS = ((
    "CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID",
    """CREATE TABLE branch(id TEXT PRIMARY KEY, purpose TEXT NOT NULL, duties TEXT NOT NULL, lead TEXT,
        accepts TEXT NOT NULL, accepts_list TEXT NOT NULL, autonomy TEXT NOT NULL, review TEXT NOT NULL,
        duty_rule TEXT NOT NULL, limits TEXT NOT NULL, updated INTEGER NOT NULL) WITHOUT ROWID""",
    f"""CREATE TABLE member(agent TEXT PRIMARY KEY, role TEXT NOT NULL, duties TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ({_MEMBER})), invited_at INTEGER, ready_at INTEGER,
        orientation TEXT NOT NULL, last_seen_event INTEGER NOT NULL, paused INTEGER NOT NULL,
        updated INTEGER NOT NULL) WITHOUT ROWID""",
    f"""CREATE TABLE job(id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE, title TEXT NOT NULL, goal TEXT NOT NULL,
        done_when TEXT NOT NULL, from_kind TEXT NOT NULL, from_id TEXT NOT NULL, from_branch TEXT, to_branch TEXT,
        owner_kind TEXT, owner TEXT, reviewer_kind TEXT, reviewer TEXT, state TEXT NOT NULL CHECK(state IN ({_STATES})),
        waiting_kind TEXT, waiting_on TEXT, waiting_note TEXT NOT NULL, reason TEXT NOT NULL, duty TEXT NOT NULL,
        priority TEXT NOT NULL, due INTEGER, parent TEXT REFERENCES job(id), playbook TEXT, run TEXT, step INTEGER,
        result TEXT NOT NULL, offer_to TEXT, offer_by TEXT, offer_note TEXT NOT NULL, offer_at INTEGER,
        version INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, closed INTEGER,
        CHECK((owner IS NULL) = (owner_kind IS NULL)), CHECK((reviewer IS NULL) = (reviewer_kind IS NULL)),
        CHECK(reviewer IS NULL OR owner IS NULL OR reviewer_kind <> owner_kind OR reviewer <> owner),
        CHECK((waiting_kind IS NOT NULL) = (state = 'waiting')))""",
    "CREATE INDEX job_branch ON job(to_branch, state)",
    "CREATE INDEX job_from ON job(from_branch, state)",
    "CREATE INDEX job_owner ON job(owner, state)",
    "CREATE INDEX job_state ON job(state, updated)",
    "CREATE INDEX job_parent ON job(parent)",
    """CREATE TABLE participant(job TEXT NOT NULL REFERENCES job(id), agent TEXT NOT NULL, added INTEGER NOT NULL,
        PRIMARY KEY(job, agent)) WITHOUT ROWID""",
    "CREATE INDEX participant_agent ON participant(agent)",
    """CREATE TABLE thread(id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('branch','job','direct','company')),
        branch TEXT, job TEXT REFERENCES job(id), a TEXT, b TEXT, created INTEGER NOT NULL, last INTEGER NOT NULL,
        paused INTEGER NOT NULL, counted_from INTEGER NOT NULL)""",
    # (one conversation per branch, job, pair and company)
    """CREATE UNIQUE INDEX thread_target ON thread(kind, COALESCE(branch, ''), COALESCE(job, ''), COALESCE(a, ''),
        COALESCE(b, ''))""",
    "CREATE INDEX thread_job ON thread(job)",
    "CREATE INDEX thread_a ON thread(a)",
    "CREATE INDEX thread_b ON thread(b)",
    """CREATE TABLE message(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        thread TEXT NOT NULL REFERENCES thread(id), author_kind TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL,
        mentions TEXT NOT NULL, reply_to TEXT REFERENCES message(id), job TEXT REFERENCES job(id), at INTEGER NOT NULL,
        meta TEXT NOT NULL)""",
    "CREATE INDEX message_thread ON message(thread, seq)",
    "CREATE INDEX message_at ON message(at)",
    """CREATE TABLE event(seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL,
        actor_kind TEXT NOT NULL, actor TEXT NOT NULL, job TEXT, thread TEXT, branch TEXT, agent TEXT,
        data TEXT NOT NULL)""",
    "CREATE INDEX event_job ON event(job, seq)",
    "CREATE INDEX event_at ON event(at)",
    "CREATE TRIGGER event_no_update BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT, 'events are append only'); END",
    "CREATE TRIGGER event_no_delete BEFORE DELETE ON event BEGIN SELECT RAISE(ABORT, 'events are append only'); END",
    # (INSERT OR REPLACE would delete a row without the delete trigger)
    """CREATE TRIGGER event_no_replace BEFORE INSERT ON event WHEN EXISTS(SELECT 1 FROM event WHERE seq = NEW.seq)
        BEGIN SELECT RAISE(ABORT, 'events are append only'); END""",
    """CREATE TABLE approval(id TEXT PRIMARY KEY, kind TEXT NOT NULL, job TEXT REFERENCES job(id), thread TEXT,
        asked_by_kind TEXT NOT NULL, asked_by TEXT NOT NULL, branch TEXT, title TEXT NOT NULL, detail TEXT NOT NULL,
        data TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('open','approved','declined','withdrawn')),
        answer TEXT NOT NULL, answered_by TEXT, created INTEGER NOT NULL, answered INTEGER)""",
    "CREATE INDEX approval_state ON approval(state, created)",
    "CREATE INDEX approval_job ON approval(job)",
    """CREATE TABLE file(id TEXT PRIMARY KEY, job TEXT NOT NULL REFERENCES job(id), name TEXT NOT NULL, mime TEXT NOT NULL,
        size INTEGER NOT NULL, sha256 TEXT NOT NULL, path TEXT NOT NULL UNIQUE, by_kind TEXT NOT NULL, by TEXT NOT NULL,
        created INTEGER NOT NULL)""",
    "CREATE INDEX file_job ON file(job)",
    """CREATE TABLE memory(id TEXT PRIMARY KEY, branch TEXT, kind TEXT NOT NULL CHECK(kind IN ('decision','fact','howto')),
        text TEXT NOT NULL, source_job TEXT REFERENCES job(id), by_kind TEXT NOT NULL, by TEXT NOT NULL,
        created INTEGER NOT NULL, retired INTEGER)""",
    "CREATE INDEX memory_branch ON memory(branch, retired)",
    """CREATE TABLE playbook(id TEXT PRIMARY KEY, branch TEXT, name TEXT NOT NULL, steps TEXT NOT NULL,
        enabled INTEGER NOT NULL, version INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL)""",
    # (the steps as they were when the run began: editing a playbook never changes work under way)
    """CREATE TABLE playbook_run(id TEXT PRIMARY KEY, playbook TEXT NOT NULL, name TEXT NOT NULL, steps TEXT NOT NULL,
        by_kind TEXT NOT NULL, by TEXT NOT NULL, note TEXT NOT NULL, first_job TEXT, state TEXT NOT NULL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL)""",
    f"""CREATE TABLE delivery(id TEXT PRIMARY KEY, agent TEXT NOT NULL, reason TEXT NOT NULL, thread TEXT, job TEXT,
        message TEXT, state TEXT NOT NULL CHECK(state IN ({_DELIVERY})), attempts INTEGER NOT NULL,
        not_before INTEGER NOT NULL, run_id TEXT, error TEXT NOT NULL, created INTEGER NOT NULL,
        updated INTEGER NOT NULL, dedupe TEXT NOT NULL, cause_kind TEXT NOT NULL, cause TEXT NOT NULL,
        batch TEXT, sent INTEGER, held TEXT NOT NULL, UNIQUE(agent, dedupe))""",
    "CREATE INDEX delivery_state ON delivery(state, not_before)",
    "CREATE INDEX delivery_agent ON delivery(agent, state)",
    "CREATE INDEX delivery_sent ON delivery(sent)",
    "CREATE INDEX delivery_thread ON delivery(thread, sent)",
    "CREATE INDEX delivery_job ON delivery(job, state)",
    """CREATE TABLE agent_key(agent TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL,
        created INTEGER NOT NULL, last_used INTEGER) WITHOUT ROWID""",
    """CREATE TABLE request(actor_kind TEXT NOT NULL, actor TEXT NOT NULL, id TEXT NOT NULL, op TEXT NOT NULL,
        result TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(actor_kind, actor, id)) WITHOUT ROWID""",
    "CREATE INDEX request_at ON request(at)",
), (
    # A job keeps the strictest review rule of the branches that had it.
    f"ALTER TABLE job ADD COLUMN review TEXT NOT NULL DEFAULT 'none' CHECK(review IN ({_REVIEW}))",
    "UPDATE job SET review = COALESCE((SELECT branch.review FROM branch WHERE branch.id = job.to_branch), 'none')",
    # What a request asked for, so that its id cannot answer for another one (NULL: from before this was kept).
    "ALTER TABLE request ADD COLUMN digest TEXT",
    # When each agent changed something, for the last hour: its budget of writes.
    "CREATE TABLE written(agent TEXT NOT NULL, at INTEGER NOT NULL)",
    "CREATE INDEX written_agent ON written(agent, at)",
    "CREATE INDEX approval_asker ON approval(asked_by, state)",
), (
    # An agent's turns of the last hour and day, and its last one: asked for every agent that is due.
    "CREATE INDEX delivery_turn ON delivery(agent, sent)",
    # When a person last wrote to an agent: asked before every turn that another agent caused.
    "CREATE INDEX delivery_person ON delivery(agent, created) WHERE cause_kind = 'human'",
), (
    # Group chats (groups.py): a branch has several conversations, and any agents can have some together. The table is made
    # again because its kinds are a rule of its own (_migrate: the foreign keys rest meanwhile and are all checked after).
    """CREATE TABLE thread_new(id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('branch','job','direct','company','group')),
        branch TEXT, job TEXT REFERENCES job(id), a TEXT, b TEXT, created INTEGER NOT NULL, last INTEGER NOT NULL,
        paused INTEGER NOT NULL, counted_from INTEGER NOT NULL, room TEXT, title TEXT NOT NULL DEFAULT '')""",
    """INSERT INTO thread_new(id, kind, branch, job, a, b, created, last, paused, counted_from)
        SELECT id, kind, branch, job, a, b, created, last, paused, counted_from FROM thread ORDER BY rowid""",
    "DROP TABLE thread",
    "ALTER TABLE thread_new RENAME TO thread",
    # (one conversation per job, pair and company; as many as a person likes per group)
    """CREATE UNIQUE INDEX thread_target ON thread(kind, COALESCE(job, ''), COALESCE(a, ''), COALESCE(b, ''))
        WHERE kind IN ('job', 'direct', 'company')""",
    "CREATE INDEX thread_job ON thread(job)",
    "CREATE INDEX thread_a ON thread(a)",
    "CREATE INDEX thread_b ON thread(b)",
    "CREATE INDEX thread_branch ON thread(branch, last)",
    "CREATE INDEX thread_room ON thread(room, last)",
    """CREATE TABLE room(id TEXT PRIMARY KEY, name TEXT NOT NULL, emoji TEXT NOT NULL, color TEXT NOT NULL, members TEXT NOT NULL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL) WITHOUT ROWID""",
    # Up to where an agent has read a group chat.
    """CREATE TABLE heard(thread TEXT NOT NULL REFERENCES thread(id), agent TEXT NOT NULL, seq INTEGER NOT NULL,
        PRIMARY KEY(thread, agent)) WITHOUT ROWID""",
))
SCHEMA_VERSION = len(MIGRATIONS)

# Columns kept as JSON text, and columns that are true/false.
_JSON = {"branch": ("duties", "accepts_list", "limits"), "member": ("duties", "orientation"),
         "message": ("mentions", "meta"), "event": ("data",), "approval": ("data",), "playbook": ("steps",),
         "playbook_run": ("steps",), "room": ("members",)}
_BOOL = {"member": ("paused",), "thread": ("paused",), "playbook": ("enabled",)}


def new_id(prefix):
    return f"{prefix}_{secrets.token_hex(10)}"


def dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _fold(value):
    return value.casefold() if isinstance(value, str) else value


def _decode(table, row):
    out = dict(row)
    for name in _JSON.get(table, ()):
        if isinstance(out.get(name), str):
            out[name] = json.loads(out[name])
    for name in _BOOL.get(table, ()):
        if name in out:
            out[name] = bool(out[name])
    return out


class Reader:
    """Queries inside one consistent view of the record."""

    def __init__(self, conn, now):
        self.conn = conn
        self.now = now

    def rows(self, table, tail="", args=()):
        """Rows of one table as dicts, JSON columns decoded: ``rows("job", "WHERE state = ?", ("working",))``."""
        return [_decode(table, row) for row in self.conn.execute(f"SELECT {table}.* FROM {table} {tail}", args)]

    def row(self, table, key, column="id"):
        found = self.rows(table, f"WHERE {table}.{column} = ? LIMIT 1", (key,)) if key is not None else []
        return found[0] if found else None

    def query(self, sql, args=()):
        return [dict(row) for row in self.conn.execute(sql, args)]

    def value(self, sql, args=(), default=0):
        row = self.conn.execute(sql, args).fetchone()
        return default if row is None or row[0] is None else row[0]

    def last_seq(self):
        return self.value("SELECT MAX(seq) FROM event")


class Writer(Reader):
    """One change. Everything done here is saved together or not at all."""

    def __init__(self, conn, now):
        super().__init__(conn, now)
        self.after = []          # callables, run in commit order once this change is saved
        self.touched = set()     # branch ids whose health may have changed
        self.queued = False      # a delivery was queued: the worker has something to do

    @staticmethod
    def _encode(table, values):
        out = {}
        for name, value in values.items():
            if name in _JSON.get(table, ()):
                value = dumps(value)
            elif isinstance(value, bool):
                value = int(value)
            out[name] = value
        return out

    def insert(self, table, values):
        data = self._encode(table, values)
        self.conn.execute(f"INSERT INTO {table}({', '.join(data)}) VALUES({', '.join('?' * len(data))})",
                          tuple(data.values()))
        return values

    def update(self, table, key, values, column="id"):
        data = self._encode(table, values)
        return self.conn.execute(f"UPDATE {table} SET {', '.join(f'{name} = ?' for name in data)} WHERE {column} = ?",
                                 (*data.values(), key)).rowcount

    def upsert(self, table, key, values, column):
        if not self.update(table, key, values, column):
            self.insert(table, {column: key, **values})

    def run(self, sql, args=()):
        return self.conn.execute(sql, args).rowcount

    def event(self, kind, actor, *, job=None, thread=None, branch=None, agent=None, data=None):
        """Append one event; its row (with ``seq``)."""
        row = {"at": self.now, "type": kind, "actor_kind": actor.kind, "actor": actor.id, "job": job, "thread": thread,
               "branch": branch, "agent": agent, "data": data or {}}
        encoded = self._encode("event", row)
        seq = self.conn.execute(f"INSERT INTO event({', '.join(encoded)}) VALUES({', '.join('?' * len(encoded))})",
                                tuple(encoded.values())).lastrowid
        return {"seq": seq, **row}


class Store:
    """The database file of one space. ``read()`` and ``write()`` are the only ways in."""

    def __init__(self, data_dir, space=REAL, clock=time.time):
        if space not in SPACES:
            raise ValueError(f"unknown organization space: {space}")
        self.space = space
        self.folder = os.path.join(str(data_dir), ORG_DIR)
        name, self.app_id = SPACES[space]
        self.path = os.path.join(self.folder, name)
        self.problem = "The organization's record is not open."
        self._clock = clock
        self._lock = threading.RLock()
        self._writing = False
        self._writer = None
        self._readers = collections.deque()
        self._readers_lock = threading.Lock()
        self._after = collections.deque()
        self._after_lock = threading.RLock()
        self.work = threading.Event()      # set when a delivery was queued (the worker waits on it)

    def now(self):
        return int(self._clock() * 1000)

    @property
    def available(self):
        return not self.problem

    @property
    def is_practice(self):
        return self.space == PRACTICE

    def exists(self):
        return os.path.isfile(self.path)

    # ── opening ──
    def open(self):
        """Open or create the database. True when usable; otherwise ``problem`` says why and nothing was changed."""
        with self._lock:
            self.close()
            try:
                self._make_folder()
                self._inspect()
                self._writer = self._connect()
                self._migrate(self._writer)
                check = self._writer.execute("PRAGMA quick_check(1)").fetchone()[0]
                if check != "ok":
                    raise _Refused(f"The organization's record is damaged ({check}). Restore {self.path} from a backup.")
                self.problem = ""
            except _Refused as exc:
                self._fail(str(exc))
            except (sqlite3.Error, OSError) as exc:
                self._fail(f"The organization's record at {self.path} cannot be opened: {exc}")
            return self.available

    def _fail(self, problem):
        self.close()
        self.problem = problem
        print(f"[organization] {problem}")

    def _make_folder(self):
        data_owner.makedirs(os.path.dirname(self.folder), exist_ok=True)
        private_files.private_dir(self.folder)
        if os.path.islink(self.folder) or not os.path.isdir(self.folder):
            raise _Refused(f"{self.folder} is not a folder of the office.")
        _private(self.folder, 0o700)

    def _inspect(self):
        """Refuse a file that is not ours, not of this space or newer, before anything writes to it."""
        try:
            info = os.lstat(self.path)
        except FileNotFoundError:
            fd = os.open(self.path, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)
            try:
                data_owner.adopt_fd(fd, self.folder)
            finally:
                os.close(fd)
            return
        if not stat.S_ISREG(info.st_mode):
            raise _Refused(f"{self.path} is not a regular file.")
        if info.st_size:
            uri = pathlib.Path(os.path.abspath(self.path)).as_uri() + "?mode=ro"
            conn = sqlite3.connect(uri, uri=True, timeout=BUSY_MS / 1000)
            try:
                app_id = conn.execute("PRAGMA application_id").fetchone()[0]
                version = conn.execute("PRAGMA user_version").fetchone()[0]
                tables = conn.execute("SELECT COUNT(*) FROM sqlite_master").fetchone()[0]
            finally:
                conn.close()
            if app_id != self.app_id and (app_id or version or tables):
                kinds = {value: name for name, (_file, value) in SPACES.items()}
                raise _Refused(f"{self.path} is not the {self.space} company's record"
                               + (f": it belongs to the {kinds[app_id]} company." if app_id in kinds else "."))
            if version > SCHEMA_VERSION:
                raise _Refused(f"The organization's record was written by a newer version of the office (schema {version}, "
                               f"this one knows {SCHEMA_VERSION}). Update the office to use it.")
        _private(self.path, 0o600)

    def _connect(self, readonly=False):
        conn = sqlite3.connect(self.path, timeout=BUSY_MS / 1000, isolation_level=None, check_same_thread=False)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute(f"PRAGMA busy_timeout = {BUSY_MS}")
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA synchronous = FULL")
            conn.execute("PRAGMA trusted_schema = OFF")
            if readonly:
                conn.execute("PRAGMA query_only = ON")
            else:
                conn.execute("PRAGMA journal_mode = WAL")
            conn.create_function("fold", 1, _fold, deterministic=True)
        except BaseException:
            conn.close()
            raise
        return conn

    def _migrate(self, conn):
        """One version after another, each whole or not at all. A step may make a table again that others point at: the foreign
        keys rest meanwhile and are checked before each step is kept."""
        conn.execute("PRAGMA foreign_keys = OFF")
        try:
            self._steps(conn)
        finally:
            conn.execute("PRAGMA foreign_keys = ON")

    def _steps(self, conn):
        while True:
            conn.execute("BEGIN IMMEDIATE")
            try:
                version = conn.execute("PRAGMA user_version").fetchone()[0]
                if version >= SCHEMA_VERSION:
                    conn.execute("COMMIT")
                    return
                for statement in MIGRATIONS[version]:
                    conn.execute(statement)
                if conn.execute("PRAGMA foreign_key_check").fetchone() is not None:
                    raise _Refused(f"The organization's record at {self.path} could not be brought up to date: something in it "
                                   "points at what is not there. It was left as it is.")
                conn.execute(f"PRAGMA application_id = {self.app_id}")
                conn.execute(f"PRAGMA user_version = {version + 1}")
                conn.execute("COMMIT")
            except BaseException:
                _rollback(conn)
                raise

    def close(self):
        with self._lock:
            with self._readers_lock:
                readers = list(self._readers)
                self._readers.clear()
            for conn in readers:
                conn.close()
            if self._writer is not None:
                self._writer.close()
                self._writer = None
            self.problem = "The organization's record is closed."

    def remove(self):
        """Delete this space's database (the practice company only)."""
        if not self.is_practice:
            raise ValueError("only the practice company can be removed")
        with self._lock:
            self.close()
            for name in (self.path, self.path + "-wal", self.path + "-shm"):
                with contextlib.suppress(FileNotFoundError):
                    os.unlink(name)

    # ── using ──
    def require(self):
        if self.problem:
            raise OrgError(503, "unavailable", UNUSABLE)

    def _translate(self, exc):
        """A database failure as an answer. Damage found while running closes the feature; the rest is per change."""
        if isinstance(exc, UnicodeEncodeError):
            return OrgError(400, "invalid", "The request holds broken characters that no text can have.")
        text = str(exc)
        if isinstance(exc, sqlite3.IntegrityError):
            return exc                     # (a broken rule in this package: a bug must be loud)
        if "locked" in text or "busy" in text:
            return OrgError(503, "busy", "The organization's record is busy. Try again in a moment.")
        if "malformed" in text or "not a database" in text:
            self.problem = f"The organization's record is damaged ({text}). Restore {self.path} from a backup."
            print(f"[organization] {self.problem}")
            return OrgError(503, "unavailable", UNUSABLE)
        if isinstance(exc, sqlite3.OperationalError) and any(
                word in text for word in ("full", "readonly", "disk I/O", "unable to open")):
            return OrgError(503, "not_saved", f"The office could not save this: {text}.")
        return exc

    @contextlib.contextmanager
    def read(self):
        """A ``Reader`` over one consistent view."""
        self.require()
        with self._readers_lock:
            conn = self._readers.popleft() if self._readers else None
        healthy = False
        try:
            if conn is None:
                conn = self._connect(readonly=True)
            conn.execute("BEGIN")
            yield Reader(conn, self.now())
            conn.execute("COMMIT")
            healthy = True
        except (sqlite3.Error, UnicodeEncodeError) as exc:
            raise self._translate(exc) from exc
        finally:
            if conn is not None:
                if not healthy:
                    healthy = _rollback(conn)
                with self._readers_lock:
                    keep = healthy and self.available and len(self._readers) < READERS_KEPT
                    if keep:
                        self._readers.append(conn)
                if not keep:
                    conn.close()

    @contextlib.contextmanager
    def write(self):
        """A ``Writer``: committed when the block ends, undone when it raises. Never nested, no network inside."""
        if not self._lock.acquire(timeout=LOCK_WAIT_SEC):
            raise OrgError(503, "busy", "The organization's record is busy. Try again in a moment.")
        try:
            self.require()
            if self._writing:
                raise RuntimeError("a change to the organization's record is already open in this thread")
            conn = self._writer
            self._writing = True
            try:
                conn.execute("BEGIN IMMEDIATE")
                tx = Writer(conn, self.now())
                yield tx
                conn.execute("COMMIT")
            except (sqlite3.Error, UnicodeEncodeError) as exc:
                _rollback(conn)
                raise self._translate(exc) from exc
            except BaseException:
                _rollback(conn)
                raise
            finally:
                self._writing = False
            self._after.extend(tx.after)
            if tx.queued:
                self.work.set()
        finally:
            self._lock.release()
        self._publish()

    def _publish(self):
        """Run what finished changes left to publish, oldest first. Outside the writer lock: a listener may write."""
        with self._after_lock:
            while self._after:
                call = self._after.popleft()
                try:
                    call()
                except Exception as exc:   # (the change is saved: a page or visual that missed it reads the state again)
                    print(f"[organization] publishing a change failed: {type(exc).__name__}: {exc}")


class _Refused(Exception):
    """The file is not one this store may use."""


def _rollback(conn):
    """Undo an open transaction; False when the connection is no longer usable."""
    try:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        return True
    except sqlite3.Error:
        return False


def _private(path, mode):
    """Make ``path`` private when it is the office's to change; a file reached only through its group stays as it is."""
    current = stat.S_IMODE(os.stat(path).st_mode)
    if current != mode:
        try:
            os.chmod(path, mode)
        except PermissionError as exc:
            print(f"[organization] {path} is not private and cannot be made so: {exc}")


class Outbox:
    """The delivery table: a durable, deduplicated queue of reasons to wake an agent.

    Every method takes the open change (``tx``), so a delivery is saved with what caused it. Which agent may be woken
    now is the service's decision (service.claim); this class only keeps the states honest."""

    @staticmethod
    def enqueue(tx, agent, reason, thread=None, job=None, message=None, dedupe=None, not_before=0, cause=model.OFFICE):
        """Queue one wake reason. ``(id, new)``: the same agent and ``dedupe`` is one delivery, however often asked."""
        model.clean_choice(reason, "reason", model.WAKE_REASONS)
        delivery = new_id("dlv")
        dedupe = str(dedupe or delivery)
        known = tx.query("SELECT id FROM delivery WHERE agent = ? AND dedupe = ?", (agent, dedupe))
        if known:
            return known[0]["id"], False
        tx.insert("delivery", {
            "id": delivery, "agent": agent, "reason": reason, "thread": thread, "job": job, "message": message,
            "state": "queued", "attempts": 0, "not_before": int(not_before or 0), "run_id": None, "error": "",
            "created": tx.now, "updated": tx.now, "dedupe": dedupe, "cause_kind": cause.kind, "cause": cause.id,
            "batch": None, "sent": None, "held": ""})
        tx.queued = True
        return delivery, True

    @staticmethod
    def due(tx, agent, limit=50):
        return tx.rows("delivery", "WHERE agent = ? AND state = 'queued' AND not_before <= ? ORDER BY created, rowid LIMIT ?",
                       (agent, tx.now, limit))

    @staticmethod
    def due_agents(tx):
        """Agents with something due and no turn under way: those a person waits for, then the one longest without a turn."""
        return [row["agent"] for row in tx.query(
            """SELECT agent, MIN(created) AS oldest,
                      COALESCE((SELECT MAX(sent) FROM delivery AS past WHERE past.agent = delivery.agent), 0) AS last
               FROM delivery WHERE state = 'queued' AND not_before <= ?
                 AND agent NOT IN (SELECT agent FROM delivery WHERE state = 'sending')
               GROUP BY agent ORDER BY MAX(cause_kind = 'human') DESC, last, oldest, MIN(rowid)""", (tx.now,))]

    @staticmethod
    def start(tx, rows):
        """These deliveries become one turn: its batch id."""
        batch = new_id("trn")
        for row in rows:
            tx.update("delivery", row["id"], {"state": "sending", "attempts": row["attempts"] + 1, "batch": batch,
                                              "sent": tx.now, "updated": tx.now, "run_id": None, "error": "", "held": ""})
        return batch

    @staticmethod
    def hold(tx, rows, why):
        for row in rows:
            if row["held"] != why:
                tx.update("delivery", row["id"], {"held": why, "updated": tx.now})

    @staticmethod
    def move(tx, delivery, to, run_id=None, error=None, not_before=None):
        """Change one delivery's state; the row before and after, or OrgError."""
        before = tx.row("delivery", delivery)
        if before is None:
            raise OrgError(404, "not_found", "There is no such delivery.")
        patch = {"updated": tx.now}
        if to != before["state"]:
            model.check_delivery_move(before["state"], to)
            patch.update(state=to, held="")
        elif to not in ("sending", "queued"):
            return before, before
        if run_id is not None:
            patch["run_id"] = str(run_id)[:200]
        if error is not None:
            patch["error"] = model.clean_text(str(error)[:2000], "reason")
        if to == "queued":
            patch["not_before"] = int(not_before or 0)
            tx.queued = True
        tx.update("delivery", delivery, patch)
        return before, {**before, **patch}

    @staticmethod
    def pending(tx, agent):
        return tx.rows("delivery", "WHERE agent = ? AND state IN ('queued', 'sending') ORDER BY created, rowid", (agent,))
