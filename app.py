import asyncio
import csv
import json
import logging
import os
import secrets
import sqlite3
import time
from contextlib import asynccontextmanager, closing, contextmanager
from pathlib import Path
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError
from typing import Literal

import engine
from engine import LABELS, LIMIT, ROLES, Mission, MissionError, profile, route, settle

log = logging.getLogger("odin")
WEB = Path(__file__).parent / "web"
ROOT = Path(os.getenv("ODIN_DATA", "data"))
TOKEN = os.getenv("ODIN_TOKEN", "")
RESTARTED = "Server restarted. Retry this mission."
jobs = {}


@contextmanager
def db():
    """Open the mission store, commit on success and always close it."""
    with closing(sqlite3.connect(ROOT / "missions.db")) as c, c:
        yield c


def save(s):
    with db() as c:
        c.execute(
            "INSERT OR REPLACE INTO runs VALUES(?,?,?,?)",
            (s["id"], s["created"], s["status"], json.dumps(s)),
        )


def read(uid):
    with db() as c:
        row = c.execute("SELECT body FROM runs WHERE id=?", (uid,)).fetchone()
    if not row:
        raise HTTPException(404, "Mission not found")
    return json.loads(row[0])


@asynccontextmanager
async def lifespan(app):
    if not TOKEN and os.getenv("ODIN_LOCAL") != "1":
        raise RuntimeError(
            "Set ODIN_TOKEN or explicitly enable loopback-only ODIN_LOCAL=1"
        )
    ROOT.mkdir(exist_ok=True, parents=True)
    with db() as c:
        c.execute(
            "CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,created REAL,status TEXT,body TEXT)"
        )
        for row in c.execute("SELECT body FROM runs WHERE status='running'").fetchall():
            s = json.loads(row[0])
            settle(s, "interrupted")
            s.update(status="interrupted", error=RESTARTED)
            c.execute(
                "UPDATE runs SET body=?,status='interrupted' WHERE id=?",
                (json.dumps(s), s["id"]),
            )
    app.state.stopping = False
    yield
    app.state.stopping = True
    pending = list(jobs.values())
    for t in pending:
        t.cancel()
    await asyncio.gather(*pending, return_exceptions=True)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def auth(req: Request, call_next):
    path = req.url.path
    if path.startswith("/api/"):
        if TOKEN:
            if not secrets.compare_digest(
                req.headers.get("authorization", "").encode(),
                ("Bearer " + TOKEN).encode(),
            ):
                return JSONResponse({"detail": "Access token required"}, 401)
        elif req.url.hostname not in ("localhost", "127.0.0.1", "::1"):
            return JSONResponse({"detail": "Local only"}, 403)
        if (
            req.method != "GET"
            and req.headers.get("content-type", "").split(";")[0].strip()
            != "application/json"
        ):
            return JSONResponse({"detail": "JSON required"}, 415)
    response = await call_next(req)
    response.headers.update(
        {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
        }
    )
    return response


class Input(BaseModel):
    goal: str = Field(min_length=1, max_length=6000)
    mode: Literal["Solo", "Swarm", "Council", "Adversarial"] = "Swarm"
    solo: str = "Odin"
    width: int = Field(default=4, ge=2, le=8)
    team: list[str] = Field(default_factory=list, max_length=8)
    custom: dict[str, str] = Field(default_factory=dict, max_length=8)
    notes: str = Field(default="", max_length=5000)
    csv: str = Field(default="", max_length=1000000)
    parent: str = ""
    scenario: str = Field(default="", max_length=20)
    seconds: int = Field(default=240, ge=15, le=900)


async def execute(s, seconds):
    try:
        async with asyncio.timeout(seconds):
            await Mission(s, save).run()
    except asyncio.CancelledError:
        if app.state.stopping:
            s.update(status="interrupted", error=RESTARTED)
        else:
            s["status"] = "cancelled"
    except TimeoutError:
        s.update(status="timeout", error="Mission exceeded time limit.")
    except MissionError as e:
        s.update(status="failed", error=str(e))
    except Exception:
        log.exception("Mission %s failed", s["id"])
        s.update(status="failed", error="Mission failed. Check the server log.")
    finally:
        settle(s, s["status"])
        save(s)
        jobs.pop(s["id"], None)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/api/config")
async def config():
    return dict(
        demo=engine.DEMO,
        limit=LIMIT,
        agents=[
            dict(
                name=a, label=l, role=r, model="Sample" if engine.DEMO else route(a)[1]
            )
            for (a, r), l in zip(ROLES.items(), LABELS)
        ],
    )


@app.get("/api/runs")
async def runs():
    with db() as c:
        return [
            dict(id=i, created=t, status=s, goal=g, mode=m)
            for i, t, s, g, m in c.execute(
                "SELECT id,created,status,json_extract(body,'$.goal'),json_extract(body,'$.mode') "
                "FROM runs ORDER BY created DESC LIMIT 100"
            )
        ]


@app.post("/api/runs")
async def start(req: Request):
    data = bytearray()
    async for chunk in req.stream():
        if len(data) + len(chunk) > 1500000:
            raise HTTPException(413, "Upload under 1.5 MB")
        data.extend(chunk)
    try:
        body = Input.model_validate_json(data)
    except ValidationError:
        raise HTTPException(422, "Check goal, roster, attachment size and time limit.")
    allowed = set(ROLES) | set(body.custom)
    if (
        not body.goal.strip()
        or any(
            k in ROLES
            or not k.isalpha()
            or len(k) > 16
            or not v.strip()
            or len(v) > 600
            for k, v in body.custom.items()
        )
        or body.solo not in allowed
        or len(set(body.team)) != len(body.team)
        or set(body.team) - (allowed - {"Odin", "Nemesis"})
        or len(body.team) > body.width
    ):
        raise HTTPException(
            422, "Invalid goal or agent selection. Check team size and unique names."
        )
    if len(jobs) >= 3:
        raise HTTPException(429, "Three missions already active.")
    if engine.DEMO:
        # Scripted reports only fit their own mission, so the preview runs that goal.
        scene = engine.scenario(dict(scenario=body.scenario))
        body.scenario, body.goal = scene["id"], scene["goal"]
        body.csv, body.notes = scene.get("csv", ""), ""
    try:
        stats = (
            await asyncio.to_thread(profile, body.csv.lstrip("\ufeff"))
            if body.csv
            else None
        )
    except (ValueError, csv.Error, OverflowError):
        raise HTTPException(
            422,
            "Invalid CSV. Use 1–40 unique columns and 1–20,000 rectangular data rows.",
        )
    previous = read(body.parent) if body.parent else {}
    if len(jobs) >= 3:
        raise HTTPException(429, "Three missions already active.")
    uid = uuid4().hex
    s = dict(
        **body.model_dump(exclude={"csv"}),
        id=uid,
        created=time.time(),
        profile=stats,
        history={k: previous[k][:6000] for k in ("goal", "answer") if k in previous},
        status="running",
        events=[],
        calls=0,
        tokens=0,
        demo=engine.DEMO,
    )
    save(s)
    jobs[uid] = asyncio.create_task(execute(s, body.seconds))
    return s


@app.get("/api/runs/{uid}")
async def get_run(uid: str):
    return read(uid)


@app.post("/api/runs/{uid}/stop")
async def stop(uid: str):
    task = jobs.get(uid)
    if task:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    return read(uid)


@app.delete("/api/runs/{uid}")
async def delete(uid: str):
    if uid in jobs:
        raise HTTPException(409, "Stop mission before deletion")
    with db() as c:
        c.execute("DELETE FROM runs WHERE id=?", (uid,))
    return {"deleted": uid}


app.mount("/", StaticFiles(directory=WEB, html=True))
