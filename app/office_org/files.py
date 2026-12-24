"""Files shared on jobs (docs/dev/ORGANIZATION-CONTRACT.md sections 3 and 6).

A file arrives as a stream and is written in pieces to a private temp file while it is counted and hashed; only a
complete one gets its place. On disk it is called by its own random id, never by a name anybody chose, so no name can
reach outside the folder. The name people see is cleaned and kept in the record.
"""

import contextlib
import hashlib
import mimetypes
import os
import re
import stat
import time

import data_owner

from . import model
from .model import OrgError
from .store import new_id

CHUNK = 256 * 1024
KEEP_FREE = 64 * 1024 * 1024       # never fill the disk the office itself writes to
ORPHAN_SEC = 3600
_ID = re.compile(r"^fil_[0-9a-f]{20}$")
_MIME = re.compile(r"^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}/[a-z0-9][a-z0-9!#$&^_.+-]{0,99}$")
_RESERVED = re.compile(r"^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$", re.I)


def safe_name(name):
    """The name people see and save it under: the last part of a path, without control or reserved characters."""
    text = model.clean_text(name, "file_name", limit=1000, lines=False)
    text = text.replace("\\", "/").rsplit("/", 1)[-1]
    text = re.sub(r'[<>:"|?*]', "_", text).strip(" .")
    if _RESERVED.match(text):
        text = "_" + text
    limit = model.LIMITS_TEXT["file_name"]
    if len(text) > limit:
        stem, ext = os.path.splitext(text)
        ext = ext[:16]
        text = stem[:limit - len(ext)].rstrip(" .") + ext
    return text or "file"


def safe_mime(mime, name):
    """The given type when it is one, else the usual one of the name. Never trusted for how the file is shown."""
    text = str(mime or "").split(";", 1)[0].strip().lower()
    return text if _MIME.match(text) else (mimetypes.guess_type(name)[0] or "application/octet-stream")


class Files:
    """The shared files of one space, in a folder next to its database."""

    def __init__(self, folder):
        self.folder = os.path.abspath(folder)

    def _make(self, folder):
        data_owner.makedirs(folder, mode=0o700, exist_ok=True)
        if os.path.islink(folder):
            raise OrgError(503, "unavailable", "The folder for shared files is a link, so the office does not use it.")

    def _place(self, relative):
        """The full path of a stored file; only names this module makes are accepted."""
        shard, _, ident = str(relative).partition("/")
        if not _ID.match(ident) or shard != ident[4:6]:
            raise OrgError(404, "not_found", "This file is not in the office's folder.")
        return os.path.join(self.folder, shard, ident)

    def save(self, name, mime, stream, size, max_bytes, room):
        """Write a stream to disk. ``size``: how many bytes will come, None when only the end of the stream tells.
        Answers the file's row without job and author; the caller records it or calls discard()."""
        name = safe_name(name)
        limit = min(max_bytes, max(0, room))
        if size is not None:
            model.clean_int(size, "size", 0, 2 ** 53)
            self._check_size(size, max_bytes, room)
        ident = new_id("fil")
        relative = f"{ident[4:6]}/{ident}"
        place = self._place(relative)
        temp = os.path.join(self.folder, f".{ident}.part")
        digest, count = hashlib.sha256(), 0
        try:
            self._make(self.folder)
            space = os.statvfs(self.folder)
            if space.f_bavail * space.f_frsize < (size or 0) + KEEP_FREE:
                raise OrgError(507, "no_space", "There is not enough free disk space for this file.")
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            data_owner.adopt_fd(fd, self.folder)
            with os.fdopen(fd, "wb") as handle:
                while size is None or count < size:
                    piece = stream.read(CHUNK if size is None else min(CHUNK, size - count))
                    if not piece:
                        break
                    count += len(piece)
                    if count > limit:
                        self._check_size(count, max_bytes, room)
                    digest.update(piece)
                    handle.write(piece)
                if size is not None and count != size:
                    raise OrgError(400, "incomplete", "The file did not arrive completely. Send it again.")
                handle.flush()
                os.fsync(handle.fileno())
            self._make(os.path.dirname(place))
            os.rename(temp, place)
            _sync_folder(os.path.dirname(place))
        except BaseException as exc:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(temp)
            if isinstance(exc, OSError) and not isinstance(exc, (ConnectionError, TimeoutError)):
                raise OrgError(503, "not_saved", f"The office could not save this file: {exc.strerror or 'the disk refused it'}.") from exc
            raise
        return {"id": ident, "name": name, "mime": safe_mime(mime, name), "size": count, "sha256": digest.hexdigest(),
                "path": relative}

    @classmethod
    def _check_size(cls, size, max_bytes, room):
        if size > max_bytes:
            raise OrgError(413, "too_large", f"This file is larger than {max_bytes} bytes, the limit in Settings.", limit=max_bytes)
        cls.check_room(size, room)

    @staticmethod
    def check_room(size, room):
        if size > room:
            raise OrgError(507, "no_space", "The shared files have reached the total size a person allowed in Settings.")

    def open(self, relative, size):
        """The stored file, open for reading; it must be the plain file that was saved."""
        path = self._place(relative)
        try:
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        except OSError as exc:
            raise OrgError(410, "gone", "This file is no longer on the office's disk.") from exc
        handle = os.fdopen(fd, "rb")
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size != size:
            handle.close()
            raise OrgError(410, "gone", "This file was changed outside the office, so it is not handed out.")
        return handle

    def discard(self, relative):
        with contextlib.suppress(FileNotFoundError):
            os.unlink(self._place(relative))

    def sweep(self, known):
        """At start: remove what a crash left behind (parts, and files no record names), once it is an hour old.
        ``known(relative)`` says whether the record has the file. Answers how many were removed."""
        removed = 0
        if not os.path.isdir(self.folder) or os.path.islink(self.folder):
            return removed
        old = time.time() - ORPHAN_SEC
        for folder, dirs, names in os.walk(self.folder):
            dirs[:] = [name for name in dirs if folder == self.folder and len(name) == 2]
            for name in names:
                path = os.path.join(folder, name)
                part = folder == self.folder and name.startswith(".fil_") and name.endswith(".part")
                stored = folder != self.folder and bool(_ID.match(name)) and not known(f"{os.path.basename(folder)}/{name}")
                if (part or stored) and os.lstat(path).st_mtime < old:
                    os.unlink(path)
                    removed += 1
        return removed

    def remove_all(self):
        """Delete every stored file of this space (the practice company)."""
        if not os.path.isdir(self.folder) or os.path.islink(self.folder):
            return
        for folder, dirs, names in os.walk(self.folder, topdown=False):
            for name in names:
                os.unlink(os.path.join(folder, name))
            for name in dirs:
                path = os.path.join(folder, name)
                os.unlink(path) if os.path.islink(path) else os.rmdir(path)
        os.rmdir(self.folder)


def _sync_folder(folder):
    """A rename is only kept through a power cut once its folder is written."""
    fd = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
