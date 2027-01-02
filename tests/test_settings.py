"""Settings are checked once, and every problem is explained in plain words."""

import os
import subprocess
import sys
import unittest
from pathlib import Path

from settings import Settings, SettingsError, load

LONG = "x" * 32


class TestSettings(unittest.TestCase):
    def problems(self, **env):
        with self.assertRaises(SettingsError) as caught:
            load(env)
        return caught.exception.problems

    def test_defaults(self):
        self.assertEqual(load({}), Settings())
        blank = dict.fromkeys(
            ("ODIN_ROUTES", "ODIN_URL", "ODIN_MODEL", "ODIN_CALL_LIMIT", "ODIN_TOKEN"),
            "",
        )
        self.assertEqual(load(blank), Settings())
        self.assertTrue(load({}).demo)

    def test_quotes_from_an_env_file_are_dropped(self):
        settings = load(
            {
                "ODIN_MODEL": '"m"',
                "ODIN_ROUTES": """'{"Omnis":{"model":"math"}}'""",
            }
        )
        self.assertEqual(settings.model, "m")
        self.assertEqual(settings.routes["Omnis"]["model"], "math")

    def test_bad_values_name_the_setting(self):
        for env, words in (
            (
                {"ODIN_CONCURRENCY": "0"},
                "ODIN_CONCURRENCY must be a whole number from 1",
            ),
            ({"ODIN_CALL_LIMIT": "abc"}, "ODIN_CALL_LIMIT must be a whole number"),
            ({"ODIN_MAX_TOKENS": "-5"}, "ODIN_MAX_TOKENS must be"),
            ({"ODIN_MISSIONS": "1.5"}, "ODIN_MISSIONS must be"),
            ({"ODIN_ROUTES": "[]"}, "ODIN_ROUTES must be a JSON object"),
            ({"ODIN_ROUTES": "{"}, "ODIN_ROUTES must be a JSON object"),
            ({"ODIN_URL": "api.openai.com"}, "ODIN_URL must start with"),
            ({"ODIN_TOKEN": "abc"}, "ODIN_TOKEN is too short"),
            ({"ODIN_USERS": '{"Ana":"abc"}'}, "token for Ana is too short"),
            (
                {"ODIN_TOKEN": LONG, "ODIN_USERS": f'{{"Ana":"{LONG}"}}'},
                "share the same access token",
            ),
            (
                {"ODIN_MODEL": "m", "ODIN_ROUTES": '{"Omins":{"model":"x"}}'},
                "Did you mean Omnis?",
            ),
            (
                {"ODIN_MODEL": "m", "ODIN_ROUTES": '{"Omnis":{"modle":"x"}}'},
                "can only set url, model and key_env",
            ),
            (
                {"ODIN_ROUTES": '{"Odin":{"model":"x"}}'},
                "these agents have no model: Argus",
            ),
        ):
            with self.subTest(env=env):
                self.assertIn(words, self.problems(**env)[0])

    def test_all_problems_are_reported_together(self):
        self.assertEqual(
            len(self.problems(ODIN_CALL_LIMIT="x", ODIN_CONCURRENCY="x")), 2
        )

    def test_secrets_stay_out_of_logs(self):
        text = repr(load({"ODIN_TOKEN": LONG, "ODIN_API_KEY": "secret-key"}))
        self.assertNotIn(LONG, text)
        self.assertNotIn("secret-key", text)

    def test_startup_message_has_no_traceback(self):
        out = subprocess.run(
            [sys.executable, "-c", "import settings"],
            cwd=Path(__file__).parents[1],
            env={**os.environ, "ODIN_CONCURRENCY": "0"},
            capture_output=True,
            text=True,
        )
        self.assertEqual(out.returncode, 1)
        self.assertIn("ODIN_CONCURRENCY", out.stderr)
        self.assertNotIn("Traceback", out.stderr)


if __name__ == "__main__":
    unittest.main()
