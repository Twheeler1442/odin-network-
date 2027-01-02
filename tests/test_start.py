"""The one-command start, without installing anything."""

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

import start


class TestStart(unittest.TestCase):
    def test_reads_an_env_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / ".env"
            self.assertEqual(start.read_env(path), {})
            path.write_text(
                '\ufeff# note\nexport ODIN_MODEL = "m"\nODIN_ROUTES=\'{"a":1}\'\n\nbad line\n',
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

    @unittest.skipUnless(os.getenv("ODIN_TEST_START"), "installs packages, for CI")
    def test_one_command_start(self):
        port = start.free_port(8100)
        server = subprocess.Popen(
            [sys.executable, "start.py", "--no-browser", "--port", str(port)],
            cwd=Path(start.__file__).parent,
        )
        try:
            for _ in range(240):
                try:
                    url = f"http://127.0.0.1:{port}/api/config"
                    with urllib.request.urlopen(url, timeout=5) as reply:
                        self.assertTrue(json.load(reply)["demo"])
                        return
                except OSError:
                    time.sleep(1)
            self.fail("start.py did not open the workspace in four minutes")
        finally:
            server.terminate()
            server.wait()


if __name__ == "__main__":
    unittest.main()
