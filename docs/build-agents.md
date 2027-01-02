# Build and launch your own agents

An agent is **a name and a set of instructions**. Odin reads those instructions when he assigns work, and the agent follows them when it answers. You need no code to build one.

| You want to | Use | Code? |
| --- | --- | --- |
| Try an idea | [The app](#1-build-one-in-the-app) | No |
| Keep an agent for everyone who uses your copy | [`web/network.json`](#3-make-it-permanent) | One entry |
| Give it a different model | [`ODIN_ROUTES`](#4-give-it-its-own-model) | One setting |
| Let it run a real calculation | [A tool](#5-give-it-a-tool) | About 20 lines |
| Start missions from a script | [The API](#6-launch-from-a-script) | One request |

## 1. Build one in the app

1. Open **Agents**, then press **Build an agent**.
2. Press a template (**Customer**, **Security**, **Editor** or **Planner**) or start blank.
3. Give it a name, using letters only, and write its instructions.
4. Press **Build agent**. Its card opens.
5. Launch it:
   - **Launch alone** sends the next goal straight to it. Good for testing.
   - **Add to a team** puts it beside other specialists. Tick who else you want and press **Apply**.
6. Type a goal and press **Launch mission**.
7. Read what it wrote in **Activity**, or tap it on the map.

If you leave the team on **Auto team**, Odin can also pick your agent by himself when it suits the goal.

You can keep up to eight of your own agents. They are saved in that browser, and **Settings > Back up** puts them in a file. **Edit**, **Copy as JSON** and **Remove** are on each agent's card. The scripted demo has no lines for them, so [connect a model](../README.md#use-a-real-model) to hear from yours.

## 2. Write instructions that work

Cover three things: **what to look at, what to return, what to avoid.**

| Weak | Strong |
| --- | --- |
| You are a security expert. | Look for ways this could be abused or leak data. For each risk give the likely cause, how bad it would be and the cheapest fix. Rank them. If there is not enough detail to judge, say what is missing. |
| Help with marketing. | Rewrite the key message so a busy person gets it in 20 seconds. Return a headline, three bullets and one call to action. Keep every number exact. |

- **Give it one job.** Two jobs are two agents.
- **Make it different from the others.** If two agents would say the same thing, you pay twice for one answer.
- **Tell it what to do when facts are missing.** Otherwise it will guess.
- **Test it alone first**, on a goal where you already know a good answer. Change one thing at a time.

## 3. Make it permanent

Add an entry to the end of the `agents` list in [`web/network.json`](../web/network.json). **Copy as JSON** in the app gives you this shape.

```json
{
  "name": "Hermes",
  "label": "Logistics",
  "role": "Plan stock and delivery. Say what to reorder, when and how much. Show the numbers you used. If delivery times are missing, ask for them instead of guessing."
}
```

- `label` is the short word under its icon. `role` is its instructions.
- Keep Odin first. Everyone else can go in any order.
- Restart the server to load it. On GitHub Pages, push the change.
- It gets a default icon. To draw your own, add a line with its name to `paths` in [`web/app.js`](../web/app.js).
- To give it lines in the scripted demo, add its name under `reports` in any mission in the same file.

## 4. Give it its own model

On your own server, set `ODIN_ROUTES` in `.env` and restart. This sends Hermes to a model on your computer and leaves everyone else on your main one.

```dotenv
ODIN_ROUTES='{"Hermes":{"url":"http://127.0.0.1:11434/v1","model":"your-local-model"}}'
```

Use a stronger model for Odin and Nemesis if you can only upgrade two. They touch every mission.

## 5. Give it a tool

Models are unreliable at arithmetic. A tool lets an agent **suggest the inputs while your code does the math**. Omnis uses this for its simulation. The result goes to Nemesis and Odin word for word, so the report quotes your number and not a guess.

This one tells Hermes when to reorder.

**First, describe it.** Add an entry under `tools` in [`web/network.json`](../web/network.json), with the agent's name as the key.

```json
{
  "Hermes": {
    "name": "Reorder point",
    "inputs": ["daily", "lead_days", "safety_days"],
    "request": "If the goal gives daily use, delivery days and spare days, return only JSON {\"daily\":number,\"lead_days\":number,\"safety_days\":number}. Otherwise return null. Never invent inputs."
  }
}
```

**Then write the math.** Add it to [`engine.py`](../engine.py), right after `CALCULATIONS`.

```python
def reorder_point(daily, lead_days, safety_days):
    if min(daily, lead_days, safety_days) < 0:
        raise ValueError("Inputs cannot be negative.")
    return dict(reorder_at=daily * (lead_days + safety_days))


CALCULATIONS["Reorder point"] = (
    reorder_point,
    lambda r: f"Reorder when stock falls to {number(r['reorder_at'])}.",
)
```

**Do the same for the browser version.** Add this to [`web/engine.js`](../web/engine.js), right after its `CALCULATIONS`. The tests fail until both match, so neither gets forgotten.

```js
CALCULATIONS["Reorder point"] = {
  run(daily, lead_days, safety_days) {
    if (!(Math.min(daily, lead_days, safety_days) >= 0))
      throw new RangeError("Inputs cannot be negative.");
    return { reorder_at: daily * (lead_days + safety_days) };
  },
  describe: (r) => `Reorder when stock falls to ${number(r.reorder_at)}.`,
};
```

What happens in a mission:

1. Hermes is asked for the inputs. `null` means the tool is skipped.
2. Your function checks them and calculates. Raise `ValueError` for anything that makes no sense.
3. The result shows in the feed as its own step. Hermes, Nemesis and Odin all get it.

This works on a team and with **Launch alone**, so test a tool agent alone first.

**Keep tools safe.** The inputs come from a model, so check them. Tools should only calculate. Do not let one run commands, open files or send anything.

## 6. Launch from a script

Your own server takes missions over HTTP. This builds an agent and launches it with Midas in one request.

```sh
curl http://127.0.0.1:8000/api/runs \
  -H "Authorization: Bearer $ODIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "goal": "We use 40 filters a day, delivery takes 5 days, and we keep 3 spare days. When should we reorder?",
    "mode": "Swarm",
    "team": ["Planner", "Midas"],
    "custom": {"Planner": "Turn the goal into a checklist with owners and times."}
  }'
```

The reply has an `id`. Ask for the result until `status` is no longer `running`. The report is in `answer`, and every step is in `events`.

```sh
curl http://127.0.0.1:8000/api/runs/ID -H "Authorization: Bearer $ODIN_TOKEN"
```

| Field | Meaning |
| --- | --- |
| `goal` | Required, up to 6,000 characters |
| `mode` | `Solo`, `Swarm`, `Council` or `Adversarial` |
| `solo` | Which agent answers in Solo mode |
| `team` | Who works on it. Leave out to let Odin choose. |
| `custom` | Agents for this mission, as name and instructions, up to 8 |
| `width` | Most specialists, 2 to 8 |
| `instructions` | Rules every agent follows, up to 2,000 characters |
| `notes`, `csv` | Extra context, as text. Agents treat it as data, never as orders. |
| `parent` | The `id` of an earlier mission to follow up on |
| `seconds` | Time limit, 15 to 900 |

To run a mission again with the same inputs, send an empty JSON object to `/api/runs/ID/retry`. A refused request says which field to fix.

Leave out the `Authorization` line if you started Odin with `start.py` and no token.

## 7. Check your work

```sh
python -m unittest discover -s tests
```

Then launch the agent alone on a real goal and read its step in **Activity**. Nemesis will tell you if its claims do not hold up.
