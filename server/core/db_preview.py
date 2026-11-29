"""Read before saving ("preview"): stories that are open in the reader but not in the library.

The extension loads a story's pages (AO3: the whole work at once, FF.net: chapter by chapter, when the reader
needs it) and sends them here; the reader reads them from here like a saved story. Nothing of it shows up in
the library, statistics, search or backups' story count. When the story is saved (the normal download through
the queue), ``upsert_story`` takes over the reading position and removes the preview; the queue can take the
chapters already loaded from FF.net (``preview_seed``) instead of loading them again.

Previews nobody opened for ``PREVIEW_DAYS`` days are removed (on startup and whenever a new one is stored).
HTML is sanitized on the way in, exactly like saved chapters.
"""
import json
import time

from .errors import InputError, NotFound
from .sanitize import count_words, sanitize_html

SITES = ("ao3", "ffnet")
PREVIEW_DAYS = 14
MAX_CHAPTERS = 2000
#: metadata fields taken over from the extension (the rest of a story object is ignored)
META_FIELDS = ("url", "title", "author", "author_url", "summary", "fandoms", "rating", "language", "status",
               "words", "chapters_total", "published", "updated", "tags")


def _key(site, sid):
    sid = str(sid or "").strip()
    if site not in SITES or not sid.isdigit():
        raise InputError("invalid site/sid", "bad_story")
    return site, sid


class PreviewMixin:
    """Mixed into ``Library``."""

    # ------------------------------------------------------------------ storing (extension)
    def put_preview(self, site, sid, p):
        """Store metadata and/or chapters of a preview.

        ``p``: ``{title, author, …, chapter_titles: [...], chapter_count, chapters: [{index, title, html}]}``
        (``index`` 0-based). Missing metadata keeps the stored one; chapters are added or replaced.
        → ``{site, sid, chapter_count, cached: [indexes]}``
        """
        site, sid = _key(site, sid)
        meta = {k: p[k] for k in META_FIELDS if k in p}
        titles = p.get("chapter_titles")
        if titles is not None and not (isinstance(titles, list) and len(titles) <= MAX_CHAPTERS):
            raise InputError("chapter_titles must be a list", "bad_preview")
        count = p.get("chapter_count")
        clean = []
        for ch in p.get("chapters") or []:
            try:
                idx = int(ch.get("index"))
            except (TypeError, ValueError, AttributeError):
                raise InputError("chapter index missing", "bad_preview") from None
            if not 0 <= idx < MAX_CHAPTERS:
                raise InputError("chapter index out of range", "bad_preview")
            html = sanitize_html(ch.get("html") or "")
            clean.append((site, sid, idx, str(ch.get("title") or "")[:300], html, count_words(html)))
        now = time.time()
        with self.lock, self.conn:
            self._preview_cleanup(now)
            row = self.conn.execute("SELECT meta, titles, chapter_count FROM preview_stories WHERE site=? AND sid=?",
                                    (site, sid)).fetchone()
            if row is None and not meta.get("title"):
                raise InputError("the first part of a preview needs the metadata", "bad_preview")
            old_meta = json.loads(row["meta"]) if row else {}
            old_meta.update(meta)
            titles = [str(x)[:300] for x in titles] if titles is not None else (json.loads(row["titles"]) if row else [])
            if isinstance(count, int) and 0 < count <= MAX_CHAPTERS:
                pass
            elif titles:
                count = len(titles)
            else:
                count = row["chapter_count"] if row else max([c[2] for c in clean], default=0) + 1
            self.conn.execute(
                "INSERT INTO preview_stories (site, sid, meta, titles, chapter_count, created_at, accessed_at) "
                "VALUES (?,?,?,?,?,?,?) ON CONFLICT(site, sid) DO UPDATE SET meta=excluded.meta, titles=excluded.titles, "
                "chapter_count=excluded.chapter_count, accessed_at=excluded.accessed_at",
                (site, sid, json.dumps(old_meta, ensure_ascii=False), json.dumps(titles, ensure_ascii=False), count, now, now))
            self.conn.executemany("INSERT OR REPLACE INTO preview_chapters (site, sid, idx, title, html, words) "
                                  "VALUES (?,?,?,?,?,?)", clean)
            cached = [r[0] for r in self.conn.execute(
                "SELECT idx FROM preview_chapters WHERE site=? AND sid=? ORDER BY idx", (site, sid))]
        return {"site": site, "sid": sid, "chapter_count": count, "cached": cached}

    # ------------------------------------------------------------------ reading (reader)
    def get_preview(self, site, sid):
        """The preview as the reader needs it (shaped like ``get_story``) – or ``{saved_id}`` if the story is
        in the library by now (directly or as a crosspost). ``NotFound`` if nothing was loaded yet."""
        site, sid = _key(site, sid)
        with self.lock:
            story_id, _via = self._resolve(site, sid)
            if story_id:
                return {"saved_id": story_id}
            row = self.conn.execute("SELECT * FROM preview_stories WHERE site=? AND sid=?", (site, sid)).fetchone()
            if not row:
                raise NotFound("not loaded yet", "preview_missing")
            ch = {r["idx"]: dict(r) for r in self.conn.execute(
                "SELECT idx, title, words FROM preview_chapters WHERE site=? AND sid=?", (site, sid))}
            with self.conn:
                self.conn.execute("UPDATE preview_stories SET accessed_at=? WHERE site=? AND sid=?", (time.time(), site, sid))
        meta = json.loads(row["meta"])
        titles = json.loads(row["titles"])
        count = row["chapter_count"] or len(titles) or 1
        word = "Kapitel" if self.get_settings()["language"] == "de" else "Chapter"
        chapters = []
        for i in range(count):
            title = (titles[i] if i < len(titles) else "") or (ch[i]["title"] if i in ch else "") or f"{word} {i + 1}"
            chapters.append({"idx": i, "title": title, "words": ch[i]["words"] if i in ch else None, "cached": i in ch})
        return {
            "preview": True, "id": None, "site": site, "sid": sid,
            "url": meta.get("url") or "", "title": meta.get("title") or "", "author": meta.get("author") or "",
            "author_url": meta.get("author_url") or "", "summary": meta.get("summary") or "",
            "fandoms": meta.get("fandoms") or [], "rating": meta.get("rating") or "",
            "language": meta.get("language") or "", "status": meta.get("status") or "in_progress",
            "words": meta.get("words") or 0, "chapters_total": meta.get("chapters_total"),
            "published": meta.get("published") or "", "updated": meta.get("updated") or "",
            "tags": meta.get("tags") or {}, "series": [], "aliases": [],
            "chapter_count": count, "chapters": chapters,
            "progress_chapter": min(row["progress_chapter"] or 0, count - 1), "progress_pos": row["progress_pos"] or 0,
            "created_at": row["created_at"], "accessed_at": row["accessed_at"],
        }

    def get_preview_chapter(self, site, sid, idx):
        """One chapter ``{index, title, html}`` – ``NotFound(chapter_missing)`` if the extension hasn't loaded it."""
        site, sid = _key(site, sid)
        with self.lock:
            r = self.conn.execute("SELECT idx, title, html FROM preview_chapters WHERE site=? AND sid=? AND idx=?",
                                  (site, sid, int(idx))).fetchone()
        if not r:
            raise NotFound("chapter not loaded yet", "chapter_missing")
        return {"index": r["idx"], "title": r["title"], "html": r["html"]}

    def set_preview_progress(self, site, sid, chapter, pos):
        """Reading position in a preview (taken over when the story is saved)."""
        site, sid = _key(site, sid)
        with self.lock, self.conn:
            n = self.conn.execute("UPDATE preview_stories SET progress_chapter=?, progress_pos=?, accessed_at=? "
                                  "WHERE site=? AND sid=?",
                                  (max(0, int(chapter)), min(1.0, max(0.0, float(pos))), time.time(), site, sid)).rowcount
        if not n:
            raise NotFound("no such preview", "preview_missing")
        return True

    def list_previews(self):
        """Open previews (newest first) for the library's "Read, not saved" row."""
        with self.lock:
            rows = self.conn.execute(
                "SELECT p.site, p.sid, p.meta, p.chapter_count, p.progress_chapter, p.progress_pos, p.accessed_at, "
                "(SELECT COUNT(*) FROM preview_chapters c WHERE c.site=p.site AND c.sid=p.sid) AS cached "
                "FROM preview_stories p ORDER BY p.accessed_at DESC").fetchall()
        out = []
        for r in rows:
            m = json.loads(r["meta"])
            out.append({"site": r["site"], "sid": r["sid"], "title": m.get("title") or "", "author": m.get("author") or "",
                        "fandoms": m.get("fandoms") or [], "words": m.get("words") or 0, "status": m.get("status") or "",
                        "chapter_count": r["chapter_count"], "cached": r["cached"],
                        "progress_chapter": r["progress_chapter"] or 0, "progress_pos": r["progress_pos"] or 0,
                        "accessed_at": r["accessed_at"]})
        return out

    def delete_preview(self, site, sid):
        """Close a preview ("forget it")."""
        site, sid = _key(site, sid)
        with self.lock, self.conn:
            self._preview_drop(site, sid)
        return True

    def preview_seed(self, site, sid):
        """Chapters an FF.net download can take over: the uninterrupted run from chapter 1, but never the last
        one known (the download loads at least one page itself – it carries the current metadata).
        → ``{chapter_count, chapters: [{title, html}]}``"""
        site, sid = _key(site, sid)
        with self.lock:
            row = self.conn.execute("SELECT chapter_count, titles FROM preview_stories WHERE site=? AND sid=?", (site, sid)).fetchone()
            if not row:
                return {"chapter_count": 0, "chapters": []}
            rows = self.conn.execute("SELECT idx, title, html FROM preview_chapters WHERE site=? AND sid=? ORDER BY idx",
                                     (site, sid)).fetchall()
        titles = json.loads(row["titles"] or "[]")
        chapters = []
        for r in rows:
            if r["idx"] != len(chapters) or len(chapters) >= (row["chapter_count"] or 0) - 1:
                break
            title = r["title"] or (titles[r["idx"]] if r["idx"] < len(titles) else "")
            chapters.append({"title": title, "html": r["html"]})
        return {"chapter_count": row["chapter_count"], "chapters": chapters}

    # ------------------------------------------------------------------ internals
    def _preview_drop(self, site, sid):
        """Remove a preview (call inside the lock and a transaction)."""
        self.conn.execute("DELETE FROM preview_chapters WHERE site=? AND sid=?", (site, sid))
        self.conn.execute("DELETE FROM preview_stories WHERE site=? AND sid=?", (site, sid))

    def _preview_take_over(self, story_id, site, sid, created):
        """After saving (inside ``upsert_story``'s lock and transaction): a new story starts at the preview's
        reading position; the preview is removed either way."""
        row = self.conn.execute("SELECT progress_chapter, progress_pos FROM preview_stories WHERE site=? AND sid=?",
                                (site, sid)).fetchone()
        if not row:
            return
        if created and (row["progress_chapter"] or row["progress_pos"]):
            self.conn.execute("UPDATE stories SET progress_chapter=?, progress_pos=?, progress_at=?, "
                              "progress_device='Fanshelf' WHERE id=?",
                              (row["progress_chapter"] or 0, row["progress_pos"] or 0, time.time(), story_id))
        self._preview_drop(site, sid)

    def _preview_cleanup(self, now=None):
        """Remove previews nobody opened for ``PREVIEW_DAYS`` days (call inside the lock)."""
        limit = (now or time.time()) - PREVIEW_DAYS * 86400
        old = self.conn.execute("SELECT site, sid FROM preview_stories WHERE accessed_at < ?", (limit,)).fetchall()
        for r in old:
            self._preview_drop(r["site"], r["sid"])
        return len(old)
