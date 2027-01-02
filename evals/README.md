# Does a team beat one agent?

A Swarm makes about eight times the calls of one agent. This measures whether that buys better answers.

**No results are published yet.** The harness is tested with a fake provider. Real numbers need a real model and about 1,300 calls.

```sh
export ODIN_MODEL=your-model ODIN_API_KEY=your-key
python evals/run.py --quick     # 5 goals once, about 150 calls
python evals/run.py             # 15 goals, three times each
python evals/score.py           # writes evals/results.md
```

Or open **Actions > Compare one agent with a team** on GitHub, after adding your key as the secret `ODIN_API_KEY`. Set a spending cap with your provider first. If a run stops, start it again and it continues.

## What it compares

| Way | What it is |
| --- | --- |
| Solo | One call |
| Solo, careful | One call, told to weigh costs, evidence and objections and to check its math. The honest rival. |
| Swarm, Council, Adversarial | The modes in the app |

## How it scores

- **Eight goals have a number as the answer.** It is checked in code, and a test works each one out again.
- **Two goals cannot be answered** from the facts given. Saying so scores 1. Inventing a figure scores 0.
- **Five plans have a checklist**, such as noticing that a permit arrives after the event.

No model judges another model. The 95% range comes from resampling goals. When the ranges of a team and one agent overlap, the report says there is no clear winner.

## What to do with the result

If Council or Adversarial does not beat Swarm, remove it. If Swarm does not beat careful Solo, make Solo the default.
