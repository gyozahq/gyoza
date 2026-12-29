"""`gyoza host`: run Gyoza headless on an always-on computer, with the device server and the minute loop in one process."""

from __future__ import annotations

import fcntl
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import tomllib
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path

INTERVAL = 60
WATCH_EVERY = 900
NIGHTLY_AT = (3, 17)
_learning: dict[str, subprocess.Popen] = {}


def cron_missing() -> bool:
    return sys.platform != "darwin" and not shutil.which("crontab")


def preflight() -> list[str]:
    """What this computer lacks for a host. Each is a warning; the host still starts."""
    from . import devices

    out = []
    if not devices.tailnet():
        out.append("Tailscale is not running, so phones away from this network cannot reach the host. Run `tailscale up`.")
    if sys.platform != "darwin":
        if not shutil.which("bwrap"):
            out.append("bwrap is not installed, so sandboxed agent commands fail. Install the bubblewrap package.")
        if cron_missing():
            out.append("cron is not installed. Learning runs only while this host is running.")
    return out


def _settings() -> dict:
    """The [env] table of kf.toml, read again each time so turning learning on or off needs no restart."""
    path = Path(os.environ.get("KF_CONFIG") or next(
        (p for p in (Path("kf.toml"), Path.home() / ".knowledge-factory" / "kf.toml") if p.exists()), "kf.toml")).expanduser()
    return tomllib.loads(path.read_text()).get("env", {}) if path.exists() else {}


def _scheduled() -> set[str]:
    """The learning runs that launchd or cron already start here, so the host leaves them alone."""
    if sys.platform == "darwin":
        folder = Path.home() / "Library" / "LaunchAgents"
        jobs = {"watch": "dev.gyoza.daytime", "run": "com.knowledge-factory.nightly"}
        return {job for job, label in jobs.items() if (folder / f"{label}.plist").exists()}
    if cron_missing():
        return set()
    cur = subprocess.run(["crontab", "-l"], capture_output=True, text=True, check=False).stdout
    lines = [ln for ln in cur.splitlines() if not ln.lstrip().startswith("#")]
    marks = {"watch": ("# gyoza daytime",), "run": ("kf run", "gyoza run")}
    return {job for job, found in marks.items() if any(m in ln for ln in lines for m in found)}


def learn(now: float | None = None) -> list[str]:
    """Starts `gyoza watch` every 15 minutes and the nightly run at 03:17, when learning is on."""
    settings = _settings()
    if not settings.get("KF_PERSON") or any(p.poll() is None for p in _learning.values()):
        return []
    now = time.time() if now is None else now
    stamp = Path.home() / ".gyoza" / "learning.json"
    try:
        last = json.loads(stamp.read_text())
    except (OSError, ValueError):
        last = {}
    today = datetime.fromtimestamp(now).replace(hour=NIGHTLY_AT[0], minute=NIGHTLY_AT[1], second=0, microsecond=0)
    slot = today if today.timestamp() <= now else today - timedelta(days=1)
    last.setdefault("run", now)  # a new host waits for the next night
    due = [job for job, is_due in (("run", last["run"] < slot.timestamp()),
                                   ("watch", now - last.get("watch", 0) >= WATCH_EVERY)) if is_due]
    scheduled = _scheduled() if due else set()
    due = [job for job in due if job not in scheduled][:1]  # one at a time: both write the same knowledge
    for job in due:
        out = Path.home() / (".knowledge-factory/nightly.log" if job == "run" else ".gyoza/daytime.log")
        out.parent.mkdir(parents=True, exist_ok=True)
        env = {k: v for k, v in os.environ.items() if k not in settings}  # the run reads kf.toml itself
        with out.open("a") as log:
            _learning[job] = subprocess.Popen([sys.executable, "-m", "gyoza.cli", job], stdin=subprocess.DEVNULL,
                                              stdout=log, stderr=log, env=env, start_new_session=True)
        last[job] = now
        print(f"Started learning: gyoza {job}", flush=True)
    stamp.parent.mkdir(parents=True, exist_ok=True)
    stamp.write_text(json.dumps(last))
    return due


def screens() -> None:
    """Stops with the build command unless the clone's screens are built."""
    from . import web

    if not web.repo_screens():
        raise SystemExit("gyoza host needs the app's screens. In the gyoza folder run: " + web.BUILD)


def unit() -> str:
    """A user systemd unit for `gyoza host`. `gyoza host --systemd` prints it and installs nothing."""
    exe = Path(sys.executable).with_name("gyoza")
    shell = os.environ.get("SHELL") or ("/bin/zsh" if sys.platform == "darwin" else "/bin/sh")
    return "\n".join([
        "[Unit]",
        "Description=Gyoza host",
        "Wants=network-online.target",
        "After=network-online.target",
        "",
        "[Service]",
        "Type=simple",
        f"ExecStart={exe} host",
        f"Environment=PATH={os.environ.get('PATH', '')}",
        f"Environment=SHELL={shell}",
        "Restart=always",
        "RestartSec=5",
        "",
        "[Install]",
        "WantedBy=default.target",
        "",
    ])


def keep_awake():
    """Keeps a Mac mini awake while the host runs. On Linux it tries systemd-inhibit and ignores failure."""
    if sys.platform == "darwin":
        cmd = ["caffeinate", "-is", "-w", str(os.getpid())]
    elif tool := shutil.which("systemd-inhibit"):
        cmd = [tool, "--what=idle:sleep", "--who=Gyoza", "--why=Agents working", "--mode=block", "sleep", "infinity"]
    else:
        return None
    try:
        return subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        return None


def start_turn(name: str) -> None:
    """Starts one due agent turn in the background, without holding the host loop."""
    subprocess.Popen([sys.executable, "-m", "gyoza.cli", "agent", "turn", name, "--scheduled"],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def dispatch() -> list[str]:
    """Runs the agent part of the minute loop: workspace sync, wakes, triggers and due turns."""
    from . import agents, later, mainchat, space

    try:
        later.due()
    except Exception as e:  # noqa: BLE001 - a held message must not stop due turns
        print(f"host: send at reset failed: {e}"[:400], file=sys.stderr, flush=True)
    space.due()
    if any(w["next"] <= time.time() for w in mainchat.wakes()):
        subprocess.Popen([sys.executable, "-m", "gyoza.cli", "wake"], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    if poll := getattr(agents, "poll_triggers", None):
        try:
            poll()
        except Exception as e:  # noqa: BLE001 - a broken trigger check must not stop due turns
            print(f"host: agent triggers failed: {e}"[:400], file=sys.stderr, flush=True)
    names = agents.due()
    for name in names:
        start_turn(name)
        print(f"Started turn: {name}", flush=True)
    return names


def ci_poll() -> None:
    """Polls CI and pull request watches in this process."""
    from . import ci

    ci.main(["poll"])


def push_scan() -> None:
    """Sends new notices when this build has push; otherwise does nothing."""
    try:
        from . import push
    except ImportError:
        return
    push.notify_new()


def tick() -> None:
    """One pass of the minute loop. A broken step is reported and the other steps still run."""
    for name, step in (("agent turns", dispatch), ("ci poll", ci_poll), ("push scan", push_scan), ("learning", learn)):
        try:
            step()
        except Exception as e:  # noqa: BLE001 - a failed check must not stop the host
            print(f"host: {name} failed: {e}"[:400], file=sys.stderr, flush=True)


@contextmanager
def minute_lock():
    """Holds the one minute loop for this machine. Yields False while another process has it."""
    path = Path.home() / ".gyoza" / "minute.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        yield True


def loop(stop: threading.Event, once: bool = False, interval: float = INTERVAL) -> None:
    """Runs the minute loop until `stop` is set, or one pass when `once` is true.
    Only the process holding the machine's minute lock ticks; another host or web server waits for it."""
    while not stop.is_set():
        with minute_lock() as held:
            if held:
                while not stop.is_set():
                    tick()
                    if once:
                        return
                    stop.wait(interval)
                return
        if once or stop.wait(interval):
            return


def start_server(port: int | None = None):
    """The device server on the usual port, or the one given."""
    from . import devices, web

    server = devices.make_server(devices.PORT if port is None else port)
    server.RequestHandlerClass = web.handler(devices.known, web.local_network(server.server_port), device=True, host_signin=True)
    return server


def _start_tls(stop: threading.Event, extra: list) -> None:
    """Starts the Tailscale HTTPS server when this build has one, for push notices."""
    from . import devices

    make = getattr(devices, "tls_server", None)
    if not make:
        return

    def watch() -> None:
        while not stop.is_set():
            if not getattr(devices, "TLS_ON", False):
                made = make(devices.known)
                if made is not None:
                    from . import web

                    made.RequestHandlerClass = web.handler(devices.known, web.local_network(devices.TLS_PORT), device=True, host_signin=True)
                    devices.TLS_ON = True
                    extra.append(made)
                    threading.Thread(target=made.serve_forever, daemon=True).start()
                    return
            stop.wait(10)
    threading.Thread(target=watch, daemon=True).start()


def run(server=None, once: bool = False, stop: threading.Event | None = None) -> int:
    """Serves paired devices and runs the minute loop in the foreground until stopped."""
    from . import devices

    screens()
    try:
        server = server or start_server()
    except OSError as e:
        raise SystemExit(f"Gyoza host could not use port {devices.PORT} ({e.strerror}). Another host may already be running.") from None
    devices.turn(True, start=False)
    stop = stop or threading.Event()
    extra = []
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    _start_tls(stop, extra)
    from . import account

    threading.Thread(target=account.loop, args=(stop,), daemon=True).start()
    threading.Thread(target=account.serve_relay, args=(devices.known, stop), daemon=True).start()
    pid = Path.home() / ".gyoza" / "host.pid"
    handlers = {}
    if threading.current_thread() is threading.main_thread():
        for sig in (signal.SIGINT, signal.SIGTERM):
            handlers[sig] = signal.getsignal(sig)
            signal.signal(sig, lambda *_: stop.set())
    awake = None
    try:
        pid.parent.mkdir(parents=True, exist_ok=True)
        pid.write_text(str(os.getpid()))
        for warning in preflight():
            print(f"Warning: {warning}", flush=True)
        try:
            made = devices.code()
            print(f"Pair a phone: {made['url']}  (works once, for {made['lasts'] // 60} minutes)", flush=True)
        except SystemExit as e:
            print(f"No pairing code yet: {e}  Run `gyoza devices code` when it is ready.", flush=True)
        awake = keep_awake()
        print("Gyoza host is running. Press Ctrl+C to stop.", flush=True)
        loop(stop, once)
    finally:
        stop.set()
        if awake:
            try:
                awake.terminate()
            except OSError:
                pass
        for one in [server, *extra]:
            one.shutdown()
            one.server_close()
        thread.join(timeout=5)
        for sig, old in handlers.items():
            signal.signal(sig, old)
        try:
            if pid.exists() and pid.read_text().strip() == str(os.getpid()):
                pid.unlink()
        except OSError:
            pass
    return 0
