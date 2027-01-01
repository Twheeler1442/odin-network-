"""The browser edition must behave like the server. Runs both on the same cases."""

import asyncio
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

import engine

SCRIPT = Path(__file__).with_name("parity.mjs")
PROFILES = [
    engine.SCENARIOS["dataset"]["csv"],
    "a,b\r\n1,\r\n,2\r\n",
    'name,note\n"Lee, Ann","said ""hi"""\nBo,"two\nlines"\n',
    "x\n1\n\n2.5\n-3e2\n\n",
    "x\n1_000\n.5\n5.\n",
    "x\nnan\n1\n",
    "x\ninf\n",
    "x,y\n ,z\n",
    "only,headers\n",
    "a,a\n1,2",
    "a,b\n1",
    'a\n"open',
    'a\n"x"y\n',
    "",
]
SIMULATIONS = [
    [20, 60, 100, 50],
    [0, 0, 1, 0.5],
    [-5.5, 2, 1000, 400],
    [1e6, 2e6, 9e6, 3e6],
    [0, 50, 100, 1000],
    [5, 4, 2, 1],
    [1, 1, 1, 1],
    [0, 1, 1e13, 1],
]
OBJECTS = [
    '```json\n{"a": "b}c", "d": {"e": 1}}\n```',
    'Use {braces} then {"a": 1} and {"b": 2}',
    "null",
    '{"broken": ',
]
REPLIES = [
    ["Assign ", '{"Midas": "budget", "Omnis": "forecast", "Nobody": "x"}'],
    ["triangular simulation", '```\n{"low":0,"likely":50,"high":100,"threshold":50}\n```'],
]


def mission(live=False, **options):
    state = dict(
        goal="pilot",
        mode="Swarm",
        solo="Odin",
        width=4,
        team=[],
        custom={},
        notes="",
        scenario="",
        history={},
        profile=None,
        events=[],
        calls=0,
        tokens=0,
    )
    return dict(live=live, state={**state, **options})


MISSIONS = [
    *(
        mission(scenario=s, mode=m)
        for s in engine.SCENARIOS
        for m in ("Solo", "Swarm", "Council", "Adversarial")
    ),
    mission(team=["Echo", "Ada"], custom={"Ada": "Check accessibility"}),
    mission(live=True, mode="Council", notes="Café – 日本"),
    mission(live=True, mode="Adversarial", team=["Apollo", "Midas"]),
    mission(live=True, mode="Solo", solo="Ada", custom={"Ada": "Check accessibility"}),
]


def plain(value):
    """Ignore spacing, and 35.0 against 35, which the two JSON writers format apart."""
    return re.sub(r"(\d)\.0\b", r"\1", re.sub(r"\s+", "", value))


@unittest.skipUnless(shutil.which("node"), "Node.js is not installed")
class TestParity(unittest.TestCase):
    maxDiff = None

    @classmethod
    def setUpClass(cls):
        cases = dict(
            profiles=PROFILES,
            simulations=SIMULATIONS,
            objects=OBJECTS,
            replies=REPLIES,
            missions=MISSIONS,
        )
        out = subprocess.run(
            ["node", str(SCRIPT)],
            input=json.dumps(cases),
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        if out.returncode:
            raise AssertionError(out.stderr)
        cls.browser = json.loads(out.stdout)

    def close(self, a, b, where):
        if isinstance(a, float) or isinstance(b, float):
            self.assertAlmostEqual(a, b, delta=1e-9 * max(1, abs(a)), msg=where)
        elif isinstance(a, dict):
            self.assertEqual(list(a), list(b), where)
            for k in a:
                self.close(a[k], b[k], f"{where}.{k}")
        elif isinstance(a, (list, tuple)):
            self.assertEqual(len(a), len(b), where)
            for i, (x, y) in enumerate(zip(a, b)):
                self.close(x, y, f"{where}[{i}]")
        else:
            self.assertEqual(a, b, where)

    def test_profiles(self):
        for raw, got in zip(PROFILES, self.browser["profiles"]):
            try:
                want = engine.profile(raw)
            except (ValueError, engine.csv.Error):
                want = "rejected"
            self.close(want, got, repr(raw[:30]))

    def test_simulations(self):
        for args, got in zip(SIMULATIONS, self.browser["simulations"]):
            try:
                data = engine.simulate(*args)
                want = dict(data=data, text=engine.describe(data))
            except ValueError:
                want = "rejected"
            self.close(want, got, str(args))

    def test_objects(self):
        for text, got in zip(OBJECTS, self.browser["objects"]):
            self.assertEqual(engine.parse_object(text), got, text)

    def test_tools(self):
        """A tool added to one engine has to be added to the other."""
        want = [[a, t.name, list(t.inputs)] for a, t in engine.TOOLS.items()]
        self.assertEqual(want, self.browser["tools"])

    def test_missions(self):
        prompts = []

        async def post(client, url, headers, json):
            system, user = (m["content"] for m in json["messages"])
            prompts.append(system + "\n" + user)
            text = next((r for cue, r in REPLIES if cue in user), "verified result")
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={
                    "choices": [{"message": {"content": text}}],
                    "usage": {"total_tokens": 17},
                },
            )

        async def instant(_, pause=asyncio.sleep):
            await pause(0)

        def steps(state):
            keys = ("agent", "stage", "status", "text")
            return sorted(plain("|".join(e[k] for k in keys)) for e in state["events"])

        for case, got in zip(MISSIONS, self.browser["missions"]):
            state = json.loads(json.dumps(case["state"]))
            prompts.clear()
            with (
                self.subTest(**{k: state[k] for k in ("mode", "scenario", "team")}),
                patch.object(engine, "DEMO", not case["live"]),
                patch.object(engine, "DEFAULT", "m"),
                patch.object(engine, "ROUTES", {}),
                patch.object(engine, "SLOTS", asyncio.Semaphore(4)),
                patch.object(engine.asyncio, "sleep", instant),
                patch.object(httpx.AsyncClient, "post", post),
                patch("httpx._client.get_environment_proxies", return_value={}),
            ):
                asyncio.run(engine.Mission(state, lambda s: None).run())
                self.assertEqual(steps(state), steps(got["state"]))
                for k in ("answer", "status", "calls", "tokens"):
                    self.assertEqual(state[k], got["state"][k], k)
                self.assertEqual(
                    sorted(map(plain, prompts)), sorted(map(plain, got["prompts"]))
                )
