"""Web server: sign-in, validation, storage and the mission API."""

import asyncio
import hashlib
import json
import logging
import re
import secrets
import sqlite3
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from uuid import uuid4

import httpx
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, ValidationError

import engine
from engine import Mission, MissionError, profile, route, salvage, settle
from settings import NETWORK, SETTINGS, VERSION
from store import Store

logging.basicConfig(format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("odin")

WEB = Path(__file__).parent / "web"
PROBLEMS = NETWORK["problems"]
ROSTER = {a["name"].lower(): a["name"] for a in NETWORK["agents"]}
RESTARTED = "The server restarted. Press Retry to run this mission again."
HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=()",
    "Strict-Transport-Security": "max-age=31536000",
    "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; "
    "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
}
TRIES, WINDOW = 10, 60  # wrong tokens allowed per address, per this many seconds


class Missions:
    """Running missions in memory, and the newest state of each until it is stored.

    The store can be slow, locked or full. Missions never wait for it: states queue
    here, one writer saves them, and a failed write is tried again until it works.
    """

    def __init__(self):
        self.store = Store(SETTINGS.data)
        self.jobs, self.waiting = {}, {}
        self.stopping, self.health = False, (0, None)
        self.wake, self.lock = asyncio.Event(), asyncio.Lock()

    def save(self, s):
        s["version"] = s.get("version", 0) + 1
        self.waiting[s["id"]] = s["version"], s["created"], s["status"], json.dumps(s)
        self.wake.set()

    async def flush(self):
        async with self.lock:
            batch = dict(self.waiting)
            rows = [(uid, *entry[1:]) for uid, entry in batch.items()]
            if rows:
                await asyncio.to_thread(self.store.save, rows)
            for uid, entry in batch.items():
                if self.waiting.get(uid) is entry:
                    del self.waiting[uid]

    async def write(self):
        while True:
            await self.wake.wait()
            self.wake.clear()
            try:
                await self.flush()
            except sqlite3.Error as error:
                log.error("Could not save %s missions: %s", len(self.waiting), error)
                await asyncio.sleep(2)
                self.wake.set()

    async def read(self, uid):
        """A mission as JSON text. Unsaved states are newer than stored ones."""
        entry = self.waiting.get(uid)
        body = entry[3] if entry else await asyncio.to_thread(self.store.read, uid)
        if not body:
            raise HTTPException(404, "Mission not found")
        return body

    async def page(self, search, before):
        rows = {
            r["id"]: r for r in await asyncio.to_thread(self.store.page, search, before)
        }
        for uid, (_, created, _, body) in self.waiting.items():
            s = json.loads(body)
            if search.lower() in s["goal"].lower() and (not before or created < before):
                rows[uid] = {
                    k: s.get(k)
                    for k in ("id", "created", "status", "goal", "mode", "by")
                }
        return sorted(rows.values(), key=lambda r: -r["created"])[:100]

    async def delete(self, uid):
        async with self.lock:
            waiting = self.waiting.pop(uid, None)
            return await asyncio.to_thread(self.store.delete, uid) or bool(waiting)

    async def check(self):
        """The store's problem, or None. Checked at most every five seconds."""
        if time.monotonic() - self.health[0] > 5:
            try:
                await asyncio.to_thread(self.store.check)
                problem = None
            except (sqlite3.Error, OSError) as error:
                problem = str(error)
                log.error("The mission store is not writable: %s", error)
            self.health = time.monotonic(), problem
        return self.health[1]

    async def execute(self, s):
        try:
            async with asyncio.timeout(s["seconds"]):
                await Mission(s, self.save).run()
        except asyncio.CancelledError:
            if self.stopping:
                s.update(status="interrupted", error=RESTARTED)
            else:
                s["status"] = "cancelled"
        except TimeoutError:
            s.update(status="timeout", error="Mission exceeded its time limit.")
        except MissionError as e:
            s.update(status="failed", error=str(e))
        except Exception:
            log.exception("Mission %s failed", s["id"])
            s.update(status="failed", error="Mission failed. Check the server log.")
        finally:
            self.jobs.pop(s["id"], None)
            settle(s, s["status"])
            salvage(s)
            self.save(s)

    def launch(self, s):
        """Start a mission. The caller has checked its fields."""
        if len(self.jobs) >= SETTINGS.missions:
            raise HTTPException(
                429, f"{SETTINGS.missions} missions are already running. Wait for one."
            )
        s.update(
            id=uuid4().hex,
            created=time.time(),
            status="running",
            events=[],
            calls=0,
            tokens=0,
            demo=SETTINGS.demo,
        )
        self.save(s)
        task = self.jobs[s["id"]] = asyncio.create_task(self.execute(s))
        # Covers a task that is cancelled before it starts.
        task.add_done_callback(lambda _: self.jobs.pop(s["id"], None))
        return s


@asynccontextmanager
async def lifespan(app):
    if not SETTINGS.people and not SETTINGS.local:
        raise RuntimeError(
            "Set ODIN_TOKEN, or ODIN_LOCAL=1 for private use on this computer only."
        )
    missions = app.state.missions = Missions()
    missions.store.open()
    for s in missions.store.unfinished():
        settle(s, "interrupted")
        s.update(status="interrupted", error=RESTARTED)
        salvage(s)
        missions.save(s)
    writer = asyncio.create_task(missions.write())
    async with httpx.AsyncClient(timeout=engine.PATIENCE) as engine.CLIENT:
        yield
        missions.stopping = True
        pending = list(missions.jobs.values())
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
    engine.CLIENT = None
    writer.cancel()
    try:
        await missions.flush()
    except sqlite3.Error as error:
        log.error("Could not save the last missions: %s", error)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
failures = defaultdict(deque)


def refuse(req):
    """Why an API request is turned away, or None. Sets req.state.person."""
    req.state.person = ""
    if SETTINGS.people:
        given = req.headers.get("authorization", "").encode()
        found = [
            name
            for token, name in SETTINGS.people.items()
            if secrets.compare_digest(given, f"Bearer {token}".encode())
        ]
        if not found:
            return wrong_token(req)
        req.state.person = found[0]
    elif req.url.hostname not in ("localhost", "127.0.0.1", "::1"):
        return JSONResponse({"detail": "Local only"}, 403)
    kind = req.headers.get("content-type", "").split(";")[0].strip()
    if req.method != "GET" and kind != "application/json":
        # Other sites can send forms and text without asking. They cannot send JSON.
        return JSONResponse({"detail": "JSON required"}, 415)
    return None


def wrong_token(req):
    """Log a failed sign-in and slow down guessing. A right token is never blocked."""
    if not req.headers.get("authorization", "").removeprefix("Bearer").strip():
        return JSONResponse({"detail": "Access token required"}, 401)
    address = req.client.host if req.client else "unknown"
    now, recent = time.monotonic(), failures[address]
    while recent and now - recent[0] > WINDOW:
        recent.popleft()
    if len(recent) >= TRIES:
        return JSONResponse(
            {"detail": "Too many wrong tokens. Wait a minute."},
            429,
            {"Retry-After": str(WINDOW)},
        )
    if len(failures) > 10_000:  # a flood of addresses must not fill the memory
        failures.clear()
    recent.append(now)
    log.warning("Wrong access token from %s", address)
    return JSONResponse({"detail": "That token was not accepted"}, 401)


@app.middleware("http")
async def guard(req: Request, call_next):
    # The router uses the raw path. req.url is rebuilt from the Host header, which the
    # caller controls, so it must never decide what needs a token.
    private = req.scope["path"].startswith("/api/")
    response = refuse(req) if private else None
    if response is None:
        try:
            response = await call_next(req)
        except Exception:
            log.exception("%s %s failed", req.method, req.scope["path"])
            response = JSONResponse({"detail": "Something went wrong here"}, 500)
    response.headers.update(HEADERS)
    response.headers["Cache-Control"] = "no-store" if private else "no-cache"
    return response


app.add_middleware(GZipMiddleware, minimum_size=1000)


class Input(BaseModel):
    model_config = ConfigDict(extra="ignore")
    goal: str = Field(min_length=1, max_length=6000)
    mode: Literal["Solo", "Swarm", "Council", "Adversarial"] = "Swarm"
    solo: str = "Odin"
    width: int = Field(default=4, ge=2, le=8)
    team: list[str] = Field(default_factory=list, max_length=8)
    custom: dict[str, str] = Field(default_factory=dict, max_length=8)
    instructions: str = Field(default="", max_length=2000)
    notes: str = Field(default="", max_length=5000)
    csv: str = Field(default="", max_length=1_000_000)
    parent: str = Field(default="", max_length=64)
    scenario: str = Field(default="", max_length=20)
    seconds: int = Field(default=240, ge=15, le=900)


def check(data):
    """Parse a mission request, or refuse it with a sentence that names the field."""
    try:
        body = Input.model_validate_json(data)
    except ValidationError as error:
        place = error.errors()[0]["loc"]
        raise HTTPException(
            422,
            PROBLEMS.get(place[0] if place else "", "The request is not valid JSON."),
        ) from None
    names = {*ROSTER.values(), *body.custom}
    for problem, found in (
        ("goal", not body.goal.strip()),
        (
            "custom_name",
            any(
                not re.fullmatch("[A-Za-z]{1,16}", k)
                or k.lower() in ROSTER
                or k.lower() in NETWORK["reserved"]
                for k in body.custom
            ),
        ),
        (
            "custom_role",
            any(not v.strip() or len(v) > 600 for v in body.custom.values()),
        ),
        ("solo", body.solo not in names),
        (
            "team",
            len(set(body.team)) != len(body.team)
            or bool(set(body.team) - (names - {"Odin", "Nemesis"})),
        ),
        ("team_size", len(body.team) > body.width),
    ):
        if found:
            raise HTTPException(422, PROBLEMS[problem])
    return body


def missions_of(req) -> Missions:
    return req.app.state.missions


@app.get("/health")
async def health(req: Request):
    problem = await missions_of(req).check()
    return JSONResponse(
        {"status": "store unavailable" if problem else "ok", "version": VERSION},
        503 if problem else 200,
    )


@app.get("/edition.json")
async def edition():
    """A static host serves the file of the same name instead."""
    return {"edition": "server"}


@app.get("/api/config")
async def config(req: Request):
    return dict(
        demo=SETTINGS.demo,
        limit=SETTINGS.call_limit,
        person=req.state.person,
        version=VERSION,
        agents=[
            dict(**a, model="Sample" if SETTINGS.demo else route(a["name"])[1])
            for a in NETWORK["agents"]
        ],
    )


@app.get("/api/runs")
async def runs(req: Request, q: str = "", before: float | None = None):
    return await missions_of(req).page(q.strip()[:200], before)


@app.post("/api/runs")
async def start(req: Request):
    data = bytearray()
    async for chunk in req.stream():
        if len(data) + len(chunk) > 2_500_000:
            raise HTTPException(413, PROBLEMS["csv"])
        data.extend(chunk)
    body, missions = check(data), missions_of(req)
    if SETTINGS.demo:
        # Scripted reports only fit their own mission, so the preview runs that goal.
        scene = engine.scenario(dict(scenario=body.scenario))
        body.scenario, body.goal = scene["id"], scene["goal"]
        body.csv, body.notes, body.instructions = scene.get("csv", ""), "", ""
    stats = None
    if body.csv:
        try:
            stats = await asyncio.to_thread(profile, body.csv.lstrip("\ufeff"))
        except ValueError as error:
            raise HTTPException(422, f"Could not read the CSV. {error}") from None
    previous = json.loads(await missions.read(body.parent)) if body.parent else {}
    return missions.launch(
        dict(
            **body.model_dump(exclude={"csv"}),
            by=req.state.person,
            profile=stats,
            history={
                k: engine.clip(previous[k], 6000)
                for k in ("goal", "answer")
                if previous.get(k)
            },
        )
    )


@app.post("/api/runs/{uid}/retry")
async def retry(req: Request, uid: str):
    """Run a mission again with the same inputs, CSV summary included."""
    missions = missions_of(req)
    old = json.loads(await missions.read(uid))
    if SETTINGS.demo and not old.get("demo"):
        raise HTTPException(409, "Set ODIN_MODEL on the server to retry this mission.")
    fields = {k: old[k] for k in Input.model_fields if k in old}
    return missions.launch(
        dict(
            **{**Input(goal=old["goal"]).model_dump(exclude={"csv"}), **fields},
            by=req.state.person,
            profile=old.get("profile"),
            history=old.get("history") or {},
        )
    )


@app.get("/api/runs/{uid}")
async def get_run(req: Request, uid: str):
    body = await missions_of(req).read(uid)
    tag = f'"{hashlib.blake2b(body.encode(), digest_size=12).hexdigest()}"'
    if req.headers.get("if-none-match", "").removeprefix("W/") == tag:
        return Response(status_code=304, headers={"ETag": tag})
    return Response(body, media_type="application/json", headers={"ETag": tag})


@app.post("/api/runs/{uid}/stop")
async def stop(req: Request, uid: str):
    missions = missions_of(req)
    if task := missions.jobs.get(uid):
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    return json.loads(await missions.read(uid))


@app.delete("/api/runs/{uid}")
async def delete(req: Request, uid: str):
    missions = missions_of(req)
    if uid in missions.jobs:
        raise HTTPException(409, "Stop the mission before deleting it.")
    if not await missions.delete(uid):
        raise HTTPException(404, "Mission not found")
    log.warning("Mission %s deleted by %s", uid, req.state.person or "the workspace")
    return {"deleted": uid}


app.mount("/", StaticFiles(directory=WEB, html=True))
