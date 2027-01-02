"""Settings, read from the environment once and checked before anything starts.

Every problem is reported in plain words at the same time, so a first deploy does not
have to fail once per mistake.
"""

import json
import logging
import os
import sys
from dataclasses import dataclass, field
from difflib import get_close_matches
from pathlib import Path

log = logging.getLogger("odin")

VERSION = "1.0.0"
MIN_TOKEN = 24
NETWORK = json.loads(
    (Path(__file__).parent / "web" / "network.json").read_text(encoding="utf-8")
)
ROSTER = [a["name"] for a in NETWORK["agents"]]


class SettingsError(Exception):
    def __init__(self, problems):
        super().__init__("\n".join(problems))
        self.problems = problems


@dataclass(frozen=True)
class Settings:
    model: str = ""
    url: str = "https://api.openai.com/v1"
    key: str = field(default="", repr=False)
    routes: dict = field(default_factory=dict)
    call_limit: int = 24
    max_tokens: int = 1600
    concurrency: int = 4
    missions: int = 3
    people: dict = field(default_factory=dict, repr=False)  # token -> name
    data: Path = Path("data")
    local: bool = False

    @property
    def demo(self):
        return not (self.model or self.routes.get("Odin", {}).get("model"))


def load(env):
    """Return checked settings, or raise SettingsError with every problem found."""
    problems = []

    def text(name, default=""):
        """A blank value counts as unset. Hosts often pass on the quotes from .env."""
        value = env.get(name, "").strip()
        if len(value) > 1 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1].strip()
        return value or default

    def whole(name, default, low, high):
        value = text(name, str(default))
        if value.isascii() and value.isdigit() and low <= int(value) <= high:
            return int(value)
        problems.append(
            f"{name} must be a whole number from {low:,} to {high:,}. It is {value!r}."
        )
        return default

    def table(name):
        try:
            value = json.loads(text(name, "{}"))
        except ValueError:
            value = None
        if isinstance(value, dict):
            return value
        problems.append(f"{name} must be a JSON object, like {{}}.")
        return {}

    def address(name, value):
        if not value.startswith(("http://", "https://")):
            problems.append(f"{name} must start with http:// or https://.")
        return value.rstrip("/")

    model = text("ODIN_MODEL")
    routes = table("ODIN_ROUTES")
    for agent, route in routes.items():
        where = f"ODIN_ROUTES for {agent}"
        if not isinstance(route, dict) or set(route) - {"url", "model", "key_env"}:
            problems.append(f"{where} can only set url, model and key_env.")
            routes = {**routes, agent: {}}
            continue
        if route.get("url"):
            address(f"{where}: url", str(route["url"]))
        if route.get("key_env") and not env.get(route["key_env"]):
            log.warning(
                "%s: %s is not set, so no key is sent.", where, route["key_env"]
            )
        if agent not in ROSTER:
            close = get_close_matches(agent, ROSTER, 1, 0.75)
            if close:
                problems.append(f"{where} matches no agent. Did you mean {close[0]}?")
            else:
                log.warning(
                    "%s is not in network.json. The route applies only to an agent "
                    "you build with that name.",
                    agent,
                )
    if routes and not model:
        silent = [a for a in ROSTER if not routes.get(a, {}).get("model")]
        if silent:
            problems.append(
                "ODIN_MODEL is blank, so these agents have no model: "
                + ", ".join(silent)
                + ". Set ODIN_MODEL as the default for everyone else."
            )

    people = {}
    for name, token in [("", text("ODIN_TOKEN")), *table("ODIN_USERS").items()]:
        if name and not (isinstance(token, str) and len(name) <= 40):
            problems.append("ODIN_USERS must map short names to tokens.")
        elif token and len(token) < MIN_TOKEN:
            problems.append(
                f"{f'The ODIN_USERS token for {name}' if name else 'ODIN_TOKEN'} is too "
                f"short to be safe. Use at least {MIN_TOKEN} characters. Make one with "
                'python -c "import secrets; print(secrets.token_urlsafe(32))"'
            )
        elif token in people:
            problems.append("Two people share the same access token.")
        elif token:
            people[token] = name

    settings = Settings(
        model=model,
        url=address("ODIN_URL", text("ODIN_URL", Settings.url)),
        key=text("ODIN_API_KEY"),
        routes=routes,
        call_limit=whole("ODIN_CALL_LIMIT", 24, 4, 200),
        max_tokens=whole("ODIN_MAX_TOKENS", 1600, 100, 100_000),
        concurrency=whole("ODIN_CONCURRENCY", 4, 1, 64),
        missions=whole("ODIN_MISSIONS", 3, 1, 50),
        people=people,
        data=Path(text("ODIN_DATA", "data")),
        local=text("ODIN_LOCAL") == "1",
    )
    if problems:
        raise SettingsError(problems)
    return settings


def load_or_exit():
    try:
        return load(os.environ)
    except SettingsError as error:
        sys.exit(
            "Odin cannot start with these settings:\n"
            + "\n".join(f"  - {p}" for p in error.problems)
        )


SETTINGS = load_or_exit()
