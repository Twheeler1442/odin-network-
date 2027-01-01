"""The examples in docs/build-agents.md must keep working as written."""

import asyncio
import json
import re
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from pydantic import TypeAdapter

import app
import engine

GUIDE = (Path(engine.__file__).parent / "docs" / "build-agents.md").read_text("utf-8")


def example(language):
    return re.search(rf"```{language}\n(.*?)```", GUIDE, re.S)[1]


class TestGuide(unittest.TestCase):
    def test_permanent_agent_with_a_tool(self):
        agent = json.loads(example("json"))
        replies = {
            "delivery days and spare days": '{"daily":40,"lead_days":5,"safety_days":3}',
            "Assign ": '{"Hermes":"Plan the reorder","Midas":"Cost it"}',
        }
        prompts = []

        async def post(client, url, headers, json):
            prompts.append(json["messages"][-1]["content"])
            text = next((r for cue, r in replies.items() if cue in prompts[-1]), "ok")
            return httpx.Response(
                200, json={"choices": [{"message": {"content": text}}]}
            )

        state = dict(
            goal="When should we reorder?",
            mode="Swarm",
            width=4,
            team=[],
            custom={},
            events=[],
            calls=0,
            tokens=0,
        )
        with (
            patch.dict(engine.ROLES, {agent["name"]: agent["role"]}),
            patch.dict(engine.TOOLS),
            patch.object(engine, "DEMO", False),
            patch.object(engine, "DEFAULT", "m"),
            patch.object(engine, "SLOTS", asyncio.Semaphore(4)),
            patch.object(httpx.AsyncClient, "post", post),
            patch("httpx._client.get_environment_proxies", return_value={}),
        ):
            exec(example("python"), vars(engine) | {})
            asyncio.run(engine.Mission(state, lambda s: None).run())
        result = next(e for e in state["events"] if e["stage"] == "Reorder point")
        self.assertEqual(result["text"], "Reorder when stock falls to 320.")
        self.assertEqual(state["status"], "complete")
        self.assertIn("Plan stock and delivery", prompts[0])
        self.assertTrue(any("computed by code: Reorder when" in p for p in prompts))

    def test_routes_and_request(self):
        routes = re.search(r"ODIN_ROUTES='(.*?)'", GUIDE)[1]
        with patch.object(engine, "ROUTES", json.loads(routes)):
            url, model, key = engine.route("Hermes")
        self.assertEqual((url, key), ("http://127.0.0.1:11434/v1", ""))
        self.assertEqual(model, "your-local-model")
        body = re.search(r"-d '(\{.*?\n  \})'", GUIDE, re.S)[1]
        mission = TypeAdapter(app.Input).validate_json(body)
        self.assertEqual(mission.team, ["Planner", "Midas"])
        self.assertLessEqual(set(mission.team), set(engine.ROLES) | set(mission.custom))
