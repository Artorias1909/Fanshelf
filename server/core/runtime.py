"""Running the server process: data folder and config, output on Windows without a console, the HTTP server
class, and auto-reload (Linux/macOS: exec; Windows: a supervisor process that restarts a child).
"""
import json
import os
import secrets
import socket
import socketserver
import sys
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path


APP_DIR = Path(__file__).resolve().parent.parent

# ====================================================================== configuration
def default_data_dir():
    """Windows: ``%LOCALAPPDATA%\\Fanshelf``. Elsewhere: ``$XDG_DATA_HOME/fanshelf`` or ``~/.local/share/fanshelf``."""
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "Fanshelf"
    base = os.environ.get("XDG_DATA_HOME") or os.path.join(Path.home(), ".local", "share")
    return Path(base) / "fanshelf"


class Server(ThreadingHTTPServer):
    """HTTP server that never shares its port and starts without a DNS lookup.

    ``http.server`` sets SO_REUSEADDR. On Windows that lets a second process bind the same port and silently
    steal requests, so there the port is claimed exclusively instead (SO_EXCLUSIVEADDRUSE)."""
    daemon_threads = True
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        # Like HTTPServer.server_bind, but without socket.getfqdn(): that reverse lookup can hang for seconds
        # (macOS/mDNS, unusual DNS setups) and the name is never used.
        socketserver.TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name, self.server_port = host, port


def setup_output(data_dir: Path):
    """Make console output safe everywhere.

    - Without a console (``pythonw.exe`` on Windows) ``sys.stdout``/``sys.stderr`` are ``None``; the logs then go
      to ``<data_dir>/fanshelf.log`` (rotated at 2 MB).
    - Characters the console can't show (story titles in any script on a cp1252/cp850 console) are escaped
      instead of crashing the request that logs them."""
    if sys.stdout is None or sys.stderr is None:
        data_dir.mkdir(parents=True, exist_ok=True)
        log = data_dir / "fanshelf.log"
        try:
            if log.stat().st_size > 2_000_000:
                os.replace(log, log.with_suffix(".log.1"))
        except OSError:
            pass
        out = open(log, "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stdout or out
        sys.stderr = sys.stderr or out
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="backslashreplace")
        except (AttributeError, ValueError):
            pass


def load_config(data_dir: Path):
    """Read ``config.json`` in the data folder and create missing random tokens.

    ``token``: write access (only Fanshelf's own pages + the extension). ``read_token``: password for the
    read access on the home network (OPDS/reader); it cannot change anything."""
    data_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = data_dir / "config.json"
    try:
        cfg = json.loads(cfg_path.read_text("utf-8")) if cfg_path.exists() else {}
    except ValueError:
        cfg = {}
    if not cfg.get("token") or not cfg.get("read_token"):
        cfg.setdefault("token", secrets.token_urlsafe(24))
        cfg.setdefault("read_token", secrets.token_urlsafe(12))   # password for the home network access
        cfg_path.write_text(json.dumps(cfg, indent=2), "utf-8")
        try:
            os.chmod(cfg_path, 0o600)
        except OSError:
            pass
    return cfg



# ====================================================================== auto-reload
def _code_mtimes():
    """Modification times of all Python files (for the auto-reload)."""
    files = [APP_DIR / "fanshelf.py", *sorted((APP_DIR / "core").glob("*.py"))]
    return {str(f): f.stat().st_mtime for f in files if f.exists()}


def run_supervisor(interval=2):
    """Windows ``--auto-reload``: run the server in a child process and restart it when the code changes.

    Windows has no real ``exec`` (``os.execv`` starts a new process and lets the old one exit, which breaks
    process managers and argument quoting). So this process only watches the files; the child gets
    ``--supervised`` and a stdin pipe – when the supervisor goes away (closed, killed), the pipe breaks and the
    child stops too, so it never keeps running orphaned."""
    import subprocess
    argv = [a for a in sys.argv[1:] if a != "--auto-reload"] + ["--supervised"]
    def spawn():
        return subprocess.Popen([sys.executable, os.path.abspath(sys.argv[0]), *argv], stdin=subprocess.PIPE,
                                stdout=_fileno_or_devnull(sys.stdout), stderr=_fileno_or_devnull(sys.stderr))
    child = spawn()
    before = _code_mtimes()
    try:
        while True:
            time.sleep(interval)
            if child.poll() is not None:                    # crashed or port taken: try again a bit later
                time.sleep(3)
                child, before = spawn(), _code_mtimes()
                continue
            try:
                now = _code_mtimes()
            except OSError:
                continue
            if now != before:
                time.sleep(1)  # in case more files are still being written
                print("code changed – restarting …", flush=True)
                child.terminate()
                child.wait()
                child, before = spawn(), _code_mtimes()
    except KeyboardInterrupt:
        child.terminate()
        print("\nStopped.")


def _fileno_or_devnull(stream):
    import subprocess
    try:
        stream.fileno()
        return stream
    except (AttributeError, OSError, ValueError):
        return subprocess.DEVNULL


def exit_with_supervisor():
    """Child side of ``run_supervisor``: end this process as soon as the supervisor's pipe closes."""
    def watch():
        try:
            sys.stdin.buffer.read()
        except (OSError, ValueError, AttributeError):
            pass
        os._exit(0)
    threading.Thread(target=watch, daemon=True, name="supervisor-watch").start()


def start_reloader(srv, interval=3):
    """Restart the process (``os.execv``) as soon as Python code changes.

    Web files don't need this – they are read fresh on every request. The port is released
    first; file descriptors are not inherited on exec (PEP 446)."""
    def watch():
        """Compare every ``interval`` seconds; on a change release the port and restart."""
        before = _code_mtimes()
        while True:
            time.sleep(interval)
            try:
                now = _code_mtimes()
            except OSError:
                continue
            if now != before:
                time.sleep(1)  # in case more files are still being written
                print("code changed – restarting …", flush=True)
                try:
                    srv.server_close()
                finally:
                    os.execv(sys.executable, [sys.executable, *sys.argv])

    threading.Thread(target=watch, daemon=True, name="reloader").start()


