"""Maintenance at startup: safety copies and one-time data cleanups.

All steps are idempotent – they only change what doesn't fit yet and can run on every start.
They are called from ``Library.__init__`` (before the first request, hence without the lock).
"""
import json
import os
import re
import sqlite3

from .fandoms import canonical_list

_PART_OF = re.compile(r"\s*Part\s+([\d,]+)\s+of\s+(.+?)\s*$", re.I)
_SLUG = re.compile(r"[^a-z0-9]+")


class MaintenanceMixin:
    """Mixed into ``Library``; expects ``self.conn`` and ``self.path``."""

    # ------------------------------------------------------------------ safety copy
    def _backup(self, label):
        """Copy of the database as ``<db>.<label>.bak`` – only the first time (an existing one stays)."""
        if self.path == ":memory:":
            return
        target = f"{self.path}.{label}.bak"
        if os.path.exists(target):
            return
        dst = sqlite3.connect(target)
        with dst:
            self.conn.backup(dst)
        dst.close()

    # ------------------------------------------------------------------ fandoms
    def _load_fandom_spellings(self):
        """Remember the spellings in use (``{lowercase: spelling}``) for new stories.

        Read once at startup instead of on every save; ``_unify_fandoms`` keeps the map up to date."""
        self._fandom_spelling = {}
        for (raw,) in self.conn.execute("SELECT fandoms FROM stories"):
            for f in canonical_list(json.loads(raw or "[]")):
                self._fandom_spelling.setdefault(f.lower(), f)

    def _unify_fandoms(self, raw):
        """Raw fandom list → ``(normalized, original or None if unchanged)``.

        A name already known keeps its existing spelling ("harry potter" → "Harry Potter")."""
        raw = [str(f) for f in (raw or []) if str(f).strip()]
        canon = [self._fandom_spelling.setdefault(f.lower(), f) for f in canonical_list(raw)]
        return canon, (raw if canon != raw else None)

    def _canonical_fandoms(self):
        """Convert existing stories to main names ("Harry Potter - J. K. Rowling" → "Harry Potter").

        The original tag moves to ``tags.fandom_tags``. Before the first change the database is
        copied (``*.before-fandom-cleanup.bak``)."""
        changed = False
        for row_id, raw_json, tags_json in self.conn.execute("SELECT id, fandoms, tags FROM stories").fetchall():
            canon, original = self._unify_fandoms(json.loads(raw_json or "[]"))
            if original is None:
                continue
            if not changed:
                self._backup("before-fandom-cleanup")
                changed = True
            tags = json.loads(tags_json or "{}")
            tags.setdefault("fandom_tags", original)
            self.conn.execute("UPDATE stories SET fandoms=?, tags=? WHERE id=?",
                              (json.dumps(canon, ensure_ascii=False), json.dumps(tags, ensure_ascii=False), row_id))
        self.conn.commit()

    # ------------------------------------------------------------------ series
    def _series_from_tags(self):
        """Older AO3 stories (before 2.3): derive the series from the stored text "Part 3 of NAME".

        Creates a placeholder ``name:<slug>`` until the crawler fetches the real series (with AO3 ID
        and all parts) – then ``_store_series`` replaces the link."""
        rows = self.conn.execute(
            "SELECT id, tags FROM stories WHERE site='ao3' AND series_checked IS NULL "
            "AND id NOT IN (SELECT story_id FROM story_series)").fetchall()
        for row_id, tags_json in rows:
            for text in (json.loads(tags_json or "{}").get("series") or []):
                m = _PART_OF.match(text or "")
                if not m:
                    continue
                name = m.group(2)
                key = "name:" + _SLUG.sub("-", name.lower()).strip("-")
                self.conn.execute("INSERT OR IGNORE INTO story_series (story_id, series_id, name, part) VALUES (?,?,?,?)",
                                  (row_id, key, name, int(m.group(1).replace(",", ""))))
        self.conn.commit()
