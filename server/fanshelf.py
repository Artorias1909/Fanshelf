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

from core import VERSION, backup, http_api, security, updates  # noqa: E402
from core.db import Library  # noqa: E402
from core.http_api import Handler  # noqa: E402
from core.lan_server import LanManager  # noqa: E402
# kept importable from here (tests, older scripts)
from core.runtime import (Server, default_data_dir, exit_with_supervisor, load_config, run_supervisor,  # noqa: E402,F401
                          setup_output, start_reloader)


# ====================================================================== start
def main():
    """Parse the command line, open the library and start the server (127.0.0.1 only)."""
    ap = argparse.ArgumentParser(description="Fanshelf – local fanfiction library")
    ap.add_argument("--port", type=int, default=int(os.environ.get("FANSHELF_PORT", 7341)))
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
    Handler.lib = Library(args.data_dir / "library.db")
    Handler.lib.start_fts_backfill()               # full-text index for existing chapters (once, in the background)
    backup.start_scheduler(Handler.lib)            # daily backup
    updates.start_scheduler(Handler.lib, VERSION)  # daily look for a newer release (setting update_check)
    http_api.LAN = LanManager(cfg["read_token"], args.data_dir)
    http_api.LAN.apply(Handler.lib.get_settings())          # home network access, if switched on
    Handler.token = cfg["token"]
    Handler.port = args.port
    Handler.quiet = args.quiet

    srv = Server(("127.0.0.1", args.port), Handler)
    url = f"http://127.0.0.1:{args.port}/"
    print(f"Fanshelf {VERSION} running at {url}")
    print(f"Data: {args.data_dir}")
    if args.open:
        webbrowser.open(url)
    if args.auto_reload:
        start_reloader(srv)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()

