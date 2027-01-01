# Odin Network

Run a team of specialist agents from a single workspace. Odin assigns the work, specialists analyze it in parallel, Nemesis challenges their conclusions, and Odin delivers a consolidated report. Watch the agent map, open each contribution, and follow up using a previous result.

[Deploy on Render](https://render.com/deploy?repo=https://github.com/Twheeler1442/odin-network-) · [Deployment configuration](render.yaml) · [Orchestrator](engine.py)

![Odin Network workspace running a scripted preview](docs/workspace.webp)

## Try it locally

Use Python 3.12 on macOS or Linux. No paid credentials are needed for the scripted preview.

```sh
git clone https://github.com/Twheeler1442/odin-network-.git
cd odin-network-
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
ODIN_LOCAL=1 python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

Open [localhost:8000](http://127.0.0.1:8000), select **Run preview**, then open **Output**. The preview runs a fixed pilot scenario with scripted reports. Omnis computes the simulated demand locally. The model call count stays at zero. Keep local mode on loopback only.

## Run with live models

Use a Chat Completions compatible endpoint supporting system messages, max_tokens and text responses. Set the default model to an ID available in your account. Configure secrets on the server only.

```sh
cp .env.example .env
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

Put the generated value in ODIN_TOKEN. Fill in ODIN_MODEL and ODIN_API_KEY in .env. Set ODIN_URL to the API base including /v1 if needed. The app appends /chat/completions. A blank default model selects preview mode unless Odin has its own model override. For keyless local inference, supply a model ID and the local server's reachable base URL.

```sh
docker compose up --build -d
docker compose logs -f odin
```

Open [the workspace](http://127.0.0.1:8000) and enter ODIN_TOKEN. That is the private workspace token, separate from your model provider's key. Compose loads .env. With plain Uvicorn use exported environment variables or install python-dotenv and pass --env-file .env. Restart after configuration changes.

### Route agents to different providers

Optional .env example with a local model server on the same host as a native Python process.

```dotenv
ODIN_ROUTES='{"Omnis":{"model":"math-model"},"Apollo":{"url":"http://127.0.0.1:11434/v1","model":"code-model"},"Nemesis":{"url":"https://gateway.example/v1","model":"review-model","key_env":"REVIEW_KEY"}}'
```

Replace example IDs and URLs. Override URLs use their own key_env or no authorization header. In containers use a reachable service address. Providers with different APIs need a compatible gateway. The connected indicator reflects configuration. Use Solo to verify credentials before starting a larger mission.

## Deployment

The Render blueprint requests a paid service and a 1 GB disk. Review the host's charges before creating it. Supply the requested model settings, then retrieve the generated ODIN_TOKEN from the private service environment and use it to sign in. For preview only, omit both model variables from the service configuration. For another container host build the Dockerfile, configure the same environment and mount writable storage at /data for UID 10001. Serve behind HTTPS and limit access at the proxy. Use GET /health for readiness.

Run **one process and one replica**. SQLite stores mission state and results. Background tasks live in the server process. Restarts mark unfinished jobs interrupted. Back up the data volume before migration. Compose binds to loopback. To stop without deleting history use `docker compose down`.

## Operate the network

| Mode | Sequence |
| --- | --- |
| Solo | One chosen agent answers directly |
| Swarm | Dispatch, parallel contributions, challenge, synthesis |
| Council | Swarm with a peer review round before the challenge |
| Adversarial | Swarm with an additional revision from Athena after the challenge |

- **Roster** includes Odin, Argus, Omnis, Apollo, Daedalus, Midas, Athena, Echo and Nemesis. Click a node to inspect its work or assign a solo mission. Create up to eight custom specialists per tab. Saved runs retain their roster.
- **Teams** can use automatic dispatch or manual selection. The default specialist ceiling is four. Invalid automatic assignments fall back to a fixed team. Settings control the time limit and standing context.
- **Data** accepts one UTF-8 CSV up to 1 MB, 20,000 rows and 40 columns, or Markdown/text within the 5,000-character combined notes limit. CSV summaries include missing counts, distinct counts, numeric statistics or frequent values. Raw rows are discarded after profiling. Column names and aggregate values may contain sensitive data.
- **Simulation** lets Omnis request 10,000 seeded triangular trials for one bounded uncertain quantity during team analysis. Supply a minimum, most likely value, maximum and target. Inspect the inputs before relying on the result.
- **History** displays the latest 100 runs. Follow up attaches the previous goal and up to 6,000 characters of the previous answer. Reattach files when necessary. Starting a new mission leaves previous jobs running. Stop them explicitly from History.
- **Output** exports Markdown and individual fenced code blocks. Inspect generated files before use. The app does not execute model-generated code, browse the web, publish work or make purchases.
- **Telemetry** reports task duration, calls and provider-reported tokens. Defaults are three active missions, four concurrent provider requests, 24 calls per mission and a 240-second deadline. ODIN_CALL_LIMIT and ODIN_CONCURRENCY control server limits. These are not dollar caps. Set spending controls with your provider. Requests already sent may still bill after cancellation.

## Trust boundary

This is a single trusted workspace. Anyone with the workspace token can view and delete all runs and spend provider credits. The browser stores that token in session storage. Use a private deployment, restrict network access and rotate credentials if exposed. Model inputs can include project notes, summaries, prior answers and other agents' contributions. SQLite is plaintext on disk. Deleting a mission does not remove copies already included in follow-ups, backups or provider records. Never put secrets into prompts. Provider output is untrusted and independent review does not guarantee accuracy.

## Verification

```sh
python -m unittest discover -s tests -v
node --check web/app.js
```

The suite uses isolated databases and simulated provider responses. It checks access, data validation, concurrent dispatch, review, follow-ups, cancellation, budgets, preview and tool behavior. The front end is static and requires no Node build step. GitHub Pages alone cannot host the Python orchestrator.
