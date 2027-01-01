import asyncio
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
        self.client = self.enterContext(TestClient(app.app))
        self.client.headers.update({"Authorization": "Bearer test"})
        self.calls = []
        self.overlap = False
        self.active = 0

        async def post(client, url, headers, json):
            self.calls.append(json)
            self.active += 1
            self.overlap |= self.active > 1
            await asyncio.sleep(0.015)
            self.active -= 1
            prompt = json["messages"][-1]["content"]
            answer = "verified result"
            if "Assign 2" in prompt:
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
