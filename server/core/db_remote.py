"""Fanshelf as a server for several devices ("network mode", see docs/ARCHITECTURE.md → Network mode).

- **Login sessions** for the app in the browser (``sessions``; the cookie holds a random value, the database
  only its SHA-256).
- **Devices**: extensions that report in (``/api/extension/ping`` with ``{device: {id, name}}``) – shown in the
  settings with "last seen".
- **To fetch later** ("Vormerken", ``wishlist``): links sent from a phone or any browser without the extension;
  an extension on a PC/Mac downloads them when it is online. Saving the story removes the entry
  (``upsert_story`` → ``_wishlist_done``).
- **Crawler lease**: with several devices only one checks for new chapters at a time.
"""
import hashlib
import re
import secrets
import threading
import time

from .errors import InputError, NotFound

SESSION_DAYS = 180
LEASE_SECONDS = 15 * 60
_lease_lock = threading.Lock()     # get_state/set_state take the library lock themselves
_AO3 = re.compile(r"archiveofourown\.org/(?:collections/[^/]+/)?works/(\d+)", re.I)
_FFN = re.compile(r"fanfiction\.net/s/(\d+)", re.I)


def story_ref(url):
    """A story link (AO3 / FF.net, also m.fanfiction.net) → (site, sid) or None."""
    s = str(url or "")
    m = _AO3.search(s)
    if m:
        return "ao3", m.group(1)
    m = _FFN.search(s)
    if m:
        return "ffnet", m.group(1)
    return None


def _hash(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class RemoteMixin:
    """Mixed into ``Library``."""

    # ------------------------------------------------------------------ sessions
    def create_session(self, agent=""):
        """New login session → the cookie value (only its hash is stored)."""
        value = secrets.token_urlsafe(32)
        now = time.time()
        with self.lock, self.conn:
            self.conn.execute("DELETE FROM sessions WHERE last_seen < ?", (now - SESSION_DAYS * 86400,))
            self.conn.execute("INSERT INTO sessions (hash, created_at, last_seen, agent) VALUES (?,?,?,?)",
                              (_hash(value), now, now, str(agent or "")[:200]))
        return value

    def check_session(self, value):
        """Valid session? Updates "last seen" at most every 10 minutes."""
        if not value:
            return False
        h, now = _hash(value), time.time()
        with self.lock:
            row = self.conn.execute("SELECT last_seen FROM sessions WHERE hash=?", (h,)).fetchone()
            if not row or row["last_seen"] < now - SESSION_DAYS * 86400:
                return False
            if now - row["last_seen"] > 600:
                with self.conn:
                    self.conn.execute("UPDATE sessions SET last_seen=? WHERE hash=?", (now, h))
        return True

    def end_session(self, value):
        with self.lock, self.conn:
            self.conn.execute("DELETE FROM sessions WHERE hash=?", (_hash(value or ""),))

    def end_all_sessions(self):
        """Log out everywhere (after a password change)."""
        with self.lock, self.conn:
            self.conn.execute("DELETE FROM sessions")

    # ------------------------------------------------------------------ devices (extensions)
    def device_seen(self, device):
        """An extension reported in: ``{id, name}`` (the id is random per installation)."""
        if not isinstance(device, dict):
            return
        did = re.sub(r"[^A-Za-z0-9_-]", "", str(device.get("id") or ""))[:40]
        if not did:
            return
        devices = self.get_state("devices", {}) or {}
        devices[did] = {"name": str(device.get("name") or "")[:80], "seen": time.time(),
                        "version": str(device.get("version") or "")[:20]}
        self.set_state("devices", devices)

    def list_devices(self):
        devices = self.get_state("devices", {}) or {}
        return sorted(({"id": k, **v} for k, v in devices.items()), key=lambda d: -d.get("seen", 0))

    def forget_device(self, did):
        devices = self.get_state("devices", {}) or {}
        devices.pop(str(did), None)
        self.set_state("devices", devices)

    # ------------------------------------------------------------------ to fetch later ("Vormerken")
    def wishlist_add(self, url, title="", source=""):
        """Remember a story link for the next extension that comes online.
        → ``{site, sid, added}`` – or ``{site, sid, saved_id}`` if the story is in the library already."""
        ref = story_ref(url)
        if not ref:
            raise InputError("no AO3 or FanFiction.net story link", "bad_story_link")
        site, sid = ref
        with self.lock:
            story_id, _via = self._resolve(site, sid)
            if story_id:
                return {"site": site, "sid": sid, "saved_id": story_id}
            with self.conn:
                cur = self.conn.execute(
                    "INSERT OR IGNORE INTO wishlist (site, sid, url, title, source, added_at) VALUES (?,?,?,?,?,?)",
                    (site, sid, str(url)[:500], str(title or "")[:300], str(source or "")[:40], time.time()))
        return {"site": site, "sid": sid, "added": cur.rowcount == 1}

    def wishlist(self):
        """Links still to fetch. Entries that are in the library by now – saved directly or as a crosspost of a
        story from the other site – are removed (otherwise an extension would queue them again and again)."""
        with self.lock, self.conn:
            rows = self.conn.execute("SELECT site, sid, url, title, source, added_at, tries, last_error "
                                     "FROM wishlist ORDER BY added_at").fetchall()
            out = []
            for r in rows:
                if self._resolve(r["site"], r["sid"])[0]:
                    self._wishlist_done(r["site"], r["sid"])
                else:
                    out.append(dict(r))
        return out

    def wishlist_remove(self, site, sid):
        with self.lock, self.conn:
            n = self.conn.execute("DELETE FROM wishlist WHERE site=? AND sid=?", (site, str(sid))).rowcount
        if not n:
            raise NotFound("not on the list", "wishlist_missing")
        return True

    def wishlist_failed(self, site, sid, error):
        """An extension couldn't download it (shown in the library; it tries again later)."""
        with self.lock, self.conn:
            self.conn.execute("UPDATE wishlist SET tries = tries + 1, last_error=? WHERE site=? AND sid=?",
                              (str(error or "")[:200], site, str(sid)))

    def _wishlist_done(self, site, sid):
        """After saving (inside ``upsert_story``'s lock and transaction)."""
        self.conn.execute("DELETE FROM wishlist WHERE site=? AND sid=?", (site, str(sid)))

    # ------------------------------------------------------------------ crawler lease
    def crawl_lease(self, device):
        """May this device run the crawler now? Only one device at a time; a lease lasts 15 minutes and is
        renewed by its holder. → ``{ok, holder}``"""
        device = re.sub(r"[^A-Za-z0-9_-]", "", str(device or ""))[:40] or "unknown"
        now = time.time()
        with _lease_lock:
            lease = self.get_state("crawl_lease", {}) or {}
            if lease.get("device") not in (None, device) and lease.get("until", 0) > now:
                return {"ok": False, "holder": lease.get("device")}
            self.set_state("crawl_lease", {"device": device, "until": now + LEASE_SECONDS})
        return {"ok": True, "holder": device}
