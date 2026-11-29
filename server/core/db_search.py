"""Full-text search in all chapters.

Prefers SQLite FTS5 (word search with ranking): ``chapters_fts`` is a *contentless* index – it stores no
text of its own, only the search index, so the database doesn't double in size. The row ID in the index
is the chapter's ``rowid``. ``search`` builds the snippet around the match from the chapter itself.

If SQLite has no FTS5 with ``contentless_delete`` (3.43+), ``search`` uses LIKE – slower and without
ranking, but with the same results for simple terms.

Existing libraries get the index at startup in a background thread (in small batches, so the server
keeps answering meanwhile). Until it is done, ``search`` uses LIKE.
"""
import re
import threading
import time

from .errors import InputError
from .sanitize import html_to_text

#: chapters per batch while building the index (the lock is released briefly in between).
BATCH = 50
#: characters before/after the match in the snippet.
CONTEXT = 90


def parse_query(q):
    """Search text → list of terms/phrases. "Quoted text" stays together.

    >>> parse_query('Harry "time turner" Snape')
    ['Harry', 'time turner', 'Snape']
    """
    q = str(q or "").replace("„", '"').replace("“", '"').replace("”", '"')
    terms = [a or b for a, b in re.findall(r'"([^"]+)"|(\S+)', q)]
    return [t.strip() for t in terms if t.strip()][:12]


def fts_expression(terms):
    """Terms → safe FTS5 query (all must occur; quotes escaped)."""
    return " AND ".join('"' + t.replace('"', '""') + '"' for t in terms)


def snippet(text, terms):
    """Snippet around the first match → ``{before, match, after}`` (plain text; the interface highlights)."""
    low = text.lower()
    best = None
    for t in terms:
        i = low.find(t.lower())
        if i >= 0 and (best is None or i < best[0]):
            best = (i, len(t))
    if best is None:
        return {"before": "", "match": "", "after": text[:2 * CONTEXT] + ("…" if len(text) > 2 * CONTEXT else "")}
    i, n = best
    start, end = max(0, i - CONTEXT), min(len(text), i + n + CONTEXT)
    return {"before": ("…" if start else "") + text[start:i], "match": text[i:i + n],
            "after": text[i + n:end] + ("…" if end < len(text) else "")}


class SearchMixin:
    """Mixed into ``Library``."""

    def _fts_init(self):
        """Create the index if SQLite supports it. Sets ``self.fts`` (available) and ``self.fts_ready`` (complete)."""
        self.fts, self.fts_ready, self.fts_progress = False, False, None
        try:
            self.conn.execute("CREATE VIRTUAL TABLE IF NOT EXISTS chapters_fts USING fts5("
                              "text, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2')")
            self.conn.commit()
            self.fts = True
        except Exception:   # sqlite3.OperationalError: no FTS5 or too old
            self.fts = False
            return
        indexed = self.conn.execute("SELECT value FROM settings WHERE key='_fts_complete'").fetchone()
        self.fts_ready = bool(indexed)

    # ------------------------------------------------------------------ upkeep (called with the lock held)
    def _fts_remove_story(self, story_id):
        """Remove a story's index entries (before deleting/replacing its chapters). Expects the lock."""
        if self.fts:
            self.conn.execute("DELETE FROM chapters_fts WHERE rowid IN (SELECT rowid FROM chapters WHERE story_id=?)", (story_id,))

    def _fts_add_story(self, story_id, texts):
        """Index a story's chapters. texts: idx → plain text. Expects the lock."""
        if not self.fts:
            return
        rows = [(r["rowid"], texts.get(r["idx"], "")) for r in
                self.conn.execute("SELECT rowid, idx FROM chapters WHERE story_id=?", (story_id,))]
        self.conn.executemany("INSERT OR REPLACE INTO chapters_fts (rowid, text) VALUES (?, ?)", rows)

    # ------------------------------------------------------------------ building in the background
    def start_fts_backfill(self):
        """Build the index for all chapters (once, in the background). Without FTS5 or when done: nothing."""
        if not self.fts or self.fts_ready:
            return None

        def work():
            with self.lock:
                total = self.conn.execute("SELECT COUNT(*) FROM chapters").fetchone()[0]
                self.conn.execute("DELETE FROM chapters_fts")
                self.conn.commit()
            done, last = 0, 0
            self.fts_progress = {"done": 0, "total": total}
            while True:
                with self.lock:
                    rows = self.conn.execute("SELECT rowid, html FROM chapters WHERE rowid > ? ORDER BY rowid LIMIT ?",
                                             (last, BATCH)).fetchall()
                if not rows:
                    break
                data = [(r["rowid"], html_to_text(r["html"])) for r in rows]   # CPU-heavy → without the lock
                with self.lock, self.conn:
                    self.conn.executemany("INSERT OR REPLACE INTO chapters_fts (rowid, text) VALUES (?, ?)", data)
                last = rows[-1]["rowid"]
                done += len(rows)
                self.fts_progress = {"done": done, "total": total}
                time.sleep(0.01)     # leave room for other requests
            with self.lock, self.conn:
                self.conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('_fts_complete', ?)", (str(time.time()),))
            self.fts_ready, self.fts_progress = True, None

        t = threading.Thread(target=work, name="fts-backfill", daemon=True)
        t.start()
        return t

    # ------------------------------------------------------------------ search
    def search(self, q, limit=60):
        """Full-text search across all chapters.

        Returns: ``{mode: "fts"|"like", building: {done, total}|None, terms, results: [
            {story_id, title, author, chapter, chapter_title, snippet: {before, match, after}}]}``
        With FTS sorted by relevance, otherwise by story/chapter.
        """
        terms = parse_query(q)
        if not terms or all(len(t) < 2 for t in terms):
            raise InputError("search term too short", "search_too_short")
        limit = max(1, min(int(limit), 200))
        use_fts = self.fts and self.fts_ready
        with self.lock:
            if use_fts:
                rows = self.conn.execute(
                    """SELECT c.story_id, c.idx, c.title AS chapter_title, c.html, s.title, s.author
                       FROM chapters_fts f JOIN chapters c ON c.rowid = f.rowid JOIN stories s ON s.id = c.story_id
                       WHERE chapters_fts MATCH ? ORDER BY f.rank LIMIT ?""", (fts_expression(terms), limit)).fetchall()
            else:
                cond = " AND ".join("c.html LIKE ?" for _ in terms)
                rows = self.conn.execute(
                    f"""SELECT c.story_id, c.idx, c.title AS chapter_title, c.html, s.title, s.author
                        FROM chapters c JOIN stories s ON s.id = c.story_id WHERE {cond}
                        ORDER BY s.title COLLATE NOCASE, c.idx LIMIT ?""", (*[f"%{t}%" for t in terms], limit)).fetchall()
        results = []
        for r in rows:
            text = html_to_text(r["html"])
            if not use_fts and not all(t.lower() in text.lower() for t in terms):
                continue    # LIKE only matched markup (e.g. an attribute)
            results.append({"story_id": r["story_id"], "title": r["title"], "author": r["author"], "chapter": r["idx"],
                            "chapter_title": r["chapter_title"], "snippet": snippet(text, terms)})
        return {"mode": "fts" if use_fts else "like", "building": self.fts_progress, "terms": terms, "results": results}
