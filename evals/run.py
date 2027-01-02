"""Does a team of agents beat one? Runs the same goals every way and keeps every answer.

    ODIN_MODEL=... ODIN_API_KEY=... python evals/run.py            about 1,300 calls
    ODIN_MODEL=... ODIN_API_KEY=... python evals/run.py --quick    about 150 calls
    python evals/score.py                                          writes results.md

This spends real money with your provider, so set a spending cap there first. It picks
up where it stopped: answers already in evals/answers.jsonl are not bought again.
"""

import argparse
import asyncio
import json
import logging
import sys
import time
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))

import engine  # noqa: E402
from settings import SETTINGS  # noqa: E402

ANSWERS = HERE / "answers.jsonl"
GOALS = json.loads((HERE / "goals.json").read_text("utf-8"))
ENDING = {
    "number": "\n\nEnd with one line in the form ANSWER: number, without units or commas.",
    "unknown": "\n\nEnd with one line in the form ANSWER: your answer.",
    "checklist": "",
}
# One careful agent is the honest rival. Without it, a team can win just by spending more.
CAREFUL = (
    "Before answering, list the facts you were given, work through the costs, the "
    "evidence, the options and the strongest objections, and check every calculation "
    "twice. Then give the final answer."
)
WAYS = {
    "Solo": dict(mode="Solo"),
    "Solo, careful": dict(mode="Solo", instructions=CAREFUL),
    "Swarm": dict(mode="Swarm"),
    "Council": dict(mode="Council"),
    "Adversarial": dict(mode="Adversarial"),
}


def attachment(goal):
    """A goal's CSV, or the sample file it names."""
    raw = goal.get("csv", "")
    if raw == "repair-orders":
        return engine.SCENARIOS["dataset"]["csv"]
    return raw


async def attempt(goal, way, turn):
    raw = attachment(goal)
    state = dict(
        id=f"{goal['id']}/{way}/{turn}",
        goal=goal["goal"] + ENDING[goal["kind"]],
        mode="Swarm",
        solo="Odin",
        width=4,
        team=[],
        custom={},
        instructions="",
        notes="",
        history={},
        profile=engine.profile(raw) if raw else None,
        events=[],
        calls=0,
        tokens=0,
        status="running",
    )
    state.update(WAYS[way])
    start = time.monotonic()
    try:
        async with asyncio.timeout(900):
            await engine.Mission(state, lambda s: None).run()
    except (engine.MissionError, TimeoutError) as error:
        state.update(status="failed", error=str(error) or "Took over 15 minutes")
    return dict(
        goal=goal["id"],
        way=way,
        turn=turn,
        model=SETTINGS.model,
        status=state["status"],
        answer=state.get("answer", ""),
        error=state.get("error", ""),
        calls=state["calls"],
        tokens=state["tokens"],
        seconds=round(time.monotonic() - start, 1),
    )


async def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--quick", action="store_true", help="5 goals, once each")
    parser.add_argument("--out", type=Path, default=ANSWERS)
    options = parser.parse_args(arguments)
    if SETTINGS.demo:
        sys.exit("Set ODIN_MODEL first. The demo only reads from a script.")
    logging.basicConfig(level=logging.ERROR)
    goals = GOALS[::3] if options.quick else GOALS
    turns = range(1 if options.quick else options.repeats)
    done = set()
    if options.out.exists():
        for line in options.out.read_text("utf-8").splitlines():
            a = json.loads(line)
            if a["model"] == SETTINGS.model and a["status"] != "failed":
                done.add((a["goal"], a["way"], a["turn"]))
    todo = [
        (goal, way, turn)
        for goal in goals
        for turn in turns
        for way in WAYS
        if (goal["id"], way, turn) not in done
    ]
    print(f"{len(todo)} missions to run on {SETTINGS.model}, {len(done)} already done.")
    with options.out.open("a", encoding="utf-8") as out:
        for i, job in enumerate(todo, 1):
            answer = await attempt(*job)
            out.write(json.dumps(answer, ensure_ascii=False) + "\n")
            out.flush()
            print(
                f"{i}/{len(todo)} {answer['goal']}, {answer['way']}: {answer['status']}, "
                f"{answer['calls']} calls, {answer['seconds']} s"
            )


if __name__ == "__main__":
    asyncio.run(main())
