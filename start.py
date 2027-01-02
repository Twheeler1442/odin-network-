"""Set up Odin Network and open it in your browser. Needs only Python.

    python3 start.py            Mac or Linux
    py start.py                 Windows

The first run creates a private .venv folder and installs the packages in it. Settings
are read from .env if that file exists. Without one, Odin opens in demo mode.
"""

import argparse
import hashlib
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import venv
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENV = ROOT / ".venv"


def read_env(path):
    """Read KEY=value lines. Quotes around a value are dropped."""
    values = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            name, equals, value = line.strip().partition("=")
            if not equals or name.startswith("#"):
                continue
            value = value.strip()
            if len(value) > 1 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
            values[name.removeprefix("export ").strip()] = value
    return values


def prepare():
    """Create the virtual environment and install packages when they change."""
    python = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    wanted = hashlib.sha256((ROOT / "requirements.txt").read_bytes()).hexdigest()
    stamp = VENV / "odin-requirements"
    if python.exists() and stamp.exists() and stamp.read_text() == wanted:
        return python
    print("Setting up. This takes about a minute the first time.")
    if not python.exists():
        venv.create(VENV, with_pip=True)
    subprocess.run(
        [python, "-m", "pip", "install", "--quiet", "--disable-pip-version-check"]
        + ["-r", ROOT / "requirements.txt"],
        check=True,
    )
    stamp.write_text(wanted)
    return python


def free_port(first):
    """Return the first open port at or after the one asked for."""
    for port in range(first, first + 20):
        with socket.socket() as s:
            if os.name != "nt":
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    sys.exit(f"Ports {first} to {first + 19} are all busy. Try --port 9000.")


def wait_until_ready(url, server):
    for _ in range(120):
        if server.poll() is not None:
            sys.exit("Odin stopped during startup. The message above says why.")
        try:
            with urllib.request.urlopen(url + "/health", timeout=2):
                return
        except (urllib.error.URLError, OSError):
            time.sleep(0.25)
    server.terminate()
    sys.exit("Odin did not start within 30 seconds.")


def stop(*_):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description="Set up and open Odin Network.")
    parser.add_argument("--port", type=int, default=8000, help="first port to try")
    parser.add_argument(
        "--no-browser", action="store_true", help="do not open a browser window"
    )
    options = parser.parse_args()
    if sys.version_info < (3, 11):  # noqa: UP036, older versions can still run this file
        sys.exit("Odin needs Python 3.11 or newer. Get it at python.org/downloads.")
    try:
        python = prepare()
    except subprocess.CalledProcessError:
        sys.exit("Could not install the packages. Check your internet connection.")
    env = {**read_env(ROOT / ".env"), **os.environ}
    shared = env.get("ODIN_TOKEN") or env.get("ODIN_USERS", "{}") not in ("", "{}")
    if not shared:
        # Only this computer can reach the server, so no sign-in is needed.
        env["ODIN_LOCAL"] = "1"
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    port = free_port(options.port)
    url = f"http://127.0.0.1:{port}"
    server = subprocess.Popen(
        [python, "-m", "uvicorn", "app:app", "--host", "127.0.0.1"]
        + ["--port", str(port), "--log-level", "warning"],
        cwd=ROOT,
        env=env,
    )
    try:
        wait_until_ready(url, server)
        print(f"Odin is running at {url}")
        if shared:
            print("Sign in with the access token from your .env file.")
        if not env.get("ODIN_MODEL") and "model" not in env.get("ODIN_ROUTES", ""):
            print("Demo mode. Add a model in .env to run your own goals.")
        print("Press Ctrl+C to stop.")
        if not options.no_browser:
            webbrowser.open(url)
        server.wait()
    except KeyboardInterrupt:
        print("\nStopping.")
    finally:
        server.terminate()
        server.wait()


if __name__ == "__main__":
    main()
