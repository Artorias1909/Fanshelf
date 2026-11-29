#!/usr/bin/env python3
"""Fanshelf – local fanfiction library for AO3 and FanFiction.net.

Start:      python3 fanshelf.py [--open] [--auto-reload]     → http://127.0.0.1:7341
            (Windows: python fanshelf.py …, or windows\\install.bat for autostart)
Options:    python3 fanshelf.py --help
Depends only on the Python standard library (3.9+).

Structure of this file
----------------------
- configuration (data folder, tokens)
- ``Handler``: HTTP server. All endpoints are a route table (decorator ``@route``);
  ``_dispatch`` checks host and token and maps errors to status codes uniformly.
- ``LanHandler``/``LanManager``: read access on the home network (+ reading-progress sync).
- auto-reload: restarts the process when Python code changes (Linux/macOS: exec; Windows: supervisor process).
- ``main``: command line.

Security (details in docs/SECURITY.md): only 127.0.0.1, Host header check against
DNS rebinding, token for all writing endpoints, no CORS, strict CSP.
"""
import argparse
import json
import os
import re
import base64
import gzip
import hashlib
import secrets
import socket
import socketserver
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

APP_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(APP_DIR))

from core import VERSION, backup, opds, security, taste, updates  # noqa: E402
from core.db import Library  # noqa: E402
from core.epub import build_epub, safe_filename  # noqa: E402
from core.errors import NotFound  # noqa: E402

WEB_DIR = APP_DIR / "web"
MAX_BODY = 200 * 1024 * 1024  # 200 MB – enough even for very long fics
#: responses larger than this are gzip-compressed if the client accepts it (helps phones on Wi-Fi)
GZIP_MIN = 4096
GZIP_TYPES = ("application/json", "text/", "application/atom+xml", "application/opensearchdescription+xml")
STATIC_TYPES = {".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".woff2": "font/woff2",
                ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon"}
PAGE_CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src * data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")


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


# ====================================================================== routes
#: (method, path regex, function, token required). Filled by ``@route``.
ROUTES = []


def route(method, pattern, auth=None):
    """Register an endpoint. Groups in the pattern are passed as arguments (digits as int).

    ``auth`` – token required? Default: yes for everything except GET.
    """
    def deco(fn):
        ROUTES.append((method, re.compile(pattern + r"\Z"), fn, method != "GET" if auth is None else auth))
        return fn
    return deco


class Handler(BaseHTTPRequestHandler):
    """HTTP handler. Class attributes are set in ``main``."""
    server_version = f"Fanshelf/{VERSION}"
    lib: Library = None
    token: str = ""
    port: int = 0
    quiet = False
    readonly = False      # True on the home network server: pages get no write token

    # ------------------------------------------------------------------ infrastructure
    def log_message(self, fmt, *args):
        """Request log to stderr (off with ``--quiet``)."""
        if not self.quiet:
            sys.stderr.write("[fanshelf] %s - %s\n" % (self.address_string(), fmt % args))

    def _host_ok(self):
        """Protection against DNS rebinding: only local host names with our port."""
        host = (self.headers.get("Host") or "").lower()
        return host in {f"127.0.0.1:{self.port}", f"localhost:{self.port}", f"[::1]:{self.port}"}

    def _authorized(self):
        """Is the token header right? (constant-time comparison)"""
        return secrets.compare_digest(self.headers.get("X-Fanshelf-Token") or "", self.token)

    def _send(self, status, body=b"", ctype="application/json; charset=utf-8", headers=None):
        """Send a response; dict/list become JSON. ``Cache-Control: no-store`` by default.

        Text responses above ``GZIP_MIN`` are compressed when the client accepts gzip."""
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        headers = {"Cache-Control": "no-store", **(headers or {})}
        if (len(body) > GZIP_MIN and ctype.startswith(GZIP_TYPES)
                and "gzip" in (self.headers.get("Accept-Encoding") or "")):
            body = gzip.compress(body, compresslevel=5)
            headers["Content-Encoding"] = "gzip"
            headers["Vary"] = "Accept-Encoding"
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        # other websites may not even embed responses (<img>, <script> …)
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD" and status != 304:
            self.wfile.write(body)

    def _err(self, status, msg, code=None):
        """Error response ``{"error": msg[, "code": code]}`` – the interface translates known codes."""
        self._send(status, {"error": msg, **({"code": code} if code else {})})

    def _json_body(self):
        """Request body as JSON (``ValueError`` for a missing/too large/broken body → 400)."""
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            raise ValueError("body missing or too large")
        data = json.loads(self.rfile.read(length).decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("JSON object expected")
        return data

    def _guard(self, method):
        """Allow the request at all? Answers itself and returns False if not."""
        if not self._host_ok():
            self._err(403, "host not allowed")
            return False
        return True

    def _route_allowed(self, fn):
        """May this server serve the route? (The home network server only serves read routes, see ``LanHandler``.)

        The KOReader sync only runs on the home network server (its own login, see ``LanHandler``)."""
        return fn.__name__ not in KOSYNC_ROUTES

    def _dispatch(self, method):
        """Check access, find the route, check the token, map errors to status codes."""
        if not self._guard(method):
            return
        url = urlparse(self.path)
        for m, pattern, fn, auth in ROUTES:
            match = pattern.match(url.path) if m == method else None
            if not match or not self._route_allowed(fn):
                continue
            if auth and not self._authorized():
                return self._err(401, "token missing or wrong")
            args = [int(g) if g is not None and g.isdigit() else g for g in match.groups()]   # optional groups → None
            try:
                return fn(self, *args, query=parse_qs(url.query))
            except (ValueError, TypeError) as e:
                return self._err(400, str(e), getattr(e, "code", None))
            except NotFound as e:
                return self._err(404, str(e) or "not found", e.code)
            except Exception as e:  # unexpected: log it, but always answer
                sys.stderr.write(f"[fanshelf] error in {method} {url.path}: {e!r}\n")
                return self._err(500, "internal error")
        return self._err(404, "unknown path")

    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        """HEAD like GET, but without a body (see ``_send``)."""
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PATCH(self):
        self._dispatch("PATCH")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_OPTIONS(self):
        """Answer preflight requests – deliberately without CORS headers: other websites may not use the API."""
        self._send(204, b"")

    # ------------------------------------------------------------------ pages & files
    def _page(self, name):
        """Serve an HTML page with token and language filled in."""
        cfg = self.lib.get_settings()
        lang = cfg["language"]
        html = (WEB_DIR / name).read_text("utf-8").replace("{{TOKEN}}", "" if self.readonly else self.token).replace("{{LANG}}", lang)
        if self.readonly:   # the interface hides editing (common.js → <html class="readonly">)
            extra = '<meta name="fs-readonly" content="1">\n'
            if cfg.get("lan_sync"):   # the reader may still save the reading progress
                extra += '<meta name="fs-sync" content="1">\n'
            html = html.replace('<meta name="fs-token"', extra + '<meta name="fs-token"', 1)
        self._send(200, html, "text/html; charset=utf-8", {"Content-Security-Policy": PAGE_CSP})

    @route("GET", r"/(?:index\.html)?")
    def page_library(self, query):
        """Library (start page)."""
        self._page("library.html")

    @route("GET", r"/import")
    def page_import(self, query):
        """Import of own lists (AO3 history, FF.net favorites …) – needs the extension."""
        self._page("import.html")

    @route("GET", r"/discover")
    def page_discover(self, query):
        """Discover: suggestions by taste – needs the extension."""
        self._page("discover.html")

    @route("GET", r"/stats")
    def page_stats(self, query):
        """Statistics page."""
        self._page("stats.html")

    @route("GET", r"/read")
    def page_reader(self, query):
        """Reader; the story comes from ``?id=``."""
        self._page("reader.html")

    @route("GET", r"/static/((?:fonts/)?[A-Za-z0-9_-][A-Za-z0-9_.-]*)")
    def static(self, name, query):
        """Static file with ETag: the browser asks, but only downloads again when it changed."""
        f = WEB_DIR / str(name)
        if not f.is_file() or f.suffix not in STATIC_TYPES:
            raise NotFound()
        st = f.stat()
        etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
        headers = {"ETag": etag, "Cache-Control": "no-cache", "Vary": "Accept-Encoding"}
        if self.headers.get("If-None-Match") == etag:
            return self._send(304, b"", STATIC_TYPES[f.suffix], headers)
        self._send(200, f.read_bytes(), STATIC_TYPES[f.suffix], headers)

    # ------------------------------------------------------------------ API: reading
    @route("GET", r"/api/health")
    def health(self, query):
        """Sign of life + version (no token; the extension uses it to compare versions)."""
        self._send(200, {"ok": True, "app": "fanshelf", "version": VERSION,
                         "language": self.lib.get_settings()["language"]})

    @route("GET", r"/api/settings")
    def settings_get(self, query):
        """All settings."""
        self._send(200, self.lib.get_settings())

    @route("GET", r"/api/stories")
    def stories_list(self, query):
        """All stories (without chapter text), incl. series and crossposts."""
        self._send(200, self.lib.list_stories())

    @route("GET", r"/api/stories/(\d+)")
    def story_get(self, story_id, query):
        """One story with chapter list and series navigation."""
        story = self.lib.get_story(story_id)
        if not story:
            raise NotFound()
        self._send(200, story)

    @route("GET", r"/api/stories/(\d+)/chapters/(\d+)")
    def chapter_get(self, story_id, idx, query):
        """One chapter ``{index, title, html}``."""
        chapter = self.lib.get_chapter(story_id, idx)
        if not chapter:
            raise NotFound("chapter not found", "chapter_not_found")
        self._send(200, chapter)

    @route("GET", r"/api/stories/(\d+)/epub")
    def story_epub(self, story_id, query):
        """EPUB download (file name "Author - Title.epub", umlauts included)."""
        story = self.lib.get_story(story_id)
        if not story:
            raise NotFound()
        chapters = self.lib.all_chapters(story_id)
        data = build_epub(story, chapters, self.lib.get_settings()["language"])
        fname = safe_filename(story)
        ascii_name = re.sub(r"[^A-Za-z0-9 ._-]", "_", fname)
        # remember the document hashes so reading devices can report their progress (KOReader sync)
        self.lib.register_document(story_id, data, {fname, ascii_name}, len(chapters))
        self._send(200, data, "application/epub+zip", {
            "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(fname)}"})

    @route("GET", r"/api/series")
    def series_list(self, query):
        """All series with parts and the number of saved parts."""
        self._send(200, self.lib.list_series())

    @route("GET", r"/api/lookup")
    def lookup(self, query):
        """Is the story saved? With title/author/fandom also crosspost matching (strong/weak)."""
        one = lambda k: _param(query, k)
        self._send(200, self.lib.lookup(one("site"), one("sid"), title=one("title") or None,
                                        author=one("author") or None, fandoms=query.get("fandom") or []))

    @route("GET", r"/api/stats")
    def stats(self, query):
        """Disk usage and exact words read (the rest is computed by the page from /api/stories)."""
        self._send(200, {**self.lib.storage_stats(), "data_dir": str(Path(self.lib.path).parent)})

    @route("GET", r"/api/search")
    def search(self, query):
        """Full-text search in all chapters (``q``, ``limit`` ≤ 200) – see ``Library.search``."""
        self._send(200, self.lib.search(_param(query, "q"), int(_param(query, "limit", "60") or 60)))

    @route("GET", r"/api/shelves")
    def shelves_list(self, query):
        """All shelves ``[{id, name, count}]``."""
        self._send(200, self.lib.list_shelves())

    @route("GET", r"/api/stories/(\d+)/bookmarks")
    def bookmarks_of_story(self, story_id, query):
        """Bookmarks of one story (by chapter and position)."""
        self._send(200, self.lib.list_bookmarks(story_id))

    @route("GET", r"/api/bookmarks")
    def bookmarks_all(self, query):
        """All bookmarks, newest first, with the story title."""
        self._send(200, self.lib.list_bookmarks())

    @route("GET", r"/api/backups")
    def backups_list(self, query):
        """Daily backups ``[{name, date, bytes}]`` and their folder."""
        self._send(200, {"dir": backup.backup_dir(self.lib),
                         "backups": [{k: b[k] for k in ("name", "date", "bytes")} for b in backup.list_backups(self.lib)]})

    @route("GET", r"/opds(/[A-Za-z0-9_./-]*)?")
    def opds_feed(self, sub, query):
        """OPDS catalog for e-readers (see core/opds.py)."""
        res = opds.render(self.lib, "/opds" + (sub or ""), query, self.lib.get_settings()["language"])
        if res is None:
            raise NotFound()
        self._send(200, res[0], res[1])

    @route("GET", r"/api/crawl/queue")
    def crawl_queue(self, query):
        """Due stories for the crawler (``limit`` 1–500, default 40)."""
        limit = int(_param(query, "limit", "40") or 40)
        self._send(200, self.lib.crawl_queue(limit=max(1, min(limit, 500))))

    @route("GET", r"/api/crawl/status")
    def crawl_status(self, query):
        """Last crawler report, when the extension was last seen, number of due stories."""
        self._send(200, {"report": self.lib.get_state("crawl_report"),
                         "extension_seen": self.lib.get_state("extension_seen"),
                         "due": self.lib.crawl_queue(limit=0)["total_due"]})

    # ------------------------------------------------------------------ API: writing (token required)
    @route("POST", r"/api/stories")
    def story_save(self, query):
        """Save or update a story (body: story object from parsers.js)."""
        payload = self._json_body()
        result = self.lib.upsert_story(payload)
        self.log_message("saved: [%s] %s (%d chapters, +%d new)", payload.get("site"), payload.get("title"),
                         result["chapter_count"], result["new_chapters"])
        self._send(200, result)

    @route("PATCH", r"/api/stories/(\d+)")
    def story_update(self, story_id, query):
        """Change metadata: favorite, read_state, progress_chapter/progress_pos, opened (see ``Library.update_meta``)."""
        self._send(200, {"ok": self.lib.update_meta(story_id, self._json_body())})

    @route("POST", r"/api/stories/(\d+)/progress")
    def story_progress(self, story_id, query):
        """Set only the reading progress ``{chapter, pos, read?, device?}`` – also from the reader on the home
        network (when ``lan_sync`` is on). ``read: true`` marks the story as read."""
        p = self._json_body()
        changes = {"progress_chapter": int(p.get("chapter") or 0), "progress_pos": float(p.get("pos") or 0),
                   "device": str(p.get("device") or ("Fanshelf (home network)" if self.readonly else "Fanshelf"))}
        if p.get("read") is True:
            changes["read_state"] = "read"
        if not self.lib.update_meta(story_id, changes):
            raise NotFound()
        self._send(200, {"ok": True})

    # ------------------------------------------------------------------ KOReader sync (home network only)
    def _ko(self, status, body):
        """Response in the format of KOReader's sync server."""
        self._send(status, body, "application/json; charset=utf-8")

    @route("GET", r"(?:/kosync)?/healthcheck", auth=False)
    def kosync_health(self, query):
        """Reachability check (no login)."""
        self._ko(200, {"state": "OK"})

    @route("POST", r"(?:/kosync)?/users/create", auth=False)
    def kosync_create(self, query):
        """There is no registering – the account is fixed (user + home network password). Answer like a
        sync server where the name is already taken: then one uses "Login"."""
        self._ko(402, {"code": 2002, "message": "Use Login: user and password are shown in Fanshelf's settings."})

    @route("GET", r"(?:/kosync)?/users/auth", auth=False)
    def kosync_auth(self, query):
        """Check the login (the actual check happens in ``LanHandler._guard``)."""
        self._ko(200, {"authorized": "OK"})

    @route("PUT", r"(?:/kosync)?/syncs/progress", auth=False)
    def kosync_put(self, query):
        """Store a reading device's position ``{document, progress, percentage, device, device_id}``."""
        p = self._json_body()
        ts, _ = self.lib.kosync_put(p.get("document"), p.get("progress"), p.get("percentage"),
                                    p.get("device"), p.get("device_id"))
        self._ko(200, {"document": str(p.get("document") or "").lower(), "timestamp": int(ts)})

    @route("GET", r"(?:/kosync)?/syncs/progress/([0-9A-Fa-f]{1,64})", auth=False)
    def kosync_get(self, document, query):
        """Last position for a document (``{}`` if none is known)."""
        self._ko(200, self.lib.kosync_get(document))

    @route("DELETE", r"/api/stories/(\d+)")
    def story_delete(self, story_id, query):
        """Delete a story with its chapters."""
        ok = self.lib.delete_story(story_id)
        self._send(200 if ok else 404, {"ok": ok})

    @route("POST", r"/api/stories/(\d+)/alias")
    def story_alias(self, story_id, query):
        """Link a further version (other archive) to a story."""
        p = self._json_body()
        added = self.lib.add_alias(story_id, p.get("site"), str(p.get("sid") or ""), p.get("url"))
        self._send(200, {"ok": True, "added": added})

    @route("POST", r"/api/stories/(\d+)/checked")
    def story_checked(self, story_id, query):
        """Crawler check result: chapter count online, error, series."""
        p = self._json_body()
        ok = self.lib.mark_checked(story_id, p.get("remote_chapters"), p.get("error"), p.get("series"), p.get("series_info"))
        self._send(200 if ok else 404, {"ok": ok})

    @route("POST", r"/api/lookup/bulk")
    def lookup_bulk(self, query):
        """Look up many stories at once (author/series pages) → ``{"found": {"site:sid": info}}`` (existing ones only)."""
        self._send(200, {"found": self.lib.lookup_many(self._json_body().get("items") or [])})

    @route("PATCH", r"/api/settings")
    def settings_update(self, query):
        """Change settings (only known keys with valid values); the home network access follows immediately."""
        cfg = self.lib.update_settings(self._json_body())
        if LAN is not None:
            LAN.apply(cfg)
        self._send(200, cfg)

    # ------------------------------------------------------------------ shelves
    @route("POST", r"/api/shelves")
    def shelf_create(self, query):
        """Create a shelf ``{name}`` → ``{id, name}`` (the existing one for the same name)."""
        self._send(200, self.lib.create_shelf(self._json_body().get("name")))

    @route("PATCH", r"/api/shelves/(\d+)")
    def shelf_rename(self, shelf_id, query):
        """Rename a shelf ``{name}``."""
        self.lib.rename_shelf(shelf_id, self._json_body().get("name"))
        self._send(200, {"ok": True})

    @route("DELETE", r"/api/shelves/(\d+)")
    def shelf_delete(self, shelf_id, query):
        """Delete a shelf (the stories stay)."""
        self.lib.delete_shelf(shelf_id)
        self._send(200, {"ok": True})

    @route("POST", r"/api/stories/(\d+)/shelves")
    def story_shelf(self, story_id, query):
        """Put a story on a shelf or take it off ``{shelf_id, member}``."""
        p = self._json_body()
        self.lib.set_shelf(story_id, int(p.get("shelf_id")), bool(p.get("member")))
        self._send(200, {"ok": True})

    # ------------------------------------------------------------------ discover (core/taste.py, core/db_discover.py)
    @route("GET", r"/api/taste")
    def taste_get(self, query):
        """Taste profile plus the fixed AO3 choices (categories, ratings, warnings)."""
        self._send(200, {"taste": self.lib.get_taste(), "choices": {
            "categories": taste.AO3_CATEGORIES, "ratings": taste.AO3_RATINGS, "warnings": taste.AO3_WARNINGS,
            "slash_words": taste.SLASH_WORDS}})

    @route("PUT", r"/api/taste")
    def taste_put(self, query):
        """Replace the taste profile → the stored version."""
        self._send(200, {"taste": self.lib.set_taste(self._json_body())})

    @route("POST", r"/api/discover/plan")
    def discover_plan(self, query):
        """Search specs → URLs for the extension ``{specs: [...]}`` → ``{requests: [{url, site, pages, spec}]}``."""
        self._send(200, self.lib.plan_searches(self._json_body().get("specs")))

    @route("POST", r"/api/discover/filter")
    def discover_filter(self, query):
        """Apply taste, "not interested", library and search to a loaded list ``{items, spec?, search_id?, context?}``."""
        p = self._json_body()
        sid = p.get("search_id")
        context = p.get("context") if p.get("context") in ("discover", "author", "check") else "discover"
        self._send(200, self.lib.filter_items(p.get("items"), p.get("spec"), int(sid) if str(sid or "").isdigit() else None, context))

    @route("GET", r"/api/discover/ffn-fandoms")
    def discover_ffn_fandoms(self, query):
        """FF.net fandoms of the library (+ remembered addresses) for the FF.net search."""
        self._send(200, self.lib.ffn_fandoms())

    @route("POST", r"/api/discover/ffn-fandoms")
    def discover_ffn_fandom_save(self, query):
        """Remember an FF.net fandom address ``{name, url, category_id?}``."""
        p = self._json_body()
        self._send(200, self.lib.remember_ffn_fandom(p.get("name"), p.get("url"), p.get("category_id")))

    @route("GET", r"/api/dismissed")
    def dismissed_list(self, query):
        self._send(200, self.lib.list_dismissed())

    @route("POST", r"/api/dismissed")
    def dismissed_add(self, query):
        """Mark a suggestion "not interested" ``{site, sid, title?, author?}``."""
        self.lib.dismiss(self._json_body())
        self._send(200, {"ok": True})

    @route("DELETE", r"/api/dismissed/(ao3|ffnet)/(\d+)")
    def dismissed_remove(self, site, sid, query):
        self.lib.undismiss(site, str(sid))
        self._send(200, {"ok": True})

    # ------------------------------------------------------------------ read before saving (previews)
    @route("GET", r"/api/previews")
    def previews_list(self, query):
        """Open previews (read, not saved), newest first."""
        self._send(200, self.lib.list_previews())

    @route("GET", r"/api/previews/(ao3|ffnet)/(\d+)")
    def preview_get(self, site, sid, query):
        """A preview shaped like a story – or ``{saved_id}`` once it is in the library; 404 ``preview_missing``."""
        self._send(200, self.lib.get_preview(site, sid))

    @route("PUT", r"/api/previews/(ao3|ffnet)/(\d+)")
    def preview_put(self, site, sid, query):
        """The extension stores metadata and/or chapters of a preview (see ``db_preview.put_preview``)."""
        self._send(200, self.lib.put_preview(site, sid, self._json_body()))

    @route("DELETE", r"/api/previews/(ao3|ffnet)/(\d+)")
    def preview_delete(self, site, sid, query):
        self._send(200, {"ok": self.lib.delete_preview(site, sid)})

    @route("GET", r"/api/previews/(ao3|ffnet)/(\d+)/chapters/(\d+)")
    def preview_chapter(self, site, sid, idx, query):
        """One loaded chapter ``{index, title, html}``; 404 ``chapter_missing`` → the reader asks the extension."""
        self._send(200, self.lib.get_preview_chapter(site, sid, idx))

    @route("POST", r"/api/previews/(ao3|ffnet)/(\d+)/progress")
    def preview_progress(self, site, sid, query):
        """Reading position ``{chapter, pos}`` in a preview."""
        p = self._json_body()
        self._send(200, {"ok": self.lib.set_preview_progress(site, sid, int(p.get("chapter") or 0), float(p.get("pos") or 0))})

    @route("GET", r"/api/previews/(ao3|ffnet)/(\d+)/seed")
    def preview_seed(self, site, sid, query):
        """Chapters loaded so far that a download can take over (from chapter 1 on, without gaps)."""
        self._send(200, self.lib.preview_seed(site, sid))

    @route("GET", r"/api/searches")
    def searches_list(self, query):
        self._send(200, self.lib.list_searches())

    @route("GET", r"/api/searches/due")
    def searches_due(self, query):
        """Saved searches the extension should check now, with their URLs."""
        self._send(200, self.lib.due_searches(int(_param(query, "limit", "1") or 1)))

    @route("POST", r"/api/searches")
    def search_create(self, query):
        """Save a search ``{name, spec, notify?, interval_days?}``."""
        self._send(200, self.lib.create_search(self._json_body()))

    @route("PATCH", r"/api/searches/(\d+)")
    def search_update(self, search_id, query):
        self._send(200, self.lib.update_search(int(search_id), self._json_body()))

    @route("DELETE", r"/api/searches/(\d+)")
    def search_delete(self, search_id, query):
        self.lib.delete_search(int(search_id))
        self._send(200, {"ok": True})

    # ------------------------------------------------------------------ bookmarks
    @route("POST", r"/api/stories/(\d+)/bookmarks")
    def bookmark_add(self, story_id, query):
        """Create a bookmark ``{chapter, pos?, note?, quote?}`` → the new bookmark."""
        p = self._json_body()
        self._send(200, self.lib.add_bookmark(story_id, p.get("chapter"), p.get("pos"), p.get("note"), p.get("quote")))

    @route("PATCH", r"/api/bookmarks/(\d+)")
    def bookmark_update(self, bookmark_id, query):
        """Change a bookmark's note ``{note}``."""
        self.lib.update_bookmark(bookmark_id, self._json_body().get("note"))
        self._send(200, {"ok": True})

    @route("DELETE", r"/api/bookmarks/(\d+)")
    def bookmark_delete(self, bookmark_id, query):
        """Delete a bookmark."""
        self.lib.delete_bookmark(bookmark_id)
        self._send(200, {"ok": True})

    # ------------------------------------------------------------------ import, backup, home network
    @route("POST", r"/api/import/apply")
    def import_apply(self, query):
        """Apply an imported list ``{items, read_state?, favorite?, shelf?}`` – see ``Library.apply_import``."""
        p = self._json_body()
        items = p.get("items")
        if not isinstance(items, list):
            raise ValueError("items missing")
        self._send(200, self.lib.apply_import(items, p.get("read_state") or None, bool(p.get("favorite")), p.get("shelf") or None))

    @route("POST", r"/api/backup")
    def backup_now(self, query):
        """Back up now (replaces today's backup) → entry of the new backup."""
        b = backup.make_backup(self.lib, self.lib.get_settings()["backup_keep"])
        self._send(200, {k: b[k] for k in ("name", "date", "bytes")})

    @route("GET", r"/api/lan", auth=True)
    def lan_info(self, query):
        """Home network access: state, addresses, user and read password (token only, because it shows the password)."""
        info = LAN.info() if LAN is not None else {"enabled": False, "running": False}
        info["sync_enabled"] = bool(self.lib.get_settings().get("lan_sync"))
        info["devices"] = self.lib.sync_status()["devices"]
        self._send(200, info)

    @route("POST", r"/api/crawl/report")
    def crawl_report(self, query):
        """Store the report of a crawler run."""
        p = self._json_body()
        self.lib.set_state("crawl_report", {k: p.get(k) for k in
                                            ("started", "finished", "checked", "updated", "errors", "paused", "version", "searches")})
        self.lib.set_state("extension_seen", time.time())
        self._send(200, {"ok": True})

    # ------------------------------------------------------------------ update notice (core/updates.py)
    @route("GET", r"/api/update")
    def update_status(self, query):
        """Current/latest version, notices to show, how to update (git or folder)."""
        self._send(200, updates.status(self.lib, VERSION, APP_DIR))

    @route("POST", r"/api/update/check")
    def update_check(self, query):
        """Ask GitHub now ("Check now" in the settings) → like GET /api/update."""
        updates.check(self.lib, VERSION)
        self._send(200, updates.status(self.lib, VERSION, APP_DIR))

    @route("POST", r"/api/update/dismiss")
    def update_dismiss(self, query):
        """Hide the notice for a version ``{version, part: "server"|"extension"}`` (a newer one shows again)."""
        p = self._json_body()
        key = "update_ext_dismissed" if p.get("part") == "extension" else "update_dismissed"
        self.lib.set_state(key, str(p.get("version") or "")[:20])
        self._send(200, {"ok": True})

    @route("POST", r"/api/update/notice")
    def update_notice(self, query):
        """The one-time explanation of the update check was read (``{enabled}`` switches it on/off at the same time)."""
        p = self._json_body()
        if isinstance(p.get("enabled"), bool):
            self.lib.update_settings({"update_check": p["enabled"]})
        self.lib.set_state("update_notice", time.time())
        self._send(200, updates.status(self.lib, VERSION, APP_DIR))

    @route("POST", r"/api/extension/ping")
    def extension_ping(self, query):
        """Sign of life from the extension; the answer contains the version and settings (e.g. language)."""
        self.lib.set_state("extension_seen", time.time())
        self._send(200, {"ok": True, "version": VERSION, "settings": self.lib.get_settings()})


# ====================================================================== read access on the home network
def _param(query, key, default=""):
    """First value of a query parameter (``parse_qs`` gives lists)."""
    return (query.get(key) or [default])[0]
#: KOReader sync endpoints – only on the home network server and only with ``lan_sync``.
KOSYNC_ROUTES = {"kosync_health", "kosync_create", "kosync_auth", "kosync_put", "kosync_get"}
#: writing routes the home network server additionally serves with ``lan_sync`` (reading progress only).
LAN_SYNC = KOSYNC_ROUTES | {"story_progress"}
_KOSYNC_PATH = re.compile(r"(?:/kosync)?/(?:healthcheck|users/|syncs/)")
#: routes the home network server serves – read-only, nothing with tokens or changing settings.
LAN_SAFE = {"page_library", "page_reader", "page_stats", "static", "health", "settings_get", "stories_list",
            "story_get", "chapter_get", "story_epub", "series_list", "search", "shelves_list", "bookmarks_of_story",
            "bookmarks_all", "opds_feed", "crawl_status", "stats"}


class LanHandler(Handler):
    """Handler of the home network server: private networks only, only ``LAN_SAFE`` (read-only), always with a password (HTTP Basic Auth).

    With ``lan_sync`` additionally: saving reading progress (``story_progress``) and the KOReader sync
    (``KOSYNC_ROUTES``, login via ``x-auth-key`` = MD5 of the password).

    The user name doesn't matter ("fanshelf" is shown), the password is ``read_token`` from config.json.
    There is no host check – it protects the local server from other websites; here the password
    protects. Pages get no write token (``readonly``)."""
    readonly = True
    read_token = ""

    def _guard(self, method):
        if not security.is_private_client(self.client_address[0]):
            self._err(403, "only from your own network")
            return False
        sync = bool(self.lib.get_settings().get("lan_sync"))
        path = urlparse(self.path).path
        if _KOSYNC_PATH.match(path):
            return self._guard_kosync(sync, path)
        allowed = method == "GET" or (sync and method == "POST" and path.endswith("/progress"))
        if not allowed:
            self._err(405, "read-only on the home network")
            return False
        if not self._basic_ok():
            self._send(401, {"error": "password required"}, headers={"WWW-Authenticate": 'Basic realm="Fanshelf", charset="UTF-8"'})
            return False
        return True

    def _basic_ok(self):
        """HTTP Basic Auth with the read password (any user name)."""
        auth = self.headers.get("Authorization") or ""
        if not auth.startswith("Basic "):
            return False
        try:
            _, _, password = base64.b64decode(auth[6:]).decode("utf-8").partition(":")
        except (ValueError, UnicodeDecodeError):
            return False
        return bool(self.read_token) and secrets.compare_digest(password, self.read_token)

    def _guard_kosync(self, sync, path):
        """KOReader sync: on/off via ``lan_sync``; login via the headers ``x-auth-user`` and
        ``x-auth-key`` (= MD5 of the password, that's what KOReader sends) or Basic Auth."""
        if not sync:
            self._send(404, {"code": 2000, "message": "Sync is turned off in Fanshelf's settings."})
            return False
        if path.endswith("/healthcheck"):
            return True
        key = (self.headers.get("x-auth-key") or "").strip().lower()
        want = hashlib.md5(self.read_token.encode("utf-8")).hexdigest() if self.read_token else ""
        if (want and secrets.compare_digest(key, want)) or self._basic_ok():
            return True
        self._send(401, {"code": 2001, "message": "Unauthorized"})
        return False

    def _authorized(self):
        # ``_guard`` already checked the login; there is no write token on the home network
        return True

    def _route_allowed(self, fn):
        name = fn.__name__
        return name in LAN_SAFE or (name in LAN_SYNC and bool(self.lib.get_settings().get("lan_sync")))


class LanManager:
    """Starts/stops the home network server to match the settings (``lan_enabled``, ``lan_port``) – without a restart."""

    def __init__(self, read_token, data_dir):
        LanHandler.read_token = read_token
        self.read_token = read_token
        self.data_dir = data_dir
        self.srv, self.port, self.https, self.error, self.fingerprint = None, None, False, None, None
        self.lock = threading.Lock()

    def apply(self, cfg):
        """Bring about the wanted state. Errors (e.g. port taken, no openssl) end up in ``error``."""
        with self.lock:
            want, port, https = cfg.get("lan_enabled"), cfg.get("lan_port"), bool(cfg.get("lan_https"))
            if self.srv and (not want or port != self.port or https != self.https):
                self.srv.shutdown()
                self.srv.server_close()
                self.srv, self.port = None, None
            if want and not self.srv:
                try:
                    srv = Server(("0.0.0.0", port), LanHandler)
                    if https:
                        cert, key, self.fingerprint = security.ensure_certificate(self.data_dir, self.local_ips())
                        # handshake only in the handler thread (on the first read), not on accept – otherwise
                        # one slow client blocks all others
                        srv.socket = security.server_context(cert, key).wrap_socket(
                            srv.socket, server_side=True, do_handshake_on_connect=False)
                    self.srv, self.port, self.https, self.error = srv, port, https, None
                    threading.Thread(target=srv.serve_forever, name="lan", daemon=True).start()
                except (OSError, RuntimeError) as e:
                    self.srv, self.error = None, str(e)
            if not want:
                self.error = None

    _ips_cache = (0.0, [])

    @classmethod
    def local_ips(cls):
        """IPv4 addresses of this computer on the network (without 127.x), cached for a minute.

        Looking up the own host name can hang for many seconds (macOS/mDNS, odd DNS setups), so it gets at
        most one second; the address of the default route is always there."""
        stamp, cached = cls._ips_cache
        if time.time() - stamp < 60:
            return list(cached)
        ips = set()
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect(("10.255.255.255", 1))          # sends nothing – only asks the routing table
                ips.add(s.getsockname()[0])
        except OSError:
            pass
        found = []

        def by_name():
            try:
                found.extend(socket.gethostbyname_ex(socket.gethostname())[2])
            except OSError:
                pass
        lookup = threading.Thread(target=by_name, daemon=True, name="hostname-lookup")
        lookup.start()
        lookup.join(1.0)
        ips.update(list(found))
        result = sorted(ip for ip in ips if not ip.startswith("127."))
        cls._ips_cache = (time.time(), result)
        return list(result)

    def info(self):
        """State for the settings: is it running, at which addresses, with which password."""
        scheme = "https" if self.https else "http"
        urls = [f"{scheme}://{ip}:{self.port}" for ip in self.local_ips()] if self.srv else []
        return {"enabled": bool(self.srv) or bool(self.error), "running": bool(self.srv), "port": self.port,
                "https": self.https and bool(self.srv), "fingerprint": self.fingerprint if self.https else None,
                "error": self.error, "user": "fanshelf", "password": self.read_token,
                "urls": urls, "opds": [u + "/opds" for u in urls], "sync": urls}


#: set in ``main``.
LAN = None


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

    global LAN
    security.secure_data_dir(args.data_dir)        # data folder for you only; new files too (umask 077)
    cfg = load_config(args.data_dir)
    Handler.lib = Library(args.data_dir / "library.db")
    Handler.lib.start_fts_backfill()               # full-text index for existing chapters (once, in the background)
    backup.start_scheduler(Handler.lib)            # daily backup
    updates.start_scheduler(Handler.lib, VERSION)  # daily look for a newer release (setting update_check)
    LAN = LanManager(cfg["read_token"], args.data_dir)
    LAN.apply(Handler.lib.get_settings())          # home network access, if switched on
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
