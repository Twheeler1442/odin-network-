import asyncio
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

import app
import engine


class TestOdin(unittest.TestCase):
    def setUp(self):
        self.enterContext(
            patch("httpx._client.get_environment_proxies", return_value={})
        )
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.enterContext(patch.object(app, "ROOT", Path(folder.name)))
        self.enterContext(patch.object(app, "TOKEN", "test"))
        self.enterContext(patch.object(engine, "DEMO", False))
        self.enterContext(patch.object(engine, "DEFAULT", "local-test"))
        self.enterContext(patch.object(engine, "ROUTES", {}))
        self.enterContext(patch.object(engine, "BACKOFF", 0))
        self.enterContext(patch.object(engine, "COMPLETION_TOKENS", set()))
        self.client = self.enterContext(TestClient(app.app))
        self.client.headers.update({"Authorization": "Bearer test"})
        self.calls = []
        self.overlap = False
        self.active = 0
        self.reply = None

        async def post(client, url, headers, json):
            self.calls.append(json)
            if self.reply:
                response = self.reply(json)
                if response is not None:
                    response.request = httpx.Request("POST", url)
                    return response
            self.active += 1
            self.overlap |= self.active > 1
            await asyncio.sleep(0.015)
            self.active -= 1
            prompt = json["messages"][-1]["content"]
            answer = "verified result"
            if "Assign " in prompt:
                answer = '{"Midas":"budget","Omnis":"forecast"}'
            if "triangular simulation" in prompt:
                answer = '{"low":0,"likely":50,"high":100,"threshold":50}'
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={
                    "choices": [{"message": {"content": answer}}],
                    "usage": {"total_tokens": 17},
                },
            )

        self.enterContext(patch.object(httpx.AsyncClient, "post", post))

    def start(self, **options):
        res = self.client.post("/api/runs", json={"goal": "pilot", **options})
        self.assertEqual(res.status_code, 200, res.text)
        return "/api/runs/" + res.json()["id"]

    def finished(self, path):
        for _ in range(250):
            s = self.client.get(path).json()
            if s["status"] != "running":
                return s
            time.sleep(0.02)
        self.fail("timeout")

    def test_access(self):
        self.client.headers.clear()
        self.assertEqual(self.client.get("/api/runs").status_code, 401)
        self.assertEqual(self.client.get("/health").status_code, 200)
        self.assertIn("Agent network", self.client.get("/").text)

    def test_council(self):
        path = self.start(mode="Council", csv="orders\n22\n48")
        s = self.finished(path)
        self.assertEqual(s["status"], "complete")
        self.assertEqual(s["tokens"], 8 * 17)
        self.assertTrue(self.overlap)
        self.assertEqual(s["profile"]["columns"]["orders"]["mean"], 35)
        self.assertIn("Simulation", [e["stage"] for e in s["events"]])
        self.assertIn("verified result", self.calls[-1]["messages"][1]["content"])
        self.assertNotIn("csv", s)
        self.assertEqual(
            self.client.delete(
                path, headers={"content-type": "application/json"}
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get(path).status_code, 404)

    def test_modes(self):
        s = self.finished(self.start(mode="Adversarial"))
        self.assertIn("Revision", [e["stage"] for e in s["events"]])
        follow = self.finished(
            self.start(
                mode="Solo", parent=s["id"], solo="Ada", custom={"Ada": "Review"}
            )
        )
        self.assertEqual(follow["calls"], 1)
        self.assertEqual(follow["history"]["answer"], "verified result")
        self.assertIn("Ada", self.calls[-1]["messages"][0]["content"])

    def test_stop(self):
        with patch.object(engine, "DEMO", True):
            path = self.start()
            self.assertEqual(
                self.client.post(path + "/stop", json={}).json()["status"], "cancelled"
            )

    def test_validation(self):
        for body in (
            {"csv": "a,a\n1,2"},
            {"custom": {"Odin": "override"}},
            {"width": 90},
            {"solo": "Missing"},
        ):
            self.assertEqual(
                self.client.post("/api/runs", json={"goal": "x", **body}).status_code,
                422,
            )

    def test_tools(self):
        result = engine.simulate(1, 2, 3, 2)
        self.assertAlmostEqual(
            result["probability_at_least_threshold"], 0.5, delta=0.02
        )
        self.assertRaises(ValueError, engine.simulate, 5, 4, 2, 1)
        self.assertRaises(ValueError, engine.profile, "x,y\n3")

    def test_cap(self):
        with patch.object(engine, "LIMIT", 1):
            s = self.finished(self.start())
            self.assertEqual(s["status"], "failed")
            self.assertEqual(s["calls"], 1)

    def test_demo(self):
        with patch.object(engine, "DEMO", True):
            s = self.finished(self.start(mode="Solo"))
            self.assertEqual(s["calls"], 0)
            self.assertEqual(s["status"], "complete")

    def test_manual_team_receives_assignments(self):
        s = self.finished(self.start(team=["Apollo", "Midas"]))
        self.assertEqual(s["status"], "complete")
        dispatch = self.calls[0]["messages"][1]["content"]
        self.assertIn("Assign every one", dispatch)
        self.assertIn("Apollo", dispatch)
        self.assertNotIn("Athena", dispatch)
        workers = {e["agent"] for e in s["events"] if e["stage"] == "Analysis"}
        self.assertEqual(workers, {"Apollo", "Midas"})
        prompts = [c["messages"][1]["content"] for c in self.calls]
        self.assertTrue(any("budget\nProvide a specific" in p for p in prompts))

    def test_dispatcher_sees_custom_specialists(self):
        self.finished(self.start(custom={"Ada": "Check accessibility"}))
        self.assertIn("Check accessibility", self.calls[0]["messages"][1]["content"])

    def test_rate_limit_is_retried(self):
        refusals = [httpx.Response(429, headers={"retry-after": "0"}), httpx.Response(503)]
        self.reply = lambda body: refusals.pop() if refusals else None
        s = self.finished(self.start(mode="Solo"))
        self.assertEqual(s["status"], "complete")
        self.assertEqual(s["calls"], 3)

    def test_retries_are_bounded(self):
        self.reply = lambda body: httpx.Response(429)
        s = self.finished(self.start(mode="Solo"))
        self.assertEqual(s["status"], "failed")
        self.assertEqual(s["calls"], engine.ATTEMPTS)
        self.assertIn("rate limit", s["error"])

    def test_rejected_key_is_not_retried(self):
        self.reply = lambda body: httpx.Response(401)
        s = self.finished(self.start(mode="Solo"))
        self.assertEqual(s["calls"], 1)
        self.assertIn("rejected the API key", s["error"])

    def test_models_that_reject_max_tokens(self):
        def reply(body):
            if "max_tokens" in body:
                return httpx.Response(
                    400, json={"error": "Use 'max_completion_tokens' instead."}
                )

        self.reply = reply
        s = self.finished(self.start())
        self.assertEqual(s["status"], "complete")
        self.assertEqual(sum("max_tokens" in c for c in self.calls), 1)
        self.assertIn("max_completion_tokens", self.calls[-1])

    def test_truncated_and_empty_replies(self):
        def reply(text):
            return lambda body: httpx.Response(
                200,
                json={
                    "choices": [
                        {"message": {"content": text}, "finish_reason": "length"}
                    ]
                },
            )

        self.reply = reply("half an answer")
        s = self.finished(self.start(mode="Solo"))
        self.assertTrue(s["events"][0]["truncated"])
        self.reply = reply(None)
        s = self.finished(self.start(mode="Solo"))
        self.assertIn("ODIN_MAX_TOKENS", s["error"])

    def test_steps_are_recorded_once_and_closed(self):
        with patch.object(engine, "DEMO", True):
            path = self.start()
            time.sleep(0.05)
            s = self.client.post(path + "/stop", json={}).json()
        self.assertEqual([e["status"] for e in s["events"]], ["cancelled"])
        s = self.finished(self.start())
        steps = [(e["agent"], e["stage"]) for e in s["events"]]
        self.assertEqual(len(steps), len(set(steps)))

    def test_preview_scenarios(self):
        with patch.object(engine, "DEMO", True):
            s = self.finished(
                self.start(mode="Solo", solo="Apollo", scenario="product")
            )
        self.assertIn("offline-first", s["goal"])
        self.assertIn("stock_moves", s["answer"])
        self.assertTrue(s["demo"])

    def test_preview_dataset_matches_its_report(self):
        scene = engine.SCENARIOS["dataset"]
        columns = engine.profile(scene["csv"])["columns"]
        report = scene["reports"]["Omnis"] + scene["delivery"]
        self.assertAlmostEqual(columns["price"]["mean"], 168.63, delta=0.01)
        self.assertIn("$168.63", report)
        self.assertIn(f"${columns['price']['median']:.0f}", report)
        self.assertIn(f"{columns['rating']['missing']} of 24", report)

    def test_json_with_charset(self):
        res = self.client.post(
            "/api/runs",
            content='{"goal":"x","mode":"Solo"}',
            headers={"content-type": "application/json; charset=utf-8"},
        )
        self.assertEqual(res.status_code, 200)

    def test_parse_object(self):
        for text in (
            '{"a": 1}',
            '```json\n{"a": 1}\n```',
            'Sure. {"a": 1} Done {"b": 2}',
            'Use {braces} then {"a": 1}',
        ):
            self.assertEqual(engine.parse_object(text), {"a": 1}, text)
        for text in ("null", "", "[1]", "{broken"):
            self.assertIsNone(engine.parse_object(text), text)

    def test_csv_blank_lines(self):
        result = engine.profile("a,b\n1,2\n\n3,4\n\n\n")
        self.assertEqual(result["rows"], 2)
        self.assertAlmostEqual(result["columns"]["a"]["stdev"], 2**0.5)

    def test_blank_environment_values(self):
        code = "import engine; print(engine.LIMIT, engine.DEMO, engine.route('Odin')[0])"
        blank = dict.fromkeys(
            ("ODIN_ROUTES", "ODIN_URL", "ODIN_MODEL", "ODIN_CALL_LIMIT"), ""
        )
        out = subprocess.run(
            [sys.executable, "-c", code],
            cwd=Path(engine.__file__).parent,
            env={**os.environ, **blank},
            capture_output=True,
            text=True,
        )
        self.assertEqual(out.stdout.split(), ["24", "True", "https://api.openai.com/v1"])
