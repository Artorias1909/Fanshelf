"""The HTTP interface: route table (``@route``), the request ``Handler`` with every endpoint, and the page
delivery (HTML with token, static files with ETag, gzip). ``_dispatch`` checks host and token and maps errors to
status codes uniformly. The home network variant (``LanHandler``) is in ``lan_server.py``.

Security (details in docs/SECURITY.md): only 127.0.0.1, Host header check against DNS rebinding, token for all
writing endpoints, no CORS, strict CSP.
"""
import gzip
import json
import re
import secrets
import sys
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

from . import VERSION, auth, backup, opds, reception_llm, security, taste, updates
from .epub import build_epub, safe_filename
from .errors import NotFound
from .db import Library

APP_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = APP_DIR / "web"
MAX_BODY = 200 * 1024 * 1024  # 200 MB – enough even for very long fics
#: responses larger than this are gzip-compressed if the client accepts it (helps phones on Wi-Fi)
GZIP_MIN = 4096
GZIP_TYPES = ("application/json", "text/", "application/atom+xml", "application/opensearchdescription+xml")
STATIC_TYPES = {".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".woff2": "font/woff2",
                ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon"}
#: network mode: reachable without login
PUBLIC_PATHS = {"/login", "/api/login", "/api/health", "/manifest.webmanifest"}
SESSION_COOKIE = "fanshelf_session"
PAGE_CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src * data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")



#: KOReader sync endpoints – only on the home network server and only with ``lan_sync``.
KOSYNC_ROUTES = {"kosync_health", "kosync_create", "kosync_auth", "kosync_put", "kosync_get"}


def _param(query, key, default=""):
    """First value of a query parameter (``parse_qs`` gives lists)."""
    return (query.get(key) or [default])[0]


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
    network = False       # network mode (``--host 0.0.0.0``): reachable from other devices, login required
    password_hash = ""    # network mode: the app password (``core/auth.py``)
    login_guard = auth.LoginGuard()

    # ------------------------------------------------------------------ infrastructure
    def log_message(self, fmt, *args):
        """Request log to stderr (off with ``--quiet``)."""
        if not self.quiet:
            sys.stderr.write("[fanshelf] %s - %s\n" % (self.address_string(), fmt % args))

    def _host_ok(self):
        """Protection against DNS rebinding: only local host names with our port.

        In network mode any host name is fine: every request needs the login (session cookie) or the token."""
        if self.network:
            return True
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

    def _cookie(self, name):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return ""

    def _logged_in(self):
        """Network mode: a valid login session (cookie). Locally there is no login."""
        return not self.network or self.lib.check_session(self._cookie(SESSION_COOKIE))

    def _guard(self, method):
        """Allow the request at all? Answers itself and returns False if not.

        Network mode: everything except the login, static files and the health check needs a login session
        or the token (the extensions); pages without login redirect to /login."""
        if not self._host_ok():
            self._err(403, "host not allowed")
            return False
        if self.network:
            # never answer the internet, even if a router forwards the port by mistake
            if not security.is_private_client(self.client_address[0], allow_cgnat=True):
                self._err(403, "only reachable from the home network or a VPN")
                return False
            path = urlparse(self.path).path
            if path in PUBLIC_PATHS or path.startswith("/static/") or self._logged_in() or self._authorized():
                return True
            if method == "GET" and not path.startswith("/api/") and not path.startswith("/opds"):
                self._send(303, b"", headers={"Location": "/login?next=" + quote(self.path, safe="")})
            else:
                self._err(401, "login required", "login")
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
        if self.network:    # the interface shows "Log out" (and knows it isn't on 127.0.0.1)
            html = html.replace('<meta name="fs-token"', '<meta name="fs-network" content="1">\n<meta name="fs-token"', 1)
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

    def _password(self):
        """The app password's hash – read from config.json each time, so ``--set-password`` in a second process
        (``docker compose exec …``) takes effect without a restart."""
        try:
            cfg = json.loads((Path(self.lib.path).parent / "config.json").read_text("utf-8"))
            return cfg.get("password_hash") or self.password_hash
        except (OSError, ValueError):
            return self.password_hash

    @route("GET", r"/login")
    def page_login(self, query):
        """Login (network mode); locally straight to the library."""
        if not self.network or self._logged_in():
            return self._send(303, b"", headers={"Location": "/"})
        html = (WEB_DIR / "login.html").read_text("utf-8").replace("{{LANG}}", self.lib.get_settings()["language"])
        if not self._password():
            html = html.replace('<meta name="fs-nopassword" content="0">', '<meta name="fs-nopassword" content="1">')
        self._send(200, html, "text/html; charset=utf-8", {"Content-Security-Policy": PAGE_CSP})

    @route("GET", r"/add")
    def page_add(self, query):
        """"To fetch later" from a phone: /add?url=<story link> (bookmarklet, iOS shortcut, share)."""
        self._page("add.html")

    @route("GET", r"/manifest\.webmanifest")
    def manifest(self, query):
        """Web app manifest: "Add to Home Screen" opens Fanshelf like an app (no browser bar)."""
        self._send(200, json.dumps(WEB_MANIFEST, ensure_ascii=False), "application/manifest+json; charset=utf-8",
                   {"Cache-Control": "max-age=86400"})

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
        """Crawler check result: chapter count online, error, series, public numbers (``stats``)."""
        p = self._json_body()
        ok = self.lib.mark_checked(story_id, p.get("remote_chapters"), p.get("error"), p.get("series"), p.get("series_info"),
                                   p.get("stats"))
        self._send(200 if ok else 404, {"ok": ok})

    # ------------------------------------------------------------------ reception (core/db_reception.py)
    @route("GET", r"/api/stories/(\d+)/reception")
    def story_reception(self, story_id, query):
        """Public numbers (with comparison and history), stored comments and the LLM evaluation of a story."""
        if self.lib.get_story(story_id) is None:
            raise NotFound()
        self._send(200, self.lib.story_reception(story_id))

    @route("POST", r"/api/stories/(\d+)/reception")
    def story_reception_request(self, story_id, query):
        """``{action: "request"}`` – load the comments (the extension does it) and evaluate them;
        ``{action: "reanalyze"}`` – evaluate the stored comments again."""
        action = self._json_body().get("action") or "request"
        state = self.lib.reanalyze(story_id) if action == "reanalyze" else self.lib.request_reception(story_id)
        if state is None:
            raise NotFound("nothing to evaluate", "no_comments")
        self._send(200, state)

    @route("DELETE", r"/api/stories/(\d+)/reception")
    def story_reception_delete(self, story_id, query):
        """Forget the stored comments and the evaluation."""
        self._send(200, {"ok": self.lib.delete_comments(story_id)})

    @route("POST", r"/api/stories/(\d+)/comments")
    def story_comments(self, story_id, query):
        """From the extension: comments/reviews ``{site, comments: [...], complete}`` or ``{error}``."""
        p = self._json_body()
        if p.get("error"):
            self._send(200, {"ok": self.lib.reception_failed(story_id, p["error"])})
            return
        res = self.lib.store_comments(story_id, p.get("site"), p.get("comments") or [], p.get("complete", True))
        if res is None:
            raise NotFound()
        self._send(200, res)

    @route("GET", r"/api/reception/queue")
    def reception_queue(self, query):
        """For the extension's crawler: stories whose comments are to be loaded."""
        limit = max(1, min(5, int((query.get("limit") or ["1"])[0])))
        self._send(200, {"items": self.lib.reception_queue(limit), "max_pages": self.lib.get_settings()["reception_max_pages"]})

    @route("GET", r"/api/llm/models")
    def llm_models(self, query):
        """Models of the Ollama server (``?url=`` to try an address before saving it) – also a connection test."""
        url = (query.get("url") or [""])[0] or self.lib.get_settings()["llm_url"]
        if not url.startswith(("http://", "https://")):
            raise ValueError("no Ollama address set")
        try:
            self._send(200, {"ok": True, "models": reception_llm.ollama_models(url)})
        except reception_llm.LLMError as e:
            self._send(200, {"ok": False, "error": str(e), "models": []})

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
        self.lib._reception_wake()          # an LLM may just have been set up → queued evaluations start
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
                                            ("started", "finished", "checked", "updated", "errors", "paused", "version", "searches", "comments")})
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

    # ------------------------------------------------------------------ network mode: login, devices, fetch later
    @route("POST", r"/api/login", auth=False)
    def login(self, query):
        """``{password}`` → session cookie (network mode). Failed attempts are limited per address."""
        if not self.network:
            return self._send(200, {"ok": True})
        addr = self.client_address[0]
        if self.login_guard.blocked(addr):
            return self._err(429, "too many attempts", "login_blocked")
        p = self._json_body()
        stored = self._password()
        if not stored:
            return self._err(403, "no password set", "no_password")
        if not auth.verify_password(str(p.get("password") or ""), stored):
            self.login_guard.fail(addr)
            time.sleep(1)
            return self._err(403, "wrong password", "wrong_password")
        self.login_guard.ok(addr)
        value = self.lib.create_session(self.headers.get("User-Agent"))
        secure = "; Secure" if (self.headers.get("X-Forwarded-Proto") or "").lower() == "https" else ""
        self._send(200, {"ok": True}, headers={"Set-Cookie": f"{SESSION_COOKIE}={value}; Path=/; HttpOnly; "
                                                             f"SameSite=Lax; Max-Age={180 * 86400}{secure}"})

    @route("POST", r"/api/logout")
    def logout(self, query):
        self.lib.end_session(self._cookie(SESSION_COOKIE))
        self._send(200, {"ok": True}, headers={"Set-Cookie": f"{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"})

    @route("GET", r"/api/devices")
    def devices(self, query):
        """Extensions that reported in (name, version, last seen) – and whether this is network mode."""
        self._send(200, {"network": self.network, "devices": self.lib.list_devices()})

    @route("DELETE", r"/api/devices/([A-Za-z0-9_-]+)")
    def device_forget(self, did, query):
        self.lib.forget_device(did)
        self._send(200, {"ok": True})

    @route("GET", r"/api/wishlist")
    def wishlist(self, query):
        """Story links to fetch later (oldest first); the extensions download them."""
        self._send(200, self.lib.wishlist())

    @route("POST", r"/api/wishlist")
    def wishlist_add(self, query):
        """``{url, title?, source?}`` → ``{site, sid, added}`` or ``{site, sid, saved_id}`` (already saved)."""
        p = self._json_body()
        self._send(200, self.lib.wishlist_add(p.get("url"), p.get("title"), p.get("source")))

    @route("DELETE", r"/api/wishlist/(ao3|ffnet)/(\d+)")
    def wishlist_remove(self, site, sid, query):
        self._send(200, {"ok": self.lib.wishlist_remove(site, sid)})

    @route("POST", r"/api/wishlist/(ao3|ffnet)/(\d+)/failed")
    def wishlist_failed(self, site, sid, query):
        """An extension couldn't download it: ``{error}`` (it stays on the list)."""
        self.lib.wishlist_failed(site, sid, self._json_body().get("error"))
        self._send(200, {"ok": True})

    @route("POST", r"/api/crawl/lease")
    def crawl_lease(self, query):
        """``{device}`` → ``{ok, holder}``: only one device runs the crawler at a time."""
        self._send(200, self.lib.crawl_lease(self._json_body().get("device")))

    @route("POST", r"/api/extension/ping")
    def extension_ping(self, query):
        """Sign of life from the extension (``{device: {id, name, version}}``); the answer contains the version
        and settings (e.g. language)."""
        self.lib.set_state("extension_seen", time.time())
        try:
            self.lib.device_seen(self._json_body().get("device"))
        except ValueError:
            pass                                    # older extensions send no body
        self._send(200, {"ok": True, "version": VERSION, "settings": self.lib.get_settings()})



#: web app manifest (``/manifest.webmanifest``)
WEB_MANIFEST = {
    "name": "Fanshelf", "short_name": "Fanshelf", "start_url": "/", "scope": "/", "display": "standalone",
    "background_color": "#f5f1ea", "theme_color": "#7a2e2e",
    "icons": [{"src": "/static/icon-192.png", "sizes": "192x192", "type": "image/png"},
              {"src": "/static/icon-512.png", "sizes": "512x512", "type": "image/png"},
              {"src": "/static/icon.svg", "sizes": "any", "type": "image/svg+xml"}],
}

#: the home network manager (``lan_server.LanManager``), set in ``main``.
LAN = None
