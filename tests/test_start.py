"""The one-command start, without installing anything."""

import socket
import tempfile
import unittest
from pathlib import Path

import start


class TestStart(unittest.TestCase):
    def test_reads_an_env_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / ".env"
            self.assertEqual(start.read_env(path), {})
            path.write_text(
                "\ufeff# note\nexport ODIN_MODEL = \"m\"\nODIN_ROUTES='{\"a\":1}'\n\nbad line\n",
                encoding="utf-8",
            )
            self.assertEqual(
                start.read_env(path), {"ODIN_MODEL": "m", "ODIN_ROUTES": '{"a":1}'}
            )

    def test_skips_busy_ports(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            s.listen()
            busy = s.getsockname()[1]
            self.assertGreater(start.free_port(busy), busy)


if __name__ == "__main__":
    unittest.main()
