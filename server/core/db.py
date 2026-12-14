"""The library: stories, chapters, matching and links (SQLite).

``Library`` is the only class the HTTP server uses. It is composed of parts:

    db.py              stories, chapters, matching (lookup), crossposts (aliases), settings
    db_series.py       AO3 series
    db_crawl.py        crawler: what is due and check results
    db_maintenance.py  safety copies and cleanups at startup
    db_stats.py        disk usage and words read (statistics page)
    db_user.py         shelves, bookmarks, applying imports
    db_search.py       full-text search (FTS5, otherwise LIKE)
    db_sync.py         reading progress from other devices (KOReader sync)
    schema.py          tables, indexes, migrations

Concurrency: the server handles requests in threads, all sharing *one* SQLite connection.
Every access therefore runs under ``self.lock``. Convention: public methods take the lock themselves,
methods starting with ``_`` expect the caller to hold it already (exception: maintenance at startup).
"""
import json
import sqlite3
import threading
import time

from . import schema, settings
from .db_discover import DiscoverMixin
from .db_crawl import CrawlMixin, SERIES_MAX_AGE  # noqa: F401  (SERIES_MAX_AGE kept for older imports)
from .db_maintenance import MaintenanceMixin
from .db_preview import PreviewMixin
from .db_remote import RemoteMixin
from .db_search import SearchMixin
from .db_series import SeriesMixin
from .db_stats import StatsMixin
from .db_sync import SyncMixin
from .db_user import UserMixin
from .errors import InputError, NotFound
from .match import classify
from .sanitize import count_words, html_to_text, sanitize_html

#: for tests and older imports
DEFAULT_SETTINGS = settings.DEFAULTS

SITES = {"ao3", "ffnet"}
READ_STATES = {"unread", "reading", "read", "dropped"}

#: columns for lists and the single view (without chapter text)
LIST_COLUMNS = ("id, site, sid, url, title, author, author_url, summary, fandoms, rating, "
                "language, status, words, chapters_total, chapter_count, published, updated, "
                "tags, added_at, fetched_at, read_state, favorite, progress_chapter, "
                "progress_pos, seen_chapters, last_opened, last_checked, remote_chapters, check_error, "
                "my_rating, my_note, removed_at, progress_at, progress_device")
#: columns for matching (lookup)
LOOKUP_COLUMNS = "id, site, sid, url, title, author, chapter_count, chapters_total, status, updated, fetched_at"


def _story_row(row):
    """DB row → dict with parsed JSON columns."""
    d = dict(row)
    d["fandoms"] = json.loads(d.get("fandoms") or "[]")
    d["tags"] = json.loads(d.get("tags") or "{}")
    return d


class Library(MaintenanceMixin, SeriesMixin, CrawlMixin, StatsMixin, UserMixin, SearchMixin, SyncMixin, DiscoverMixin,
              PreviewMixin, RemoteMixin):
    """Access to the Fanshelf database. One instance per process."""

    def __init__(self, path):
        """Open or create the database, extend the schema and run the startup maintenance."""
        self.path = str(path)
        self.lock = threading.Lock()
        self.conn = sqlite3.connect(self.path, check_same_thread=False)
        self._settings = None              # cache of get_settings(), reset by update_settings()
        self.conn.row_factory = sqlite3.Row
        schema.apply(self.conn)
        self._fts_init()
        # maintenance (idempotent, see db_maintenance.py)
        self._series_from_tags()
        self._load_fandom_spellings()
        self._canonical_fandoms()
        with self.conn:
            self._preview_cleanup()            # previews nobody opened for two weeks

    def close(self):
        """Close the database connection (the server never does; tests do, so Windows can delete the files)."""
        with self.lock:
            self.conn.close()

    # ================================================================== settings
    def get_settings(self):
        """All settings (defaults overridden by stored values). Cached – settings are read on almost
        every request, but only change through ``update_settings``."""
        with self.lock:
            if self._settings is None:
                rows = self.conn.execute("SELECT key, value FROM settings").fetchall()
                cfg = dict(settings.DEFAULTS)
                cfg.update({r["key"]: json.loads(r["value"]) for r in rows if r["key"] in settings.DEFAULTS})
                self._settings = cfg
            return dict(self._settings)

    def update_settings(self, changes):
        """Change settings (``ValueError`` if invalid) and return the new state."""
        settings.validate(changes)
        with self.lock, self.conn:
            self.conn.executemany("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                                  [(k, json.dumps(v)) for k, v in changes.items()])
            self._settings = None
        return self.get_settings()

    def get_state(self, key, default=None):
        """Internal state (e.g. the last crawler report); stored in ``settings`` with prefix ``_``."""
        with self.lock:
            row = self.conn.execute("SELECT value FROM settings WHERE key=?", ("_" + key,)).fetchone()
        return json.loads(row["value"]) if row else default

    def set_state(self, key, value):
        """Store internal state (e.g. the last crawler report); stored in ``settings`` with prefix ``_``."""
        with self.lock, self.conn:
            self.conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", ("_" + key, json.dumps(value)))

    # ================================================================== reading
    def _aliases(self, story_id=None):
        """``{story_id: [{site, sid, url}]}`` – further sources (crossposts)."""
        q = "SELECT story_id, site, sid, url FROM aliases" + (" WHERE story_id=?" if story_id else "")
        out = {}
        for r in self.conn.execute(q, (story_id,) if story_id else ()):
            out.setdefault(r["story_id"], []).append({"site": r["site"], "sid": r["sid"], "url": r["url"]})
        return out

    def list_stories(self):
        """All stories (newest first) including crossposts and series – for the library."""
        with self.lock:
            rows = self.conn.execute(f"SELECT {LIST_COLUMNS} FROM stories ORDER BY added_at DESC").fetchall()
            aliases = self._aliases()
            series = self._story_series()
            shelves = self._story_shelves()
        out = []
        for row in rows:
            s = _story_row(row)
            s["aliases"] = aliases.get(s["id"], [])
            s["series"] = series.get(s["id"], [])
            s["shelves"] = shelves.get(s["id"], [])
            out.append(s)
        return out

    def get_story(self, story_id):
        """One story with chapter list (without text), crossposts and series incl. previous/next part."""
        with self.lock:
            row = self.conn.execute(f"SELECT {LIST_COLUMNS} FROM stories WHERE id=?", (story_id,)).fetchone()
            if row is None:
                return None
            d = _story_row(row)
            d["chapters"] = [dict(c) for c in self.conn.execute(
                "SELECT idx, title, words FROM chapters WHERE story_id=? ORDER BY idx", (story_id,))]
            d["aliases"] = self._aliases(story_id).get(story_id, [])
            d["series"] = self._series_for_story(story_id)
            d["shelves"] = [r["shelf_id"] for r in self.conn.execute("SELECT shelf_id FROM shelf_stories WHERE story_id=?", (story_id,))]
        return d

    def get_chapter(self, story_id, idx):
        """One chapter with text, or ``None``."""
        with self.lock:
            row = self.conn.execute("SELECT idx, title, html, words FROM chapters WHERE story_id=? AND idx=?",
                                    (story_id, idx)).fetchone()
        return dict(row) if row else None

    def all_chapters(self, story_id):
        """All chapters with text, in order (for the EPUB export)."""
        with self.lock:
            rows = self.conn.execute("SELECT idx, title, html FROM chapters WHERE story_id=? ORDER BY idx",
                                     (story_id,)).fetchall()
        return [dict(r) for r in rows]

    # ================================================================== matching
    def _resolve(self, site, sid):
        """``(story_id, "exact"|"alias")`` for a source – or ``(None, None)``."""
        row = self.conn.execute("SELECT id FROM stories WHERE site=? AND sid=?", (site, str(sid))).fetchone()
        if row:
            return row["id"], "exact"
        row = self.conn.execute("SELECT story_id FROM aliases WHERE site=? AND sid=?", (site, str(sid))).fetchone()
        if row:
            return row["story_id"], "alias"
        return None, None

    def lookup(self, site, sid, title=None, author=None, fandoms=None):
        """Is the story already saved?

        1. directly or as crosspost (``exists: True, via: "exact"|"alias"``)
        2. otherwise – if ``title`` is given – a similar story on the *other* site
           (``match: {type: "strong"|"weak", …}``, see ``match.classify``)
        """
        with self.lock:
            story_id, via = self._resolve(site, sid)
            if story_id:
                row = self.conn.execute(f"SELECT {LOOKUP_COLUMNS} FROM stories WHERE id=?", (story_id,)).fetchone()
                return {"exists": True, "via": via, **dict(row)}
            if not title:
                return {"exists": False}
            rows = self.conn.execute(f"SELECT {LOOKUP_COLUMNS}, fandoms FROM stories WHERE site != ?", (site,)).fetchall()
        page = {"title": title, "author": author, "fandoms": fandoms or []}
        best = None
        for r in rows:
            cand = dict(r)
            cand["fandoms"] = json.loads(cand["fandoms"] or "[]")
            kind = classify(page, cand)
            if kind == "strong":
                return {"exists": False, "match": {"type": kind, **cand}}
            if kind == "weak" and best is None:
                best = {"type": kind, **cand}
        return {"exists": False, "match": best}

    def lookup_many(self, items):
        """Bulk lookup (author/series download): ``{"site:sid": {id, site, chapter_count, via}}`` for existing ones."""
        with self.lock:
            primary = {(r["site"], r["sid"]): r for r in self.conn.execute("SELECT id, site, sid, chapter_count FROM stories")}
            by_id = {r["id"]: r for r in primary.values()}
            alias = {(r["site"], r["sid"]): r["story_id"] for r in self.conn.execute("SELECT site, sid, story_id FROM aliases")}
        out = {}
        for it in items[:5000]:
            key = (it.get("site"), str(it.get("sid") or ""))
            row, via = primary.get(key), "exact"
            if row is None and key in alias:
                row, via = by_id.get(alias[key]), "alias"
            if row is not None:
                out[f"{key[0]}:{key[1]}"] = {"id": row["id"], "site": row["site"], "chapter_count": row["chapter_count"], "via": via}
        return out

    def add_alias(self, story_id, site, sid, url=""):
        """Register (site, sid) as a further source of a story.

        ``True`` = newly linked, ``False`` = it is already the primary source. ``NotFound`` if the story
        doesn't exist, ``ValueError`` if (site, sid) is already a story of its own."""
        if site not in SITES or not str(sid).isdigit():
            raise ValueError("invalid site/sid")
        with self.lock, self.conn:
            if not self.conn.execute("SELECT 1 FROM stories WHERE id=?", (story_id,)).fetchone():
                raise NotFound("story not found", "story_not_found")
            other = self.conn.execute("SELECT id FROM stories WHERE site=? AND sid=?", (site, str(sid))).fetchone()
            if other and other["id"] != story_id:
                raise InputError("this story is already saved separately", "already_separate")
            if other:
                return False
            self.conn.execute("INSERT OR REPLACE INTO aliases (site, sid, story_id, url) VALUES (?,?,?,?)",
                              (site, str(sid), story_id, url or ""))
            self._wishlist_done(site, sid)   # linked to a saved story → nothing left to fetch
        return True

    # ================================================================== writing
    def upsert_story(self, p):
        """Save or update a story (payload see ``docs/ARCHITECTURE.md``).

        - Reading progress, favorite and reading state are kept on updates.
        - If the same story comes from the other site (alias or ``merge_into``), the longer version
          wins: if the new one is shorter, it is only linked (``kept: True``); otherwise it becomes
          the primary source and the old source becomes an alias.
        - HTML is sanitized and fandoms normalized – both *before* the lock (CPU-heavy).

        Returns ``{id, created, chapter_count, new_chapters[, kept, kept_site]}``.
        """
        site = p.get("site")
        sid = str(p.get("sid") or "").strip()
        if site not in SITES or not sid.isdigit():
            raise ValueError("invalid site/sid")
        chapters = p.get("chapters") or []
        if not chapters:
            raise ValueError("no chapters sent")

        chapter_word = "Kapitel" if self.get_settings()["language"] == "de" else "Chapter"
        clean = []
        for i, ch in enumerate(chapters):
            html = sanitize_html(ch.get("html") or "")
            clean.append((i, (ch.get("title") or f"{chapter_word} {i + 1}").strip()[:300], html, count_words(html)))
        texts = {c[0]: html_to_text(c[2]) for c in clean} if self.fts else {}   # for the full-text index
        total = p.get("chapters_total")
        total = int(total) if isinstance(total, (int, float)) or (isinstance(total, str) and total.isdigit()) else None
        now = time.time()
        tags = dict(p.get("tags") or {})

        with self.lock:
            fandoms, original = self._unify_fandoms(p.get("fandoms") or [])
        if original:
            tags["fandom_tags"] = original
        fields = dict(
            url=p.get("url") or "", title=(p.get("title") or "").strip() or f"Untitled {sid}",
            author=(p.get("author") or "").strip(), author_url=p.get("author_url") or "",
            summary=sanitize_html(p.get("summary") or ""),
            fandoms=json.dumps(fandoms, ensure_ascii=False),
            rating=p.get("rating") or "", language=p.get("language") or "",
            status=p.get("status") if p.get("status") in ("complete", "in_progress") else None,
            words=int(p.get("words") or 0) or sum(c[3] for c in clean),
            chapters_total=total, chapter_count=len(clean),
            published=p.get("published") or "", updated=p.get("updated") or "",
            tags=json.dumps(tags, ensure_ascii=False),
            fetched_at=now, last_checked=now, remote_chapters=len(clean), check_error=None,
        )

        with self.lock, self.conn:
            existing = self._find_target(site, sid, p.get("merge_into"))
            if existing and (existing["site"], existing["sid"]) != (site, sid):
                if len(clean) < existing["chapter_count"]:
                    # the stored version is longer → only link, overwrite nothing
                    self.conn.execute("INSERT OR REPLACE INTO aliases (site, sid, story_id, url) VALUES (?,?,?,?)",
                                      (site, sid, existing["id"], fields["url"]))
                    self._preview_take_over(existing["id"], site, sid, False)
                    self._wishlist_done(site, sid)
                    return {"id": existing["id"], "created": False, "kept": True, "kept_site": existing["site"],
                            "chapter_count": existing["chapter_count"], "new_chapters": 0}
                self._switch_primary(existing, site, sid)

            if existing:
                story_id, old_count, created = existing["id"], existing["chapter_count"], False
                self.conn.execute(f"UPDATE stories SET {', '.join(f'{k}=?' for k in fields)} WHERE id=?",
                                  (*fields.values(), story_id))
                self._fts_remove_story(story_id)
                self.conn.execute("DELETE FROM chapters WHERE story_id=?", (story_id,))
            else:
                cols = ["site", "sid", "added_at", *fields]
                cur = self.conn.execute(f"INSERT INTO stories ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                                        (site, sid, now, *fields.values()))
                story_id, old_count, created = cur.lastrowid, 0, True

            self.conn.executemany("INSERT INTO chapters (story_id, idx, title, html, words) VALUES (?,?,?,?,?)",
                                  [(story_id, *c) for c in clean])
            self._fts_add_story(story_id, texts)
            self._preview_take_over(story_id, site, sid, created)     # read before saving → position carries over
            self._wishlist_done(site, sid)                             # fetched from the "to fetch later" list
            if site == "ao3" and "series" in p:
                self._store_series(story_id, p.get("series") or [], p.get("series_info") or [])
            # don't let the progress point past the (possibly shorter) end
            self.conn.execute("UPDATE stories SET progress_chapter = MIN(progress_chapter, ?) WHERE id=?",
                              (len(clean) - 1, story_id))
        return {"id": story_id, "created": created, "chapter_count": len(clean),
                "new_chapters": max(0, len(clean) - old_count)}

    def _find_target(self, site, sid, merge_into):
        """Existing story to save into: explicitly (``merge_into``), by source or by alias."""
        if merge_into is None:
            target, _ = self._resolve(site, sid)
        else:
            target = int(merge_into)
            if not self.conn.execute("SELECT 1 FROM stories WHERE id=?", (target,)).fetchone():
                raise ValueError("merge_into: story not found")
            own, _ = self._resolve(site, sid)
            if own is not None and own != target:
                raise InputError("this story is already saved separately", "already_separate")
        if target is None:
            return None
        return self.conn.execute("SELECT id, site, sid, url, chapter_count FROM stories WHERE id=?", (target,)).fetchone()

    def _switch_primary(self, existing, site, sid):
        """(site, sid) becomes the primary source of the story; the previous primary source becomes an alias."""
        self.conn.execute("DELETE FROM aliases WHERE site=? AND sid=?", (site, sid))
        self.conn.execute("INSERT OR REPLACE INTO aliases (site, sid, story_id, url) VALUES (?,?,?,?)",
                          (existing["site"], existing["sid"], existing["id"], existing["url"]))
        self.conn.execute("UPDATE stories SET site=?, sid=? WHERE id=?", (site, sid, existing["id"]))

    def update_meta(self, story_id, p):
        """Change reading state, favorite, reading progress, own rating and note.

        Allowed: ``read_state``, ``favorite``, ``progress_chapter``, ``progress_pos``, ``my_rating`` (1–5,
        0/null = none), ``my_note`` (max. 5000 characters, empty = delete), ``opened``, ``device`` (origin of the progress).
        ``opened: true`` marks the story as opened: the current chapter count counts as seen
        (for the "+N new" badge), and "unread" becomes "reading"."""
        changes = {}
        if p.get("read_state") in READ_STATES:
            changes["read_state"] = p["read_state"]
        if "favorite" in p:
            changes["favorite"] = 1 if p["favorite"] else 0
        if "progress_chapter" in p:
            changes["progress_chapter"] = max(0, int(p["progress_chapter"]))
        if "progress_pos" in p:
            changes["progress_pos"] = min(1.0, max(0.0, float(p["progress_pos"])))
        if "progress_chapter" in changes or "progress_pos" in changes:
            # for syncing with reading devices: when and where it was last read
            changes["progress_at"] = time.time()
            changes["progress_device"] = str(p.get("device") or "Fanshelf")[:80]
        if "my_rating" in p:
            r = p["my_rating"]
            r = None if r in (None, "", 0) else int(r)
            if r is not None and not 1 <= r <= 5:
                raise ValueError("my_rating must be 1–5 (or 0/null for none)")
            changes["my_rating"] = r
        if "my_note" in p:
            note = str(p["my_note"] or "").strip()
            changes["my_note"] = note[:5000] or None
        opened = bool(p.get("opened"))
        if opened:
            changes["last_opened"] = time.time()
        if not changes:
            return False
        with self.lock, self.conn:
            if opened:
                self.conn.execute("UPDATE stories SET seen_chapters = chapter_count WHERE id=?", (story_id,))
                self.conn.execute("UPDATE stories SET read_state='reading' WHERE id=? AND read_state='unread'", (story_id,))
            cur = self.conn.execute(f"UPDATE stories SET {', '.join(f'{k}=?' for k in changes)} WHERE id=?",
                                    (*changes.values(), story_id))
        return cur.rowcount > 0

    def delete_story(self, story_id):
        """Delete a story with its chapters, crossposts and series links."""
        with self.lock, self.conn:
            self._fts_remove_story(story_id)
            cur = self.conn.execute("DELETE FROM stories WHERE id=?", (story_id,))
        return cur.rowcount > 0

    def delete_stories(self, ids):
        """Delete many stories in one transaction (library: "delete all filtered"). → number deleted.
        Unknown IDs are ignored; all or nothing if something goes wrong."""
        ids = sorted({int(i) for i in ids if isinstance(i, int) and not isinstance(i, bool) and i > 0})
        deleted = 0
        with self.lock, self.conn:
            for story_id in ids:
                self._fts_remove_story(story_id)
                deleted += self.conn.execute("DELETE FROM stories WHERE id=?", (story_id,)).rowcount
        return deleted
