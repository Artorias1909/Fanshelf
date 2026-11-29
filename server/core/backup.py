"""Automatic database backups.

Once a day (checked hourly) ``<data folder>/backups/library-YYYY-MM-DD.db`` is created – a complete,
ready-to-use SQLite file. The newest ``backup_keep`` backups are kept; older ones are deleted.
Restore: stop the server, copy the backup you want to ``library.db`` in the data folder, start the server.

The copy is made through a separate read connection (SQLite backup API in one step). In WAL mode that is
a consistent snapshot and does **not** take the library lock, so the server keeps answering meanwhile.
"""
import datetime
import os
import re
import sqlite3
import threading
import time
from pathlib import Path

NAME = re.compile(r"^library-(\d{4}-\d{2}-\d{2})\.db$")
#: Check interval of the background thread in seconds.
CHECK_EVERY = 3600


def backup_dir(lib):
    """Folder of the backups (next to the database)."""
    return os.path.join(os.path.dirname(os.path.abspath(lib.path)), "backups")


def list_backups(lib):
    """Existing daily backups, newest first: ``[{name, date, bytes, path}]``."""
    d = backup_dir(lib)
    if not os.path.isdir(d):
        return []
    out = []
    for name in os.listdir(d):
        m = NAME.match(name)
        if m:
            path = os.path.join(d, name)
            out.append({"name": name, "date": m.group(1), "bytes": os.path.getsize(path), "path": path})
    return sorted(out, key=lambda b: b["date"], reverse=True)


def _copy_database(lib, target):
    """Consistent copy of the database to ``target``.

    A file database is read through its own connection (no lock needed); an in-memory database
    (tests) only exists in the shared connection, so that one is used under the lock."""
    dst = sqlite3.connect(target)
    try:
        if lib.path and lib.path != ":memory:" and os.path.exists(lib.path):
            src = sqlite3.connect(Path(lib.path).resolve().as_uri() + "?mode=ro", uri=True, timeout=30)
            try:
                src.backup(dst)
            finally:
                src.close()
        else:
            with lib.lock:
                lib.conn.backup(dst)
    finally:
        dst.close()


def make_backup(lib, keep=7, today=None):
    """Create today's backup (replacing one from today) and trim to ``keep`` copies.

    It is written to a temporary file first and then renamed – an interrupted backup never leaves a
    half-written file under the real name. → entry of the new backup.
    """
    today = today or datetime.date.today().isoformat()
    d = backup_dir(lib)
    os.makedirs(d, exist_ok=True)
    target = os.path.join(d, f"library-{today}.db")
    tmp = target + ".tmp"
    _copy_database(lib, tmp)
    os.replace(tmp, target)
    for old in list_backups(lib)[max(1, keep):]:
        try:
            os.remove(old["path"])
        except OSError:
            pass
    return next(b for b in list_backups(lib) if b["path"] == target)


def start_scheduler(lib, interval=CHECK_EVERY):
    """Background thread: back up once a day while ``backup_enabled`` is on."""
    def loop():
        while True:
            try:
                cfg = lib.get_settings()
                today = datetime.date.today().isoformat()
                if cfg["backup_enabled"] and not any(b["date"] == today for b in list_backups(lib)):
                    make_backup(lib, cfg["backup_keep"], today)
            except Exception as e:   # a backup must never disturb the server
                print(f"[fanshelf] backup failed: {e!r}", flush=True)
            time.sleep(interval)

    t = threading.Thread(target=loop, name="backup", daemon=True)
    t.start()
    return t
