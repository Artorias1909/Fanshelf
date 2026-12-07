"""Read access on the home network: ``LanHandler`` (private networks only, read-only routes, password via HTTP
Basic Auth; with ``lan_sync`` also reading progress and the KOReader sync) and ``LanManager``, which starts,
stops and reports the second server when the settings change.
"""
import base64
import hashlib
import re
import secrets
import socket
import threading
import time
from urllib.parse import urlparse

from . import security
from .http_api import KOSYNC_ROUTES, Handler
from .runtime import Server

#: writing routes the home network server additionally serves with ``lan_sync`` (reading progress only).
LAN_SYNC = KOSYNC_ROUTES | {"story_progress"}
_KOSYNC_PATH = re.compile(r"(?:/kosync)?/(?:healthcheck|users/|syncs/)")
#: routes the home network server serves – read-only, nothing with tokens or changing settings.
LAN_SAFE = {"page_library", "page_reader", "page_stats", "static", "health", "settings_get", "stories_list",
            "story_get", "chapter_get", "story_epub", "series_list", "search", "shelves_list", "bookmarks_of_story",
            "bookmarks_all", "opds_feed", "crawl_status", "stats", "story_reception"}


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
