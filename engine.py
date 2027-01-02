"""Mission execution. Only fixed calculations run on a model's behalf.

web/engine.js is a port of this file for the browser edition. Prompts, limits and
messages live in web/network.json, which both read. tests/test_parity.py runs both
engines on the same cases and fails if their results or prompts drift apart.
"""

import asyncio
import csv
import io
import json
import logging
import math
import os
import random
import re
import statistics
import time
from collections import Counter
from collections.abc import Callable
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass

import httpx

from settings import NETWORK, SETTINGS

log = logging.getLogger("odin")

ROLES = {a["name"]: a["role"] for a in NETWORK["agents"]}
SCENARIOS = {s["id"]: s for s in NETWORK["scenarios"]}
PROMPTS, TEXTS = NETWORK["prompts"], NETWORK["texts"]

SLOTS = asyncio.Semaphore(SETTINGS.concurrency)
CLIENT = None  # one shared connection pool, opened by the server

ATTEMPTS = 3
BACKOFF = 1.0
PATIENCE = 90  # seconds to wait for one reply
RESERVE = 2  # calls kept back for the final report
RETRY_STATUS = {408, 429, 500, 502, 503, 504, 529}
# Endpoints that turned down max_tokens, as (url, model).
COMPLETION_TOKENS = set()


class MissionError(Exception):
    """A failure whose message is safe and useful to show in the workspace."""


# ---------------------------------------------------------------- statistics

DELIMITERS = ",;\t|"
US_NUMBER = r"[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]+)?|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
EU_NUMBER = r"[0-9]{1,3}(?:\.[0-9]{3})+(?:,[0-9]+)?|[0-9]+(?:,[0-9]+)?"
AROUND = r"([+-]?)([$€£¥]?) ?([+-]?)({}) ?([%$€£¥]?)"
US_CELL, EU_CELL = (re.compile(AROUND.format(n)) for n in (US_NUMBER, EU_NUMBER))
DECIMAL_COMMA = re.compile(r"[^0-9]*[0-9]+(?:\.[0-9]{3})*,[0-9]+[^0-9]*")
# Columns that only look like numbers. Averaging an order ID means nothing.
LABEL = re.compile(
    r"(?:^|[^a-z])(?:id|zip|zip ?code|postal ?code|postcode|phone|sku|code)s?$", re.I
)
CAMEL_LABEL = re.compile(r"[a-z](?:Id|ID|Zip|Sku|SKU|Phone|Code)$")


def delimiter(raw):
    """The separator used most in the first line, outside quotes. Commas win ties."""
    counts, quoted = dict.fromkeys(DELIMITERS, 0), False
    for c in raw:
        if c == '"':
            quoted = not quoted
        elif quoted:
            continue
        elif c in "\r\n":
            break
        elif c in counts:
            counts[c] += 1
    return max(counts, key=counts.get)


def measure(text, european):
    """Read 1290, $1,290.50, (12), 45% or 1.290,50 as (number, unit), else None."""
    negative = text.startswith("(") and text.endswith(")")
    match = (EU_CELL if european else US_CELL).fullmatch(
        text[1:-1] if negative else text
    )
    if not match:
        return None
    before, symbol, after, digits, unit = match.groups()
    if (before and after) or (symbol and unit) or (negative and (before or after)):
        return None
    if european:
        digits = digits.replace(".", "").replace(",", ".")
    value = float(digits.replace(",", ""))
    if value > 1e100:
        return None
    return -value if negative or "-" in (before, after) else value, symbol or unit


def profile(raw):
    """Summarize a CSV by column. Agents see this summary and never the rows."""
    csv.field_size_limit(2_000_000)
    separator = delimiter(raw)
    try:
        headers, *rows = [
            row
            for row in csv.reader(io.StringIO(raw), delimiter=separator, strict=True)
            if row
        ] or [[]]
    except csv.Error:
        raise ValueError("Check the quotes in the file.") from None
    headers = [h.strip() for h in headers]
    if (
        not 1 <= len(headers) <= 40
        or len(set(headers)) != len(headers)
        or any(not h or len(h) > 80 for h in headers)
    ):
        raise ValueError("Use 1 to 40 different, named columns.")
    if len(rows) > 20000 or any(len(row) != len(headers) for row in rows):
        raise ValueError(
            "Every row needs the same number of values, up to 20,000 rows."
        )
    if not rows:
        raise ValueError("The file has no rows under its header.")
    european = separator == ";" and any(
        DECIMAL_COMMA.fullmatch(v.strip()) for row in rows for v in row
    )
    columns = {}
    for k, h in enumerate(headers):
        present = [v for v in (row[k].strip() for row in rows) if v]
        item = columns[h] = dict(
            missing=len(rows) - len(present), distinct=len(set(present))
        )
        label = (
            LABEL.search(h)
            or CAMEL_LABEL.search(h)
            or any(re.fullmatch(r"0[0-9]+", v) for v in present)
        )
        cells = [] if label else [measure(v, european) for v in present]
        if not cells or None in cells:
            item["top"] = [(v[:60], n) for v, n in Counter(present).most_common(3)]
            continue
        nums, units = [n for n, _ in cells], {u for _, u in cells}
        if len(units) == 1 and "" not in units:
            item["unit"] = units.pop()
        mean = statistics.fmean(nums)
        item.update(
            mean=mean,
            median=statistics.median(nums),
            min=min(nums),
            max=max(nums),
            total=math.fsum(nums),
            stdev=math.sqrt(math.fsum((x - mean) ** 2 for x in nums) / (len(nums) - 1))
            if len(nums) > 1
            else 0.0,
        )
    return dict(rows=len(rows), columns=columns)


def simulate(low, likely, high, threshold):
    if (
        any(
            type(v) not in (float, int) or not -1e12 <= v <= 1e12
            for v in (low, likely, high, threshold)
        )
        or not low <= likely <= high
        or low == high
    ):
        raise ValueError(
            "Expected bounded low <= likely <= high with a positive range."
        )
    rng = random.Random(42)
    vals = sorted(rng.triangular(low, high, likely) for _ in range(10000))
    bins = [0] * 24
    for v in vals:
        bins[min(23, int((v - low) / (high - low) * 24))] += 1
    return dict(
        trials=len(vals),
        distribution="triangular",
        seed=42,
        low=low,
        likely=likely,
        high=high,
        threshold=threshold,
        p05=vals[500],
        median=vals[5000],
        p95=vals[9500],
        probability_at_least_threshold=sum(v >= threshold for v in vals) / len(vals),
        bins=bins,
    )


def number(x):
    """Short, readable number: 60, 33.21, 1,290."""
    return f"{x:,.0f}" if x == int(x) or abs(x) >= 1000 else f"{x:,.2f}"


def describe(sim):
    return (
        f"{sim['trials']:,} triangular trials (low {number(sim['low'])}, likely "
        f"{number(sim['likely'])}, high {number(sim['high'])}, seed {sim['seed']}). "
        f"Median {number(sim['median'])}. 90% of trials fell between {number(sim['p05'])} "
        f"and {number(sim['p95'])}. {sim['probability_at_least_threshold']:.1%} reached "
        f"at least {number(sim['threshold'])}."
    )


# --------------------------------------------------------------------- tools


@dataclass(frozen=True)
class Tool:
    """A calculation one agent can run before it writes its analysis.

    The model only suggests inputs. `run` is ordinary code: it checks them, raises
    ValueError if they make no sense, and returns a dict that can be saved as JSON.
    """

    name: str  # shown in the mission feed
    request: str  # asks the model for the inputs
    inputs: tuple  # the JSON keys to pass to run, in order
    run: Callable
    describe: Callable  # turns the result into a sentence for the agents


# The code behind each tool name in web/network.json. docs/build-agents.md shows how
# to add one.
CALCULATIONS = {
    "Simulation": (simulate, describe),
}


def find_tool(agent):
    entry = NETWORK["tools"].get(agent)
    return entry and Tool(
        entry["name"],
        entry["request"],
        tuple(entry["inputs"]),
        *CALCULATIONS[entry["name"]],
    )


# ---------------------------------------------------------------------- text


def parse_object(text):
    """Return the first JSON object in a reply, even inside a fence or prose."""
    decoder = json.JSONDecoder()
    start = text.find("{")
    while start >= 0:
        try:
            value, _ = decoder.raw_decode(text, start)
            if isinstance(value, dict):
                return value
        except (ValueError, RecursionError):
            pass
        start = text.find("{", start + 1)
    return None


def dumps(value):
    return json.dumps(value, ensure_ascii=False)


def fill(template, **values):
    """Put values into a prompt in one pass, so braces inside a value stay as written."""
    return re.sub(
        r"\{(\w+)\}", lambda m: str(values.get(m[1], m[0])), PROMPTS[template]
    )


def clip(text, size):
    """Shorten text and say so, so a reader does not blame the writer for the gap."""
    return text if len(text) <= size else text[:size] + TEXTS["cut"]


# ----------------------------------------------------------------- providers


def route(agent):
    config = SETTINGS.routes.get(agent, {})
    key = (
        os.getenv(config["key_env"], "")
        if config.get("key_env")
        else ("" if config.get("url") else SETTINGS.key)
    )
    return (
        (config.get("url") or SETTINGS.url).rstrip("/"),
        config.get("model") or SETTINGS.model,
        key,
    )


def explain(status):
    if status in (401, 403):
        return f"Provider rejected the API key (HTTP {status})"
    if status == 404:
        return "Model or endpoint not found (HTTP 404)"
    if status == 429:
        return "Provider rate limit or quota reached (HTTP 429)"
    return f"Provider HTTP {status}"


@asynccontextmanager
async def connection():
    if CLIENT:
        yield CLIENT
    else:
        async with httpx.AsyncClient(timeout=PATIENCE) as client:
            yield client


# ------------------------------------------------------------------- mission


def scenario(state):
    """The scripted mission for a preview run. Unknown ids use the first one."""
    return SCENARIOS.get(state.get("scenario"), NETWORK["scenarios"][0])


def settle(state, status):
    """Close steps that were still running when a mission ended early."""
    for event in state["events"]:
        if event["status"] == "running":
            event["status"] = status


def salvage(state):
    """Keep finished reports when a mission ends before Odin can write his."""
    if state.get("answer") or state.get("mode") == "Solo":
        return
    reports = {
        e["agent"]: e["text"]
        for e in state["events"]
        if e["stage"] == "Analysis" and e["status"] == "complete" and e["text"]
    }
    if reports:
        state["answer"] = "\n\n".join(
            [TEXTS["salvaged"], *(f"## {a}\n\n{r}" for a, r in reports.items())]
        )


class Mission:
    def __init__(self, state, save):
        self.s, self.save = state, save
        self.context = dumps(
            dict(
                goal=state["goal"],
                history=state.get("history") or {},
                profile=state.get("profile"),
                attachment=state.get("notes") or "",
            )
        )
        self.roles = {**ROLES, **state["custom"]}
        self.scene = scenario(state)
        self.results = {}
        self.computed = self.s["computed"] = {}
        self.reason = ""

    def event(self, agent, stage, text="", status="complete", **extra):
        entry = dict(
            agent=agent, stage=stage, text=text, status=status, at=time.time(), **extra
        )
        self.s["events"].append(entry)
        self.save(self.s)
        return entry

    async def post(self, url, model, key, messages, legacy, cap):
        """Send one request. Every attempt counts toward the call limit."""
        headers = {"Authorization": "Bearer " + key} if key else {}
        async with SLOTS:
            if self.s["calls"] >= cap:
                raise MissionError("Call limit reached")
            self.s["calls"] += 1
            self.save(self.s)
            # Hidden reasoning counts toward max_completion_tokens, so leave room.
            limit = (
                {"max_tokens": SETTINGS.max_tokens}
                if legacy
                else {"max_completion_tokens": SETTINGS.max_tokens * 4}
            )
            async with connection() as client:
                return await client.post(
                    url + "/chat/completions",
                    headers=headers,
                    json={"model": model, **limit, "messages": messages},
                )

    def system(self, agent):
        text = fill("system", agent=agent, role=self.roles[agent])
        if self.s.get("instructions"):
            text += fill("standing", instructions=self.s["instructions"])
        return text

    async def request(self, agent, instruction, cap):
        url, model, key = route(agent)
        if not model:
            raise MissionError("No model is configured for this agent")
        messages = [
            {"role": "system", "content": self.system(agent)},
            {"role": "user", "content": self.context + "\n" + instruction},
        ]
        failures = 0
        while True:
            # A little randomness keeps parallel agents from retrying in step.
            wait = BACKOFF * 3**failures * random.uniform(1, 1.5)
            legacy = (url, model) not in COMPLETION_TOKENS
            try:
                r = await self.post(url, model, key, messages, legacy, cap)
            except (
                httpx.ConnectTimeout,
                httpx.NetworkError,
                httpx.RemoteProtocolError,
            ):
                failures += 1
                if failures >= ATTEMPTS:
                    raise MissionError("Could not reach the provider") from None
                await asyncio.sleep(wait)
                continue
            except httpx.TimeoutException:
                raise MissionError(
                    f"Provider took longer than {PATIENCE} seconds"
                ) from None
            if legacy and r.status_code == 400 and "max_completion_tokens" in r.text:
                COMPLETION_TOKENS.add((url, model))
                continue
            if r.status_code in RETRY_STATUS and failures < ATTEMPTS - 1:
                failures += 1
                # Some providers send a date here. The usual pause will do then.
                with suppress(ValueError):
                    wait = max(wait, min(20.0, float(r.headers.get("retry-after", 0))))
                await asyncio.sleep(wait)
                continue
            if r.status_code >= 400:
                raise MissionError(explain(r.status_code))
            break
        try:
            result = r.json()
            choice = result["choices"][0]
            output = (choice["message"].get("content") or "").strip()
            tokens = int((result.get("usage") or {}).get("total_tokens") or 0)
        except (ValueError, KeyError, IndexError, TypeError, AttributeError):
            raise MissionError(
                "Provider sent a reply in an unexpected format"
            ) from None
        self.s["tokens"] += tokens
        cut = choice.get("finish_reason") == "length"
        if not output:
            raise MissionError(
                "The reply hit the token limit before any text. Raise ODIN_MAX_TOKENS"
                if cut
                else "The model sent an empty reply"
            )
        cut = cut or len(output) > 12000
        return output[:12000], dict(
            tokens=tokens, **({"truncated": True} if cut else {})
        )

    async def ask(self, agent, stage, task, sample):
        start = time.monotonic()
        entry = self.event(agent, stage, status="running")
        try:
            extra = {}
            if SETTINGS.demo:
                await asyncio.sleep(0.7 + len(agent) * 0.08)
                answer = sample
            else:
                # Keep the last calls for the report, so the cap cannot cost the result.
                spare = 0 if stage == "Delivery" else RESERVE
                answer, extra = await self.request(
                    agent, task, SETTINGS.call_limit - spare
                )
            entry.update(
                text=answer,
                status="complete",
                model="Sample" if SETTINGS.demo else route(agent)[1],
                **extra,
            )
        except Exception as exc:
            where = (self.s.get("id", "?"), agent, stage)
            if isinstance(exc, MissionError):
                self.reason = str(exc)
                log.warning("Mission %s: %s failed during %s: %s", *where, exc)
            else:
                self.reason = "Unexpected error. The server log has the details"
                log.exception("Mission %s: %s failed during %s", *where)
            entry.update(text=self.reason, status="failed")
            answer = ""
        entry["seconds"] = round(time.monotonic() - start, 2)
        self.save(self.s)
        return answer

    def sample(self, agent):
        if agent == "Odin":
            return self.scene["delivery"]
        if agent == "Nemesis":
            return self.scene["challenge"]
        return self.scene["reports"].get(agent, TEXTS["no_script"])

    async def calculate(self, agent):
        """Run the agent's tool, if it has one. Returns what to add to its prompt."""
        tool = find_tool(agent)
        if not tool:
            return ""
        raw = await self.ask(
            agent,
            "Tool selection",
            tool.request,
            dumps(self.scene.get("tools", {}).get(agent)),
        )
        args = parse_object(raw)
        if not args:
            return ""
        try:
            result = tool.run(*(args[k] for k in tool.inputs))
            text = tool.describe(result)
        except (ValueError, KeyError, TypeError, ArithmeticError):
            self.event(agent, "Tool skipped", TEXTS["tool_skipped"])
            return ""
        self.results[tool.name] = result
        self.computed[tool.name] = text
        self.event(agent, tool.name, text, data=result)
        return fill("tool_result", tool=tool.name, result=text)

    async def worker(self, agent, assignment):
        assignment += await self.calculate(agent)
        return await self.ask(
            agent,
            "Analysis",
            fill("analysis", assignment=assignment),
            self.sample(agent),
        )

    async def dispatch(self):
        """Choose specialists and give each one an assignment."""
        team, width = self.s["team"], self.s["width"]
        if team:
            # A hand-picked team keeps its members. Odin only writes assignments.
            pool, request = team, fill("assign_team")
        else:
            # Echo compares with an earlier mission, so it sits out when there is none.
            idle = {"Odin", "Nemesis"} | (set() if self.s.get("history") else {"Echo"})
            pool = [a for a in self.roles if a not in idle]
            request = fill("assign_auto", width=width)
        plan = await self.ask(
            "Odin",
            "Dispatch",
            fill(
                "assign", request=request, roles=dumps({a: self.roles[a] for a in pool})
            ),
            dumps({a: self.scene["dispatch"].get(a, self.roles[a]) for a in team})
            if team
            else dumps(self.scene["dispatch"]),
        )
        tasks = {
            a: v[:800]
            for a, v in (parse_object(plan) or {}).items()
            if a in pool and isinstance(v, str) and v.strip()
        }
        if team:
            if not tasks:
                self.event("Odin", "Fallback", TEXTS["fallback_team"])
            return {a: tasks.get(a, self.roles[a]) for a in team}
        if len(tasks) < 2:
            self.event("Odin", "Fallback", TEXTS["fallback_auto"])
            tasks = {a: self.roles[a] for a in ("Argus", "Omnis", "Athena")}
        return dict(list(tasks.items())[:width])

    def brief(self, reports, missing):
        """What the reviewer and the writer read: figures, gaps, then reports."""
        text = ""
        if self.computed:
            text += fill("computed", computed=dumps(self.computed))
        if missing:
            text += fill("missing", agents=", ".join(missing))
        return text + dumps(reports)

    async def solo(self):
        actor = self.s["solo"]
        task = fill("solo") + await self.calculate(actor)
        return await self.ask(actor, "Delivery", task, self.final(self.sample(actor)))

    def final(self, script):
        """The demo's last reply, with the simulated odds put in."""
        sim = self.results.get("Simulation")
        if sim and "delivery_simulation" in self.scene:
            script += "\n\n" + self.scene["delivery_simulation"].format(
                probability=f"{sim['probability_at_least_threshold']:.1%}",
                p05=f"{sim['p05']:.0f}",
            )
        return script

    async def network(self):
        mode, team = self.s["mode"], self.s["team"]
        tasks = await self.dispatch()
        results = await asyncio.gather(*(self.worker(a, t) for a, t in tasks.items()))
        reports = {a: clip(r, 5200) for a, r in zip(tasks, results, strict=True) if r}
        missing = [a for a in tasks if a not in reports]
        if not reports:
            raise MissionError(f"No specialist returned a report. {self.reason}.")
        if mode == "Council":
            request = fill("cross_review", reports=dumps(reports))
            replies = await asyncio.gather(
                *(
                    self.ask(a, "Cross-review", request, self.scene["review"])
                    for a in reports
                )
            )
            reports = {
                a: reports[a] + ("\nReview: " + clip(r, 1600) if r else "")
                for a, r in zip(reports, replies, strict=True)
            }
        brief = self.brief(reports, missing)
        critique = await self.ask(
            "Nemesis",
            "Challenge",
            fill("challenge", brief=brief),
            self.sample("Nemesis"),
        )
        if mode == "Adversarial" and critique:
            # A hand-picked team without Athena revises its own plan.
            author = "Athena" if not team or "Athena" in team else next(iter(reports))
            revision = await self.ask(
                author,
                "Revision",
                fill("revision", critique=critique, brief=brief),
                self.scene["revision"],
            )
            if revision:
                brief += "\nRevision: " + revision
        return await self.ask(
            "Odin",
            "Delivery",
            fill("delivery", brief=brief, critique=critique or "Unavailable"),
            self.final(self.sample("Odin")),
        )

    async def run(self):
        answer = await (self.solo() if self.s["mode"] == "Solo" else self.network())
        if not answer:
            raise MissionError(f"Delivery failed. {self.reason}.")
        self.s["answer"] = answer
        self.s["truncated"] = bool(self.s["events"][-1].get("truncated"))
        self.s["status"] = (
            "partial"
            if self.s["truncated"]
            or any(e["status"] == "failed" for e in self.s["events"])
            else "complete"
        )


unwritten = {t["name"] for t in NETWORK["tools"].values()} - set(CALCULATIONS)
if unwritten:
    raise RuntimeError(
        f"web/network.json lists tools without code in engine.py: {', '.join(unwritten)}"
    )
