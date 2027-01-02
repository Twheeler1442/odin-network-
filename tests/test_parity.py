"""The browser edition must behave like the server. Runs both on the same cases,
including the ones that go wrong."""

import asyncio
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import HTTPException

import app
import engine
from settings import NETWORK, Settings

SCRIPT = Path(__file__).with_name("parity.mjs")
PROFILES = [
    engine.SCENARIOS["dataset"]["csv"],
    "a,b\r\n1,\r\n,2\r\n",
    'name,note\n"Lee, Ann","said ""hi"""\nBo,"two\nlines"\n',
    "x\n1\n\n2.5\n-3e2\n\n",
    "x\n1_000\n.5\n5.\n",
    "name;price\nA;1,50\nB;€2.000,25\n",
    "name;price\nA;1.5\nB;2.25\n",
    "a\tb\n1\t2\n",
    'a|"b,c,d"\n1|2\n',
    'price,share,loss\n"$1,290.50",45%,(12)\n$5,5 %,-3\n',
    "amount\n$5\n€5\n",
    "orderId,zip,Order ID,code,idea\n1,80903,7,9,4\n2,80904,8,9,6\n",
    "branch\n007\n12\n",
    "x\n1e3\n-$5\n$-5\n--5\n",
    "x\n1,2,3\n",
    " a , b \n1,2\n",
    "emoji\n" + "🙂" * 70 + "\n",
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
    [
        "triangular simulation",
        '```\n{"low":0,"likely":50,"high":100,"threshold":50}\n```',
    ],
]


# Requests the server turns down. Both editions must give the same reason.
REQUESTS = [
    {},
    {"goal": ""},
    {"goal": "   "},
    {"goal": "x" * 6001},
    {"goal": "🙂" * 6000},
    {"mode": "Mob"},
    {"width": 1},
    {"width": 9},
    {"seconds": 14},
    {"solo": "Nobody"},
    {"team": ["Nemesis"]},
    {"team": ["Midas", "Midas"]},
    {"team": ["Midas", "Argus", "Echo"], "width": 2},
    {"team": list("abcdefghi")},
    {"custom": {"Odin": "x"}},
    {"custom": {"oDIN": "x"}},
    {"custom": {"valueOf": "x"}},
    {"custom": {"Ada Lee": "x"}},
    {"custom": {"Ada": ""}},
    {"custom": {"Ada": "x" * 601}},
    {"custom": {c * 2: "x" for c in "abcdefghi"}},
    {"custom": {"Ada": "x"}, "team": ["Ada"], "solo": "Ada"},
    {"instructions": "x" * 2001},
    {"notes": "x" * 5001},
]


def mission(live=False, trouble=None, **options):
    state = dict(
        goal="pilot",
        mode="Swarm",
        solo="Odin",
        width=4,
        team=[],
        custom={},
        notes="",
        instructions="",
        scenario="",
        history={},
        profile=None,
        events=[],
        calls=0,
        tokens=0,
    )
    return dict(live=live, trouble=trouble, state={**state, **options})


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
    mission(
        live=True, mode="Solo", solo="Omnis", instructions="Use {braces} and metric"
    ),
    mission(live=True, history={"goal": "before", "answer": "after"}),
    # trouble: requests that contain `cue` go wrong this many times.
    mission(live=True, trouble=dict(cue="budget", kind="drop", times=2)),
    mission(live=True, trouble=dict(cue="budget", kind="drop", times=99)),
    mission(live=True, trouble=dict(cue="budget", kind="503", times=1)),
    mission(live=True, trouble=dict(cue="budget", kind="401", times=99)),
    mission(live=True, trouble=dict(cue="Deliver the", kind="cut", times=1)),
    mission(live=True, mode="Council", trouble=dict(cue="", kind="long", times=99)),
    mission(live=True, trouble=dict(cue="Assign ", kind="401", times=9)),
]
LONG = "🙂 long " * 1700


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
            requests=REQUESTS,
            long=LONG,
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
            for i, (x, y) in enumerate(zip(a, b, strict=True)):
                self.close(x, y, f"{where}[{i}]")
        else:
            self.assertEqual(a, b, where)

    def test_profiles(self):
        for raw, got in zip(PROFILES, self.browser["profiles"], strict=True):
            try:
                want = engine.profile(raw)
            except ValueError as error:
                want = str(error)
            self.close(want, got, repr(raw[:30]))

    def test_simulations(self):
        for args, got in zip(SIMULATIONS, self.browser["simulations"], strict=True):
            try:
                data = engine.simulate(*args)
                want = dict(data=data, text=engine.describe(data))
            except ValueError:
                want = "rejected"
            self.close(want, got, str(args))

    def test_objects(self):
        for text, got in zip(OBJECTS, self.browser["objects"], strict=True):
            self.assertEqual(engine.parse_object(text), got, text)

    def test_tools(self):
        """A calculation added to one engine has to be added to the other."""
        self.assertEqual(list(engine.CALCULATIONS), self.browser["tools"])
        for agent, tool in NETWORK["tools"].items():
            self.assertIn(agent, engine.ROLES)
            self.assertIn(tool["name"], engine.CALCULATIONS)

    def test_requests(self):
        for body, got in zip(REQUESTS, self.browser["requests"], strict=True):
            try:
                app.check(json.dumps({"goal": "x", **body}))
                want = "accepted"
            except HTTPException as error:
                want = error.detail
            self.assertEqual(want, got, str(body)[:70])

    def test_missions(self):
        prompts, trouble = [], {}

        async def post(client, url, headers, json):
            system, user = (m["content"] for m in json["messages"])
            prompts.append(system + "\n" + user)
            text = next((r for cue, r in REPLIES if cue in user), "verified result")
            reason = "stop"
            if trouble and trouble["times"] and trouble["cue"] in user:
                trouble["times"] -= 1
                match trouble["kind"]:
                    case "drop":
                        raise httpx.ReadError("dropped")
                    case "cut":
                        reason = "length"
                    case "long":
                        text = text if "{" in text else LONG
                    case status:
                        return httpx.Response(int(status))
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={
                    "choices": [
                        {"message": {"content": text}, "finish_reason": reason}
                    ],
                    "usage": {"total_tokens": 17},
                },
            )

        async def instant(_, pause=asyncio.sleep):
            await pause(0)

        def steps(state):
            # A browser cannot tell why it was turned away, so it says a little more.
            hint = plain(
                ". Check the address and that it accepts requests from a browser"
            )
            keys = ("agent", "stage", "status", "text")
            return sorted(
                plain("|".join(e[k] for k in keys)).replace(hint, "")
                + str(e.get("truncated", False))
                for e in state["events"]
            )

        for case, got in zip(MISSIONS, self.browser["missions"], strict=True):
            state = json.loads(json.dumps(case["state"]))
            prompts.clear()
            trouble.clear()
            trouble.update(case["trouble"] or {})
            with (
                self.subTest(**{k: state[k] for k in ("mode", "team")}, **trouble),
                self.assertLogs("odin"),
                patch.object(engine, "SETTINGS", Settings(model="m" * case["live"])),
                patch.object(engine, "SLOTS", asyncio.Semaphore(4)),
                patch.object(engine.asyncio, "sleep", instant),
                patch.object(httpx.AsyncClient, "post", post),
                patch("httpx._client.get_environment_proxies", return_value={}),
            ):
                engine.log.warning("So that a quiet mission passes assertLogs")
                try:
                    asyncio.run(engine.Mission(state, lambda s: None).run())
                except engine.MissionError as error:
                    state["error"] = str(error)
                engine.salvage(state)
                self.assertEqual(steps(state), steps(got["state"]))
                for k in ("answer", "status", "calls", "tokens", "computed", "error"):
                    self.assertEqual(state.get(k), got["state"].get(k), k)
                self.assertEqual(
                    sorted(map(plain, prompts)), sorted(map(plain, got["prompts"]))
                )
