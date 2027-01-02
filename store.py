"""Mission storage in one SQLite file, with a backup and restore command.

python store.py backup  odin-backup.db
python store.py restore odin-backup.db      stop the server first
"""

import argparse
import json
import os
import sqlite3
import sys
import time
from contextlib import closing, contextmanager
from pathlib import Path

COLUMNS = "id,created,status,json_extract(body,'$.goal'),json_extract(body,'$.mode'),json_extract(body,'$.by')"


class Store:
    def __init__(self, folder):
        self.path = Path(folder) / "missions.db"

    @contextmanager
    def connect(self, patience=5):
        """Commit on success and always close. Waits this long for a lock."""
        with closing(sqlite3.connect(self.path, timeout=patience)) as c, c:
            yield c

    def open(self):
        """Create the store, or bring an older one up to date."""
        self.path.parent.mkdir(exist_ok=True, parents=True)
        with self.connect() as c:
            # Readers keep working while a mission is being saved.
            c.execute("PRAGMA journal_mode=WAL")
            c.execute(
                "CREATE TABLE IF NOT EXISTS runs"
                "(id TEXT PRIMARY KEY,created REAL,status TEXT,body TEXT)"
            )
            c.execute("CREATE INDEX IF NOT EXISTS runs_created ON runs(created)")
            c.execute(
                "CREATE TABLE IF NOT EXISTS pulse(id INTEGER PRIMARY KEY,at REAL)"
            )

    def save(self, rows):
        """Write missions given as (id, created, status, JSON text)."""
        with self.connect() as c:
            c.executemany("INSERT OR REPLACE INTO runs VALUES(?,?,?,?)", rows)

    def read(self, uid):
        with self.connect() as c:
            row = c.execute("SELECT body FROM runs WHERE id=?", (uid,)).fetchone()
        return row and row[0]

    def page(self, search="", before=None, limit=100):
        """Newest missions first. `before` is the created time to continue from."""
        term = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        with self.connect() as c:
            rows = c.execute(
                f"SELECT {COLUMNS} FROM runs WHERE created<? AND "
                "json_extract(body,'$.goal') LIKE ? ESCAPE '\\' "
                "ORDER BY created DESC LIMIT ?",
                (before or 1e12, f"%{term}%", limit),
            ).fetchall()
        return [
            dict(
                zip(("id", "created", "status", "goal", "mode", "by"), row, strict=True)
            )
            for row in rows
        ]

    def delete(self, uid):
        with self.connect() as c:
            return c.execute("DELETE FROM runs WHERE id=?", (uid,)).rowcount > 0

    def unfinished(self):
        """Missions that were running when the server last stopped."""
        with self.connect() as c:
            return [
                json.loads(body)
                for (body,) in c.execute("SELECT body FROM runs WHERE status='running'")
            ]

    def check(self):
        """Prove that the store accepts a write. Raises sqlite3.Error if it does not."""
        with self.connect(patience=2) as c:
            c.execute("INSERT OR REPLACE INTO pulse VALUES(1,?)", (time.time(),))


def copy(source, target):
    """Copy a database with SQLite's own backup, which is safe while it is in use."""
    with (
        closing(
            sqlite3.connect(f"{Path(source).resolve().as_uri()}?mode=ro", uri=True)
        ) as a,
        closing(sqlite3.connect(target)) as b,
    ):
        if a.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise sqlite3.DatabaseError("The file is damaged")
        count = a.execute("SELECT count(*) FROM runs").fetchone()[0]
        a.backup(b)
    return count


def main(arguments=None):
    parser = argparse.ArgumentParser(description="Back up or restore Odin's missions.")
    parser.add_argument("action", choices=("backup", "restore"))
    parser.add_argument("file", type=Path)
    parser.add_argument("--data", default=os.getenv("ODIN_DATA") or "data")
    options = parser.parse_args(arguments)
    store = Store(options.data).path
    source, target = (
        (store, options.file) if options.action == "backup" else (options.file, store)
    )
    if not source.exists():
        sys.exit(f"{source} does not exist.")
    if options.action == "backup" and target.exists():
        sys.exit(f"{target} already exists. Choose a new name.")
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        count = copy(source, target)
    except sqlite3.Error as error:
        sys.exit(f"Could not {options.action}: {error}.")
    print(f"{options.action.title()} finished: {count} missions in {target}.")


if __name__ == "__main__":
    main()
