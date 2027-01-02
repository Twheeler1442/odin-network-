"""The server and the Python engine, against a fake provider and a throwaway store."""

import asyncio
import json
import logging
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

import app
import engine
from settings import NETWORK, Settings
from store import Store

TOKEN = "test-token-that-is-long-enough"
PROBLEMS = NETWORK["problems"]


class TestOdin(unittest.TestCase):
    def setUp(self):
        self.enterContext(
            patch("httpx._client.get_environment_proxies", return_value={})
        )
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.settings = Settings(
            model="local-test", people={TOKEN: ""}, data=Path(folder.name)
        )
        self.configure()
        self.enterContext(patch.object(engine, "BACKOFF", 0))
        self.enterContext(patch.object(engine, "COMPLETION_TOKENS", set()))
        self.enterContext(patch.dict(app.failures, clear=True))
        logging.disable(logging.CRITICAL)
        self.addCleanup(logging.disable, logging.NOTSET)
        self.client = self.enterContext(TestClient(app.app))
        self.client.headers.update({"Authorization": "Bearer " + TOKEN})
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

    def configure(self, **changes):
        settings = replace(self.settings, **changes)
        for module in (engine, app):
            self.enterContext(patch.object(module, "SETTINGS", settings))

    def demo(self):
        self.configure(model="")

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
        del self.client.headers["Authorization"]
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
        self.demo()
        path = self.start()
        self.assertEqual(
            self.client.post(path + "/stop", json={}).json()["status"], "cancelled"
        )

    def test_validation(self):
        for body, problem in (
            ({"goal": ""}, "goal"),
            ({"goal": "  "}, "goal"),
            ({"mode": "Mob"}, "mode"),
            ({"width": 90}, "width"),
            ({"seconds": 1}, "seconds"),
            ({"solo": "Missing"}, "solo"),
            ({"team": ["Nemesis"]}, "team"),
            ({"team": ["Midas", "Midas"]}, "team"),
            ({"team": ["Midas", "Argus", "Echo"], "width": 2}, "team_size"),
            ({"custom": {"Odin": "override"}}, "custom_name"),
            ({"custom": {"odin": "override"}}, "custom_name"),
            ({"custom": {"A1": "x"}}, "custom_name"),
            ({"custom": {"Ada": " "}}, "custom_role"),
            ({"custom": {c * 2: "x" for c in "abcdefghi"}}, "custom"),
            ({"instructions": "x" * 2001}, "instructions"),
            ({"notes": "x" * 5001}, "notes"),
        ):
            reply = self.client.post("/api/runs", json={"goal": "x", **body})
            with self.subTest(body=str(body)[:60]):
                self.assertEqual(reply.status_code, 422)
                self.assertEqual(reply.json()["detail"], PROBLEMS[problem])
        reply = self.client.post("/api/runs", json={"goal": "x", "csv": "a,a\n1,2"})
        self.assertIn("named columns", reply.json()["detail"])

    def test_tools(self):
        result = engine.simulate(1, 2, 3, 2)
        self.assertAlmostEqual(
            result["probability_at_least_threshold"], 0.5, delta=0.02
        )
        self.assertRaises(ValueError, engine.simulate, 5, 4, 2, 1)
        self.assertRaises(ValueError, engine.profile, "x,y\n3")

    def test_cap(self):
        self.configure(call_limit=4)
        s = self.finished(self.start())
        self.assertLessEqual(s["calls"], 4)

    def test_demo(self):
        self.demo()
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
        refusals = [
            httpx.Response(429, headers={"retry-after": "0"}),
            httpx.Response(503),
        ]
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
        self.demo()
        path = self.start()
        time.sleep(0.05)
        s = self.client.post(path + "/stop", json={}).json()
        self.assertEqual([e["status"] for e in s["events"]], ["cancelled"])
        self.configure()
        s = self.finished(self.start())
        steps = [(e["agent"], e["stage"]) for e in s["events"]]
        self.assertEqual(len(steps), len(set(steps)))

    def test_preview_scenarios(self):
        self.demo()
        s = self.finished(self.start(mode="Solo", solo="Apollo", scenario="product"))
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

    # ------------------------------------------------------------- audit issues

    def prompts(self, stage_cue):
        return [
            c["messages"][1]["content"]
            for c in self.calls
            if stage_cue in c["messages"][1]["content"]
        ]

    def test_computed_figures_reach_the_reviewer_and_the_writer(self):
        self.finished(self.start(mode="Adversarial"))
        for cue in ("Check these reports", "Revise using", "Deliver the requested"):
            self.assertIn("10,000 triangular trials", self.prompts(cue)[0], cue)

    def test_the_report_keeps_its_calls(self):
        """A burst of errors may use up the cap, but never the final report."""
        everyone = {
            a: "work" for a in engine.ROLES if a not in ("Odin", "Nemesis", "Echo")
        }
        busy = iter(range(1000))

        def reply(body):
            prompt = body["messages"][-1]["content"]
            if "Deliver the requested" not in prompt and next(busy) % 2:
                return httpx.Response(503)
            if "Assign " in prompt:
                return httpx.Response(
                    200,
                    json={"choices": [{"message": {"content": json.dumps(everyone)}}]},
                )

        self.reply = reply
        s = self.finished(self.start(mode="Council", width=8))
        self.assertEqual(s["status"], "partial")
        self.assertLessEqual(s["calls"], 24)
        self.assertEqual(s["answer"], "verified result")

    def test_finished_reports_survive_a_failed_delivery(self):
        self.reply = lambda body: (
            httpx.Response(401)
            if "Deliver the requested" in body["messages"][-1]["content"]
            else None
        )
        s = self.finished(self.start())
        self.assertEqual(s["status"], "failed")
        self.assertIn("## Midas", s["answer"])
        self.assertIn("rejected the API key", s["error"])

    def test_finished_reports_survive_a_restart(self):
        state = dict(
            id="a" * 32,
            goal="g",
            mode="Swarm",
            created=1.0,
            status="running",
            events=[
                dict(agent="Midas", stage="Analysis", status="complete", text="Costs"),
                dict(agent="Argus", stage="Analysis", status="running", text=""),
            ],
        )
        store = Store(self.settings.data)
        store.save([(state["id"], 1.0, "running", json.dumps(state))])
        with TestClient(app.app, headers=dict(self.client.headers)) as client:
            s = client.get("/api/runs/" + state["id"]).json()
        self.assertEqual(s["status"], "interrupted")
        self.assertEqual(s["events"][1]["status"], "interrupted")
        self.assertIn("Costs", s["answer"])

    def test_a_cut_report_is_partial(self):
        self.reply = lambda body: httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "half"}, "finish_reason": "length"}]
            },
        )
        s = self.finished(self.start(mode="Solo"))
        self.assertTrue(s["truncated"])
        self.assertEqual(s["status"], "partial")

    def test_dropped_connections_are_retried(self):
        drops = [httpx.ReadError("reset"), httpx.WriteError("reset")]

        def reply(body):
            if drops:
                raise drops.pop()

        self.reply = reply
        s = self.finished(self.start(mode="Solo"))
        self.assertEqual(s["status"], "complete")
        self.assertEqual(s["calls"], 3)

    def test_standing_instructions_are_instructions(self):
        self.finished(
            self.start(mode="Solo", instructions="Answer in French", notes="A file")
        )
        system, user = (m["content"] for m in self.calls[0]["messages"])
        self.assertIn("Answer in French", system)
        self.assertNotIn("Answer in French", user)
        self.assertIn("A file", user)
        self.assertNotIn("A file", system)

    def test_solo_runs_the_tool(self):
        s = self.finished(self.start(mode="Solo", solo="Omnis"))
        self.assertIn("Simulation", [e["stage"] for e in s["events"]])
        self.assertIn("computed by code", self.calls[-1]["messages"][1]["content"])

    def test_a_missing_report_is_named(self):
        self.reply = lambda body: (
            httpx.Response(401) if "budget" in body["messages"][-1]["content"] else None
        )
        s = self.finished(self.start())
        self.assertEqual(s["status"], "partial")
        self.assertIn("No report arrived from: Midas", self.prompts("Deliver the")[0])

    def test_long_reports_say_they_were_cut(self):
        self.reply = lambda body: (
            httpx.Response(
                200, json={"choices": [{"message": {"content": "x" * 6000}}]}
            )
            if "budget" in body["messages"][-1]["content"]
            else None
        )
        self.finished(self.start())
        self.assertIn("[cut for length]", self.prompts("Check these reports")[0])

    def test_echo_needs_history(self):
        first = self.finished(self.start())
        self.assertNotIn("Echo", self.prompts("Assign ")[0])
        self.calls.clear()
        self.finished(self.start(parent=first["id"]))
        self.assertIn("Echo", self.prompts("Assign ")[0])

    def test_a_chosen_team_revises_its_own_plan(self):
        s = self.finished(self.start(mode="Adversarial", team=["Apollo", "Midas"]))
        authors = {e["agent"] for e in s["events"]}
        self.assertEqual(authors, {"Odin", "Nemesis", "Apollo", "Midas"})

    def test_retry_keeps_the_csv_summary(self):
        first = self.finished(self.start(csv="a\n1\n3\n", notes="n", instructions="i"))
        again = self.client.post(f"/api/runs/{first['id']}/retry", json={}).json()
        self.assertNotEqual(again["id"], first["id"])
        for k in ("goal", "profile", "notes", "instructions", "team", "mode"):
            self.assertEqual(again[k], first[k], k)
        self.finished("/api/runs/" + again["id"])

    def test_a_locked_store_loses_nothing(self):
        """Missions finish, slots are released and states are saved afterwards."""
        path = self.settings.data / "missions.db"
        self.finished(self.start(mode="Solo"))
        real = Store.connect
        with patch.object(Store, "connect", lambda s, patience=5: real(s, 0.01)):
            lock = sqlite3.connect(path, isolation_level=None)
            lock.execute("BEGIN IMMEDIATE")
            runs = [self.start(mode="Solo") for _ in range(3)]
            for run in runs:
                self.assertEqual(self.finished(run)["status"], "complete")
            self.assertEqual(app.app.state.missions.jobs, {})
            app.app.state.missions.health = (0, None)
            self.assertEqual(self.client.get("/health").status_code, 503)
            lock.execute("ROLLBACK")
            lock.close()
        for _ in range(200):
            if not app.app.state.missions.waiting:
                break
            time.sleep(0.02)
        self.assertEqual(len(Store(self.settings.data).page()), 4)
        app.app.state.missions.health = (0, None)
        self.assertEqual(self.client.get("/health").status_code, 200)
        reply = self.client.delete(
            runs[0], headers={"content-type": "application/json"}
        )
        self.assertEqual(reply.status_code, 200)

    def test_delete_needs_a_mission(self):
        reply = self.client.delete(
            "/api/runs/nope", headers={"content-type": "application/json"}
        )
        self.assertEqual(reply.status_code, 404)

    def test_unchanged_missions_are_not_sent_again(self):
        run = self.start(mode="Solo")
        self.finished(run)
        first = self.client.get(run)
        again = self.client.get(run, headers={"If-None-Match": first.headers["etag"]})
        self.assertEqual((again.status_code, again.content), (304, b""))

    def test_history_pages_and_searches(self):
        store = Store(self.settings.data)
        rows = []
        for i in range(130):
            s = dict(id=f"{i:032}", created=float(i), status="complete", mode="Solo")
            s["goal"] = "100% sure" if i == 3 else f"goal {i}"
            rows.append((s["id"], s["created"], s["status"], json.dumps(s)))
        store.save(rows)
        first = self.client.get("/api/runs").json()
        self.assertEqual(len(first), 100)
        rest = self.client.get(f"/api/runs?before={first[-1]['created']}").json()
        self.assertEqual(len(rest), 30)
        found = self.client.get("/api/runs", params={"q": "100%"}).json()
        self.assertEqual([r["created"] for r in found], [3.0])

    def test_every_reply_has_security_headers(self):
        for path, status in (("/", 200), ("/api/runs", 401), ("/nope", 404)):
            reply = self.client.get(path, headers={"Authorization": ""})
            with self.subTest(path=path):
                self.assertEqual(reply.status_code, status)
                for name in app.HEADERS:
                    self.assertIn(name, reply.headers)
        self.assertEqual(self.client.post("/api/runs").status_code, 415)

    def test_pages_are_compressed_and_revalidated(self):
        reply = self.client.get("/app.js", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(reply.headers["content-encoding"], "gzip")
        self.assertEqual(reply.headers["cache-control"], "no-cache")
        again = self.client.get(
            "/app.js", headers={"If-None-Match": reply.headers["etag"]}
        )
        self.assertEqual(again.status_code, 304)

    def test_guessing_tokens_is_slowed(self):
        wrong = {"Authorization": "Bearer wrong"}
        replies = [self.client.get("/api/config", headers=wrong) for _ in range(12)]
        self.assertEqual(replies[0].status_code, 401)
        self.assertEqual(replies[-1].status_code, 429)
        self.assertEqual(self.client.get("/api/config").status_code, 200)

    def test_people_have_their_own_tokens(self):
        ana = "a-token-that-belongs-to-ana-only"
        self.configure(people={TOKEN: "", ana: "Ana"})
        self.client.headers["Authorization"] = "Bearer " + ana
        self.assertEqual(self.client.get("/api/config").json()["person"], "Ana")
        s = self.finished(self.start(mode="Solo"))
        self.assertEqual(s["by"], "Ana")
        self.assertEqual(self.client.get("/api/runs").json()[0]["by"], "Ana")

    def test_mission_limit_is_a_setting(self):
        self.demo()
        self.configure(model="", missions=1)
        run = self.start()
        reply = self.client.post("/api/runs", json={"goal": "x"})
        self.assertEqual(reply.status_code, 429)
        self.client.post(run + "/stop", json={})


class TestHostHeader(unittest.TestCase):
    """CVE-2026-48710: a Host header must never decide what needs a token."""

    def test_raw_requests(self):
        for path in ("/api/runs", "/api/config"):
            for host in (
                b"x/?",
                b"x/",
                b"x?",
                b"x#",
                b"localhost/?",
                b"a#@localhost",
                b"",
            ):
                with self.subTest(path=path, host=host):
                    self.assertEqual(asyncio.run(self.status(path, host)), 401)

    async def status(self, path, host):
        scope = dict(
            type="http",
            http_version="1.1",
            method="GET",
            scheme="http",
            path=path,
            raw_path=path.encode(),
            query_string=b"",
            root_path="",
            headers=[(b"host", host)],
            client=("127.0.0.1", 1),
            server=("127.0.0.1", 80),
            app=app.app,
        )
        sent = []

        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message):
            sent.append(message)

        with patch.object(app, "SETTINGS", Settings(people={TOKEN: ""})):
            await app.app(scope, receive, send)
        return sent[0]["status"]


class TestStartup(unittest.TestCase):
    def test_a_tool_without_code_stops_the_start(self):
        code = (
            "import settings; settings.NETWORK['tools']['Midas'] = {'name': 'Ledger'}; "
            "import engine"
        )
        out = subprocess.run(
            [sys.executable, "-c", code],
            cwd=Path(app.__file__).parent,
            capture_output=True,
            text=True,
        )
        self.assertIn("tools without code in engine.py: Ledger", out.stderr)

    def test_a_server_needs_a_token_or_local_mode(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("ODIN_")}
        code = (
            "import app; from fastapi.testclient import TestClient; "
            "TestClient(app.app).__enter__()"
        )
        out = subprocess.run(
            [sys.executable, "-c", code],
            cwd=Path(app.__file__).parent,
            env=env,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(out.returncode, 0)
        self.assertIn("Set ODIN_TOKEN", out.stderr)
