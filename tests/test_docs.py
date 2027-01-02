"""The examples in docs/build-agents.md must keep working as written."""

import asyncio
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from pydantic import TypeAdapter

import app
import engine
from settings import NETWORK, Settings

ROOT = Path(engine.__file__).parent
GUIDE = (ROOT / "docs" / "build-agents.md").read_text("utf-8")


def example(language, index=0):
    return re.findall(rf"```{language}\n(.*?)```", GUIDE, re.S)[index]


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
            patch.dict(NETWORK["tools"], json.loads(example("json", 1))),
            patch.dict(engine.CALCULATIONS),
            patch.object(engine, "SETTINGS", Settings(model="m")),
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
        for cue in ("Provide a specific", "Check these reports", "Deliver the"):
            prompt = next(p for p in prompts if cue in p and "Reorder" in p)
            self.assertIn("Reorder when stock falls to 320.", prompt)

    @unittest.skipUnless(shutil.which("node"), "Node.js is not installed")
    def test_the_same_tool_in_the_browser(self):
        code = (
            f"import {{ CALCULATIONS, number }} from {json.dumps((ROOT / 'web/engine.js').as_uri())};\n"
            + example("js")
            + "const t = CALCULATIONS['Reorder point'];\n"
            "console.log(t.describe(t.run(40, 5, 3)));"
        )
        out = subprocess.run(
            ["node", "--input-type=module", "-e", code], capture_output=True, text=True
        )
        self.assertEqual(
            out.stdout.strip(), "Reorder when stock falls to 320.", out.stderr
        )

    def test_routes_and_request(self):
        routes = re.search(r"ODIN_ROUTES='(.*?)'", GUIDE)[1]
        with patch.object(engine, "SETTINGS", Settings(routes=json.loads(routes))):
            url, model, key = engine.route("Hermes")
        self.assertEqual((url, key), ("http://127.0.0.1:11434/v1", ""))
        self.assertEqual(model, "your-local-model")
        body = re.search(r"-d '(\{.*?\n  \})'", GUIDE, re.S)[1]
        mission = TypeAdapter(app.Input).validate_json(body)
        self.assertEqual(mission.team, ["Planner", "Midas"])
        self.assertLessEqual(set(mission.team), set(engine.ROLES) | set(mission.custom))

    def test_links_and_commands_point_at_real_files(self):
        for page in [ROOT / "README.md", *(ROOT / "docs").glob("*.md")]:
            text = page.read_text("utf-8")
            for target in re.findall(
                r"(?:\]\(|src=\")(?!http|#|mailto)([^)\"#]+)", text
            ):
                with self.subTest(page=page.name, target=target):
                    self.assertTrue((page.parent / target).exists())
            anchors = {
                re.sub(r"[^\w\- ]", "", h.lower()).strip().replace(" ", "-")
                for h in re.findall(r"(?m)^#+ (.+)$", text)
            }
            for target in re.findall(r"\]\(#([^)]+)\)", text):
                with self.subTest(page=page.name, anchor=target):
                    self.assertIn(target, anchors)
