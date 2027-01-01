# Odin Network

**A team of AI agents in one workspace.** You give Odin a goal. He splits it up, specialists work on it in parallel, Nemesis attacks their conclusions, and Odin delivers one report. You watch it happen on a live map.

<a href="https://twheeler1442.github.io/odin-network-/"><img src="docs/open-site.png" alt="Open Odin Network" width="300"></a>

Runs in your browser on a phone or computer. Nothing to install, no account. It opens on a scripted demo, and you can connect your own model to run real goals.

![A mission running: agents light up on the map, then the report, the simulation chart and the timeline appear](docs/demo.webp)

[What it does](#what-it-does) · [Run it](#run-it) · [Use a real model](#use-a-real-model) · [Build agents](#build-your-own-agents) · [How it works](#how-it-works) · [Deploy](#deploy) · [Privacy and limits](#privacy-and-limits) · [Troubleshooting](#troubleshooting)

## What it does

- **Splits the work.** Odin picks two to eight specialists, or briefs the team you choose by hand.
- **Works in parallel.** The timeline shows who worked when and how much time that saved.
- **Argues with itself.** Nemesis reviews every report before the final answer. Council and Adversarial modes add another round.
- **Takes your own agents.** Build one from a template in the app, then launch it alone or on a team.
- **Does real math.** Omnis runs 10,000 seeded simulation trials and charts the odds. Your CSV is summarized by code, not by a model.
- **Keeps a record.** Every step is saved and readable. Follow up on a result, export it, or copy it out.

![Phone view: the map while agents work, the report, the simulation chart and the timeline](docs/phone.webp)

### The agents

| Agent | Job | Agent | Job |
| --- | --- | --- | --- |
| **Odin** | Assigns work, writes the final report | **Midas** | Costs and break-even |
| **Argus** | Separates facts from assumptions | **Athena** | Options and sequence |
| **Omnis** | Statistics and simulation | **Echo** | Compares with earlier missions |
| **Apollo** | Software design and code | **Nemesis** | Challenges everyone else |
| **Daedalus** | Engineering limits | **[Yours](#build-your-own-agents)** | Up to eight that you build |

### The modes

| Mode | What happens | Model calls, usually |
| --- | --- | --- |
| **Solo** | One agent answers | 1 |
| **Swarm** | Assign, work in parallel, challenge, deliver | 7 or 8 |
| **Council** | Swarm, plus specialists review each other | 11 or 12 |
| **Adversarial** | Swarm, plus Athena reworks the plan after the challenge | 8 or 9 |

## Run it

| | Best for | What you need |
| --- | --- | --- |
| **[In your browser](https://twheeler1442.github.io/odin-network-/)** | Trying it, or using it with your own key | Nothing |
| **[On your computer](#on-your-computer)** | Private use, local models, saved history | Python 3.11+ |
| **[With Docker](#with-docker)** | A server that stays up | Docker |
| **[On Render](#deploy)** | A hosted private workspace | A Render account |

### On your computer

**1. Get the code.** Use Git, or press **Code > Download ZIP** on this page and unzip it.

```sh
git clone https://github.com/Twheeler1442/odin-network-.git
cd odin-network-
```

**2. Start it.** The first start takes about a minute to set itself up.

```sh
python3 start.py     # Mac or Linux
py start.py          # Windows
```

**3. Use it.** Your browser opens the workspace by itself. Press **Run demo**. The report opens when the agents finish.

**4. Stop it.** Press `Ctrl+C` in the terminal. Your missions are kept in the `data` folder.

`start.py` makes a private `.venv` folder, installs the four packages in `requirements.txt`, finds a free port and opens the page. Add `--port 9000` to choose the port or `--no-browser` to skip opening it.

<details>
<summary>Prefer to do each step yourself?</summary>

```sh
python3 -m venv .venv
. .venv/bin/activate          # Windows: .venv\Scripts\activate
python -m pip install -r requirements.txt
ODIN_LOCAL=1 python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

In Windows PowerShell, set the variable first with `$env:ODIN_LOCAL=1`. Local mode has no sign-in, so keep it on `127.0.0.1`.

</details>

### With Docker

```sh
cp .env.example .env
python3 -c "import secrets; print(secrets.token_urlsafe(32))"
```

Put the printed value in `.env` as `ODIN_TOKEN`, then:

```sh
docker compose up --build -d
```

Open [127.0.0.1:8000](http://127.0.0.1:8000) and sign in with that token. `docker compose down` stops it and keeps your history.

## Use a real model

The demo reads from a script. To run your own goals, connect any provider with a **Chat Completions** API.

### In the browser version

Press **Connect a model**, pick a provider, and enter a model ID and API key. It sends one small request to check them. The key stays in that tab, goes only to the address you entered, and is forgotten when the tab closes.

The provider has to accept requests from web pages. OpenRouter does. OpenAI has turned them away at times, and the connection test tells you if that happens. Odin on your own computer works with either.

For Ollama, start it with `OLLAMA_ORIGINS=https://twheeler1442.github.io`. Chrome may ask to reach your local network. Safari blocks it, so run Odin on your computer there.

### On your own server

Copy `.env.example` to `.env` and fill it in. Restart after any change.

| Setting | What it does | Default |
| --- | --- | --- |
| `ODIN_MODEL` | Model ID for every agent. Blank means demo mode. | blank |
| `ODIN_API_KEY` | Your provider's key. It never reaches the browser. | blank |
| `ODIN_URL` | API address, including `/v1` if it has one | `https://api.openai.com/v1` |
| `ODIN_TOKEN` | Password for the workspace. Required unless you run it locally. | blank |
| `ODIN_MAX_TOKENS` | Longest reply. Reasoning models get four times this, because hidden reasoning counts toward it. | `1600` |
| `ODIN_CALL_LIMIT` | Most model requests per mission, retries included | `24` |
| `ODIN_CONCURRENCY` | Most requests at the same time | `4` |
| `ODIN_ROUTES` | Different models for different agents | none |

<details>
<summary>Give agents different models</summary>

```dotenv
ODIN_ROUTES='{"Omnis":{"model":"math-model"},"Apollo":{"url":"http://127.0.0.1:11434/v1","model":"code-model"},"Nemesis":{"url":"https://gateway.example/v1","model":"review-model","key_env":"REVIEW_KEY"}}'
```

An agent with its own `url` uses the key named in its `key_env`, or no key. Your main key is never sent to another address. Inside Docker, `127.0.0.1` means the container, so use an address it can reach.

</details>

## Build your own agents

An agent is a name and a set of instructions. You need no code to build one.

![Phone view: the agent builder with templates, a finished agent's card, choosing its team, and the agent on the map](docs/build-agent.webp)

**Build it**

1. Open **Agents** and press **Build an agent**.
2. Press a template (Customer, Security, Editor or Planner) or start blank.
3. Name it and write its instructions: what to look at, what to return, what to avoid.
4. Press **Build agent**.

**Launch it**

1. On its card, press **Launch alone** to test it, or **Add to a team** to put it beside other specialists.
2. Type a goal and press **Launch mission**.
3. Tap your agent on the map to read what it wrote.

On **Auto team**, Odin can also pick your agent by himself when it suits the goal. Your agents are saved in your browser.

**Go further** with the [build and launch guide](docs/build-agents.md):

| Goal | What you change |
| --- | --- |
| [Write instructions that work](docs/build-agents.md#2-write-instructions-that-work) | Weak and strong examples |
| [Keep an agent for good](docs/build-agents.md#3-make-it-permanent) | One entry in `web/network.json` |
| [Give it its own model](docs/build-agents.md#4-give-it-its-own-model) | One line in `.env` |
| [Give it a calculator or other tool](docs/build-agents.md#5-give-it-a-tool) | About 15 lines of Python |
| [Launch from a script](docs/build-agents.md#6-launch-from-a-script) | One `curl` request |

## How it works

```mermaid
flowchart LR
  G([Your goal]) --> O[Odin assigns]
  O --> A[Argus] & M[Midas] & T[Athena]
  O --> S[Omnis] --> X[[10,000 trials]] --> S2[Omnis reports]
  A & M & T & S2 --> N[Nemesis challenges]
  N --> R([Odin's report])
```

| File | Role |
| --- | --- |
| [`engine.py`](engine.py) | Runs a mission: assignment, parallel work, challenge, retries, call limits, simulation |
| [`app.py`](app.py) | Web server, sign-in, validation, SQLite storage |
| [`web/engine.js`](web/engine.js) | The same engine for the browser version |
| [`web/local.js`](web/local.js) | Stands in for the server on a static site |
| [`web/app.js`](web/app.js), [`web/view.js`](web/view.js) | Interface, safe Markdown, charts |
| [`web/network.json`](web/network.json) | The roster and demo missions, shared by both versions |
| [`start.py`](start.py) | One-command setup |

The two engines cannot drift apart unnoticed. A test runs both on the same missions and compares every step, prompt, statistic and simulated trial.

**What holds it together when things go wrong**

- Rate limits and short outages are retried twice, with a pause. A rejected key is not.
- If one specialist fails, the mission carries on and is marked partial.
- Every mission has a time limit (240 seconds by default) and a hard cap on requests.
- A dropped connection reconnects by itself.

## Deploy

### The website (GitHub Pages)

The button at the top works once Pages is on. Do this once per repository or fork:

1. Open **Settings > Pages**.
2. Under **Source**, choose **Deploy from a branch**.
3. Pick **main** and **/ (root)**, then **Save**. It is live in a minute or two and updates on every push.

### A private server (Render)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Twheeler1442/odin-network-)

The [blueprint](render.yaml) asks for a paid service and a 1 GB disk, so check the price first. Enter your model settings, then copy the generated `ODIN_TOKEN` from the service's environment page and sign in with it.

On any other container host, build the `Dockerfile`, set the same variables and mount storage at `/data` for user 10001. Serve it over HTTPS and check `GET /health`. Run **one process and one replica**, because running missions live in memory.

## Privacy and limits

| | Browser version | Your own server |
| --- | --- | --- |
| **Missions are kept in** | That browser only | SQLite in `data/`, not encrypted |
| **API key is kept in** | That tab only | The server's environment |
| **Who can see missions** | Anyone using that browser | Anyone with the workspace token |
| **Erase** | Settings > Erase everything here | Delete missions in the app, or the `data` folder |

- Goals, notes, CSV summaries and earlier answers go to the model provider you choose. CSV rows never do, but column names, totals and common values can still be sensitive.
- The workspace is shared and trusted. Anyone with the token can read and delete every mission and spend your credits.
- Files can be up to 1 MB: CSV with 20,000 rows and 40 columns, or text within 5,000 characters.
- The call limit is not a dollar limit. Set a spending cap with your provider. Requests already sent may still be billed after you stop a mission.
- Agents cannot browse the web, run code, publish or buy anything. Reports can be wrong, and a second agent checking them does not guarantee accuracy.

## Troubleshooting

| You see | Do this |
| --- | --- |
| `python3: command not found` | Install Python from [python.org](https://www.python.org/downloads/). On Windows use `py`. |
| "Access token required" | Enter the `ODIN_TOKEN` from `.env`, not your provider's key. |
| "Provider rejected the API key" | Check the key and that it belongs to the address in `ODIN_URL`. |
| "Model or endpoint not found" | Copy the model ID exactly. Most addresses end in `/v1`. |
| "Could not reach the provider" in the browser version | The provider may not accept requests from web pages. Run Odin on your computer instead. |
| "The reply hit the token limit" | Raise `ODIN_MAX_TOKENS`. |
| "Provider rate limit or quota reached" | Wait, lower `ODIN_CONCURRENCY`, or check your plan. |
| The Open button shows a 404 | Turn on [GitHub Pages](#the-website-github-pages). |

## Tests

```sh
python -m unittest discover -s tests
node --test tests/view.test.mjs tests/local.test.mjs
```

They use a throwaway database and a fake provider, so they cost nothing. The comparison between the two engines needs Node.js 20 or newer and is skipped without it. There is no build step.
