"""Score the answers from run.py and write results.md.

Numbers are checked in code. Checklists count how many required points an answer
covers. Nothing here asks a model for its opinion, so a score can always be explained.
"""

import argparse
import json
import random
import re
import statistics
import sys
from pathlib import Path

HERE = Path(__file__).parent
GOALS = {g["id"]: g for g in json.loads((HERE / "goals.json").read_text("utf-8"))}


def final(answer):
    """The text after the last ANSWER: line."""
    found = re.findall(r"(?im)^[\s*_#>-]*answer[*_]*\s*:[*_\s]*(.+)$", answer)
    return found[-1].strip().strip("*_`. ") if found else ""


def score(goal, answer):
    """From 0 to 1. A missing answer scores 0."""
    if goal["kind"] == "checklist":
        met = [
            any(re.search(p, answer, re.I) for p in patterns)
            for patterns in goal["must"].values()
        ]
        return sum(met) / len(met)
    given = final(answer)
    if goal["kind"] == "unknown":
        return float(bool(re.match(r"unknown|cannot|can't|not ", given, re.I)))
    number = re.search(r"-?\d[\d,]*\.?\d*", given)
    if not number:
        return 0.0
    return float(
        abs(float(number[0].replace(",", "")) - goal["answer"]) <= goal["within"] + 1e-9
    )


def spread(values, rounds=2000):
    """A 95% range for the mean, by resampling whole goals."""
    rng = random.Random(42)
    means = sorted(
        statistics.fmean(rng.choices(values, k=len(values))) for _ in range(rounds)
    )
    return means[int(rounds * 0.025)], means[int(rounds * 0.975)]


def table(answers):
    """One row per way of working, best score first."""
    rows = []
    for way in dict.fromkeys(a["way"] for a in answers):
        mine = [a for a in answers if a["way"] == way]
        by_goal = {}
        for a in mine:
            by_goal.setdefault(a["goal"], []).append(
                score(GOALS[a["goal"]], a["answer"])
            )
        per_goal = [statistics.fmean(v) for v in by_goal.values()]
        low, high = spread(per_goal)
        rows.append(
            dict(
                way=way,
                score=statistics.fmean(per_goal),
                low=low,
                high=high,
                calls=statistics.fmean(a["calls"] for a in mine),
                tokens=statistics.fmean(a["tokens"] for a in mine),
                seconds=statistics.median(a["seconds"] for a in mine),
                failed=sum(not a["answer"] for a in mine),
                missions=len(mine),
            )
        )
    return sorted(rows, key=lambda r: -r["score"])


def verdict(rows):
    """Say only what the ranges support."""
    solo = max(
        (r for r in rows if r["way"].startswith("Solo")), key=lambda r: r["score"]
    )
    teams = [r for r in rows if not r["way"].startswith("Solo")]
    if not teams:
        return "No team results yet."
    best = max(teams, key=lambda r: r["score"])
    cost = best["tokens"] / solo["tokens"] if solo["tokens"] else 0
    price = f" It used {cost:.1f} times the tokens." if cost else ""
    if best["low"] > solo["high"]:
        return f"{best['way']} beats one agent on these goals.{price}"
    if solo["low"] > best["high"]:
        return f"One agent ({solo['way']}) beats every team on these goals."
    return (
        f"No clear winner: the ranges of {best['way']} and {solo['way']} overlap.{price} "
        "On this evidence one agent is the better value."
    )


def report(answers):
    rows = table(answers)
    models = ", ".join(sorted({a["model"] for a in answers}))
    goals = len({a["goal"] for a in answers})
    lines = [
        "# Does a team beat one agent?",
        "",
        f"Model: {models}. {goals} goals, {len(answers)} missions.",
        "",
        f"**{verdict(rows)}**",
        "",
        "| Way | Score | 95% range | Calls | Tokens | Seconds | No answer |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in rows:
        lines.append(
            f"| {r['way']} | {r['score']:.0%} | {r['low']:.0%} to {r['high']:.0%} | "
            f"{r['calls']:.1f} | {r['tokens']:,.0f} | {r['seconds']:.0f} | "
            f"{r['failed']} of {r['missions']} |"
        )
    lines += [
        "",
        "## By goal",
        "",
        "| Goal | " + " | ".join(r["way"] for r in rows) + " |",
    ]
    lines.append("| --- |" + " ---: |" * len(rows))
    for goal in dict.fromkeys(a["goal"] for a in answers):
        cells = []
        for r in rows:
            found = [
                score(GOALS[goal], a["answer"])
                for a in answers
                if a["goal"] == goal and a["way"] == r["way"]
            ]
            cells.append(f"{statistics.fmean(found):.0%}" if found else "")
        lines.append(f"| {goal} | " + " | ".join(cells) + " |")
    return "\n".join(lines) + "\n"


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--answers", type=Path, default=HERE / "answers.jsonl")
    parser.add_argument("--out", type=Path, default=HERE / "results.md")
    options = parser.parse_args(arguments)
    if not options.answers.exists():
        sys.exit("No answers yet. Run evals/run.py first.")
    newest = {}
    for line in options.answers.read_text("utf-8").splitlines():
        a = json.loads(line)
        newest[a["model"], a["goal"], a["way"], a["turn"]] = a
    text = report(list(newest.values()))
    options.out.write_text(text, "utf-8")
    print(text)


if __name__ == "__main__":
    main()
