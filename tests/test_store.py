"""Backup and restore have to give back the same missions."""

import contextlib
import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

import store


class TestStore(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.store = store.Store(self.folder / "data")
        self.store.open()
        s = dict(id="one", goal="Keep me", created=1.0, status="complete", mode="Solo")
        self.store.save([("one", 1.0, "complete", json.dumps(s))])

    def run_command(self, *arguments):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            store.main([str(a) for a in arguments])
        return out.getvalue()

    def test_backup_while_in_use_and_restore_elsewhere(self):
        backup, new = self.folder / "backup.db", self.folder / "new"
        with self.store.connect():
            text = self.run_command("backup", backup, "--data", self.folder / "data")
        self.assertIn("1 missions", text)
        self.run_command("restore", backup, "--data", new)
        restored = store.Store(new)
        restored.open()
        self.assertEqual(json.loads(restored.read("one"))["goal"], "Keep me")

    def test_mistakes_are_refused(self):
        here = self.folder / "here.db"
        here.write_text("not a database, and long enough to be read as a header")
        for action, file in (("backup", here), ("restore", self.folder / "missing.db")):
            with self.subTest(action=action), self.assertRaises(SystemExit):
                self.run_command(action, file, "--data", self.folder / "data")
        with self.assertRaises(SystemExit):
            self.run_command("restore", here, "--data", self.folder / "data")
        self.assertTrue(self.store.read("one"), "a bad file must not replace missions")

    def test_a_store_from_an_earlier_version_opens(self):
        old = store.Store(self.folder / "old")
        old.path.parent.mkdir()
        with contextlib.closing(sqlite3.connect(old.path)) as c, c:
            c.execute(
                "CREATE TABLE runs(id TEXT PRIMARY KEY,created REAL,status TEXT,body TEXT)"
            )
            c.execute(
                "INSERT INTO runs VALUES('x',1,'complete',?)",
                (json.dumps(dict(id="x", goal="Old", created=1, status="complete")),),
            )
        old.open()
        self.assertEqual(old.page()[0]["goal"], "Old")


if __name__ == "__main__":
    unittest.main()
