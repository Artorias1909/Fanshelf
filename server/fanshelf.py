#!/usr/bin/env python3
"""Fanshelf – local fanfiction library for AO3 and FanFiction.net.

Start:      python3 fanshelf.py [--open] [--auto-reload]     → http://127.0.0.1:7341
            (Windows: python fanshelf.py …, or windows\\install.bat for autostart)
Options:    python3 fanshelf.py --help
Depends only on the Python standard library (3.9+).

This file only starts things; the parts live in ``core/``:
- ``core/http_api.py``    the HTTP interface (route table, ``Handler`` with all endpoints)
- ``core/lan_server.py``  read access on the home network (+ reading-progress sync)
- ``core/runtime.py``     data folder, config, output, auto-reload / Windows supervisor
- ``core/db*.py``         the library (SQLite); the rest of ``core/`` are helpers (EPUB, OPDS, taste, …)
"""
import argparse
import os
import sys
import webbrowser
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(APP_DIR))

from core import VERSION, auth, backup, http_api, reception_llm, security, updates  # noqa: E402
from core.db import Library  # noqa: E402
from core.http_api import Handler  # noqa: E402
from core.lan_server import LanManager  # noqa: E402
# kept importable from here (tests, older scripts)
from core.runtime import (Server, default_data_dir, exit_with_supervisor, load_config, run_supervisor,  # noqa: E402,F401
                          setup_output, start_reloader)


# ====================================================================== start
def main():
    """Parse the command line, open the library and start the server.

    Default: only on this computer (127.0.0.1), no login. ``--host 0.0.0.0`` (or ``FANSHELF_HOST``): network mode
    for a home server – reachable from other devices, every page and request needs the app password (session
    cookie) or the token of a paired extension."""
    ap = argparse.ArgumentParser(description="Fanshelf – local fanfiction library")
    ap.add_argument("--port", type=int, default=int(os.environ.get("FANSHELF_PORT", 7341)))
    ap.add_argument("--host", default=os.environ.get("FANSHELF_HOST", "127.0.0.1"),
                    help="address to listen on; 0.0.0.0 = network mode (home server, with login)")
    ap.add_argument("--set-password", action="store_true", help="set the app password for network mode and exit")
    ap.add_argument("--data-dir", type=Path, default=Path(os.environ.get("FANSHELF_DATA") or default_data_dir()))
    ap.add_argument("--open", action="store_true", help="open the library in the browser after starting")
    ap.add_argument("--quiet", action="store_true", help="no request logs")
    ap.add_argument("--auto-reload", action="store_true",
                    help="restart automatically when the program code changes (updates without restarting by hand)")
    ap.add_argument("--supervised", action="store_true", help=argparse.SUPPRESS)   # internal, see run_supervisor
    args = ap.parse_args()

    setup_output(args.data_dir)
    if args.auto_reload and (os.name == "nt" or os.environ.get("FANSHELF_SUPERVISOR") == "1"):
        return run_supervisor()   # FANSHELF_SUPERVISOR=1: the Windows way on other systems too (tests)
    if args.supervised:
        exit_with_supervisor()

    security.secure_data_dir(args.data_dir)        # data folder for you only; new files too (umask 077)
    cfg = load_config(args.data_dir)
    if args.set_password:
        return set_password(args.data_dir)
    network = args.host not in ("127.0.0.1", "localhost", "::1")
    password_hash = password_from_env(args.data_dir, cfg) if network else ""
    Handler.lib = Library(args.data_dir / "library.db")
    Handler.lib.start_fts_backfill()               # full-text index for existing chapters (once, in the background)
    backup.start_scheduler(Handler.lib)            # daily backup
    updates.start_scheduler(Handler.lib, VERSION)  # daily look for a newer release (setting update_check)
    reception_llm.start_worker(Handler.lib)        # evaluates readers' comments with Ollama (setting llm_url)
    http_api.LAN = LanManager(cfg["read_token"], args.data_dir)
    http_api.LAN.apply(Handler.lib.get_settings())          # home network access, if switched on
    Handler.token = cfg["token"]
    Handler.network = network
    Handler.password_hash = password_hash
    Handler.port = args.port
    Handler.quiet = args.quiet

    srv = Server((args.host, args.port), Handler)
    url = f"http://127.0.0.1:{args.port}/"
    print(f"Fanshelf {VERSION} running at {url}" + (f" (network mode: listening on {args.host})" if network else ""))
    if network and not password_hash:
        print("! No app password yet – set one: python3 fanshelf.py --set-password  (or FANSHELF_PASSWORD)")
    print(f"Data: {args.data_dir}")
    if args.open:
        webbrowser.open(url)
    if args.auto_reload:
        start_reloader(srv)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


def set_password(data_dir):
    """``--set-password``: ask twice, store the hash in config.json, log out all sessions."""
    import getpass
    pw = getpass.getpass("New app password (min. 8 characters): ")
    if len(pw) < 8:
        print("Too short.")
        return 1
    if getpass.getpass("Again: ") != pw:
        print("Not the same.")
        return 1
    store_password(data_dir, pw)
    print("Password set. Restart Fanshelf if it is running (docker compose restart fanshelf).")
    return 0


def store_password(data_dir, pw):
    import json
    cfg_path = Path(data_dir) / "config.json"
    cfg = json.loads(cfg_path.read_text("utf-8"))
    cfg["password_hash"] = auth.hash_password(pw)
    cfg_path.write_text(json.dumps(cfg, indent=2), "utf-8")
    lib = Library(Path(data_dir) / "library.db")
    lib.end_all_sessions()
    lib.close()
    return cfg["password_hash"]


def password_from_env(data_dir, cfg):
    """``FANSHELF_PASSWORD`` (e.g. from Docker's .env) wins over the stored password; stored only as a hash."""
    pw = os.environ.get("FANSHELF_PASSWORD") or ""
    stored = cfg.get("password_hash") or ""
    if pw and not auth.verify_password(pw, stored):
        if len(pw) < 8:
            print("! FANSHELF_PASSWORD is shorter than 8 characters – ignored.")
            return stored
        return store_password(data_dir, pw)
    return stored


if __name__ == "__main__":
    main()

