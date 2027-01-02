"""The eval has to be right before its results can mean anything."""

import asyncio
import contextlib
import io
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

import engine
from settings import Settings

sys.path.insert(0, str(Path(__file__).parents[1] / "evals"))
import run  # noqa: E402
import score  # noqa: E402


class TestEvals(unittest.TestCase):
    def test_reference_answers(self):
        """Work every answer out again, so a typo cannot pass as the truth."""
        orders = engine.profile(engine.SCENARIOS["dataset"]["csv"])
        price, rating = (orders["columns"][k] for k in ("price", "rating"))
        months = engine.profile(score.GOALS["margin"]["csv"])["columns"]
        flagged = 0.02 * 0.95, 0.98 * 0.08
        for goal, want in {
            "break-even": 3600 / (45 - 21),
            "reorder": 40 * (5 + 3),
            "odds": 100 * (1 - 30**2 / (80 * 40)),
            "compound": 12000 * (1 + 0.06 / 12) ** 36,
            "screening": 100 * flagged[0] / sum(flagged),
            "corrected-mean": (price["total"] - 1290 + 129) / orders["rows"],
            "missing-share": 100 * rating["missing"] / orders["rows"],
            "margin": 100 * (1 - months["cost"]["total"] / months["revenue"]["total"]),
        }.items():
            with self.subTest(goal=goal):
                g = score.GOALS[goal]
                self.assertEqual(score.score(g, f"So.\n\n**ANSWER: {want:.2f}**"), 1)
                self.assertEqual(score.score(g, f"ANSWER: {want * 1.2:.2f}"), 0)
                self.assertEqual(score.score(g, f"It is {want:.2f}"), 0)

    def test_other_scores(self):
        g = score.GOALS["not-in-the-data"]
        self.assertEqual(score.score(g, "ANSWER: unknown"), 1)
        self.assertEqual(score.score(g, "ANSWER: East"), 0)
        g = score.GOALS["overbooked"]
        full = "360 hours are available, 140 short. Cut scope."
        self.assertEqual(score.score(g, full), 1)
        self.assertEqual(score.score(g, ""), 0)
        self.assertEqual(len(score.GOALS), 15)
        for goal in score.GOALS.values():
            for patterns in goal.get("must", {}).values():
                for pattern in patterns:
                    re.compile(pattern)

    def test_runs_resumes_and_reports(self):
        async def post(client, url, headers, json):
            user = json["messages"][1]["content"]
            text = (
                '{"Midas":"Cost","Argus":"Facts"}' if "Assign " in user else "ANSWER: 1"
            )
            if "Complete the goal directly" in user:
                text = "ANSWER: 150"
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": text}}],
                    "usage": {"total_tokens": 10},
                },
            )

        with tempfile.TemporaryDirectory() as folder:
            answers, results = Path(folder, "a.jsonl"), Path(folder, "r.md")
            out = io.StringIO()
            with (
                patch.object(engine, "SETTINGS", Settings(model="m")),
                patch.object(run, "SETTINGS", Settings(model="m")),
                patch.object(httpx.AsyncClient, "post", post),
                patch("httpx._client.get_environment_proxies", return_value={}),
                contextlib.redirect_stdout(out),
            ):
                for _ in range(2):
                    with patch.object(engine, "SLOTS", asyncio.Semaphore(4)):
                        asyncio.run(run.main(["--quick", "--out", str(answers)]))
                score.main(["--answers", str(answers), "--out", str(results)])
            lines = [json.loads(a) for a in answers.read_text("utf-8").splitlines()]
            self.assertEqual(len(lines), 25, "a second run buys nothing twice")
            self.assertIn("0 missions to run", out.getvalue())
            self.assertIn("| Solo |", results.read_text("utf-8"))

    def test_the_verdict_never_overclaims(self):
        row = dict(calls=1, seconds=1, failed=0, missions=1)
        solo = dict(row, way="Solo", score=0.5, low=0.3, high=0.7, tokens=10)
        team = dict(row, way="Swarm", score=0.6, low=0.4, high=0.8, tokens=80)
        self.assertIn("No clear winner", score.verdict([team, solo]))
        team.update(low=0.75)
        self.assertIn("Swarm beats one agent", score.verdict([team, solo]))
        solo.update(score=0.95, low=0.9, high=1.0)
        self.assertIn("One agent (Solo) beats", score.verdict([team, solo]))


if __name__ == "__main__":
    unittest.main()
