"""The user's own data: shelves, bookmarks and applying imports.

Shelves are freely named collections ("Comfort reads", "Later"); a story can be on several.
Bookmarks remember chapter + scroll position, optionally with a note and quoted text.
Imports (AO3 history, FF.net favorites …) come from the extension; ``apply_import`` applies them to
existing stories.
"""
import time

from .errors import InputError, NotFound

#: reading states by "strength" – an import never downgrades (read stays read).
_STATE_RANK = {"unread": 0, "dropped": 1, "reading": 2, "read": 3}


class UserMixin:
    """Mixed into ``Library``."""

    # ================================================================== shelves
    def list_shelves(self):
        """All shelves with their story count: ``[{id, name, count}]`` (by position, then name)."""
        with self.lock:
            return [dict(r) for r in self.conn.execute(
                """SELECT s.id, s.name, COUNT(ss.story_id) AS count FROM shelves s
                   LEFT JOIN shelf_stories ss ON ss.shelf_id = s.id
                   GROUP BY s.id ORDER BY s.position, s.name COLLATE NOCASE""")]

    def _shelf_by_name(self, name, create=False):
        """Shelf ID for a name (case-insensitive); with ``create`` it is created. Expects the lock."""
        name = str(name or "").strip()[:80]
        if not name:
            raise InputError("shelf name missing", "shelf_name_missing")
        row = self.conn.execute("SELECT id FROM shelves WHERE name=? COLLATE NOCASE", (name,)).fetchone()
        if row:
            return row["id"]
        if not create:
            return None
        pos = self.conn.execute("SELECT COALESCE(MAX(position), 0) + 1 FROM shelves").fetchone()[0]
        return self.conn.execute("INSERT INTO shelves (name, position, created_at) VALUES (?,?,?)",
                                 (name, pos, time.time())).lastrowid

    def create_shelf(self, name):
        """Create a shelf (if the name exists, the existing one is returned) → ``{id, name}``."""
        with self.lock, self.conn:
            sid = self._shelf_by_name(name, create=True)
            return dict(self.conn.execute("SELECT id, name FROM shelves WHERE id=?", (sid,)).fetchone())

    def rename_shelf(self, shelf_id, name):
        """Rename a shelf. ``ValueError`` for an empty or taken name, ``NotFound`` without shelf."""
        name = str(name or "").strip()[:80]
        if not name:
            raise InputError("shelf name missing", "shelf_name_missing")
        with self.lock, self.conn:
            other = self.conn.execute("SELECT id FROM shelves WHERE name=? COLLATE NOCASE AND id != ?", (name, shelf_id)).fetchone()
            if other:
                raise InputError("a shelf with this name already exists", "shelf_exists")
            if not self.conn.execute("UPDATE shelves SET name=? WHERE id=?", (name, shelf_id)).rowcount:
                raise NotFound("shelf not found", "shelf_not_found")

    def delete_shelf(self, shelf_id):
        """Delete a shelf (the stories stay)."""
        with self.lock, self.conn:
            if not self.conn.execute("DELETE FROM shelves WHERE id=?", (shelf_id,)).rowcount:
                raise NotFound("shelf not found", "shelf_not_found")

    def set_shelf(self, story_id, shelf_id, member):
        """Put a story on a shelf (``member=True``) or take it off."""
        with self.lock, self.conn:
            if not self.conn.execute("SELECT 1 FROM stories WHERE id=?", (story_id,)).fetchone():
                raise NotFound("story not found", "story_not_found")
            if not self.conn.execute("SELECT 1 FROM shelves WHERE id=?", (shelf_id,)).fetchone():
                raise NotFound("shelf not found", "shelf_not_found")
            if member:
                self.conn.execute("INSERT OR IGNORE INTO shelf_stories (shelf_id, story_id, added_at) VALUES (?,?,?)",
                                  (shelf_id, story_id, time.time()))
            else:
                self.conn.execute("DELETE FROM shelf_stories WHERE shelf_id=? AND story_id=?", (shelf_id, story_id))

    def _story_shelves(self):
        """Story ID → list of shelf IDs (for ``list_stories``). Expects the lock."""
        out = {}
        for r in self.conn.execute("SELECT story_id, shelf_id FROM shelf_stories"):
            out.setdefault(r["story_id"], []).append(r["shelf_id"])
        return out

    # ================================================================== bookmarks
    def list_bookmarks(self, story_id=None):
        """Bookmarks of one story (by chapter/position) or all (newest first, with title)."""
        with self.lock:
            if story_id is not None:
                rows = self.conn.execute("SELECT * FROM bookmarks WHERE story_id=? ORDER BY chapter, pos", (story_id,))
            else:
                rows = self.conn.execute("""SELECT b.*, s.title FROM bookmarks b JOIN stories s ON s.id = b.story_id
                                            ORDER BY b.created_at DESC""")
            return [dict(r) for r in rows]

    def add_bookmark(self, story_id, chapter, pos=0, note=None, quote=None):
        """Create a bookmark → the new bookmark. The chapter must exist."""
        chapter = int(chapter)
        pos = min(1.0, max(0.0, float(pos or 0)))
        with self.lock, self.conn:
            if not self.conn.execute("SELECT 1 FROM chapters WHERE story_id=? AND idx=?", (story_id, chapter)).fetchone():
                raise NotFound("chapter not found", "chapter_not_found")
            bid = self.conn.execute(
                "INSERT INTO bookmarks (story_id, chapter, pos, note, quote, created_at) VALUES (?,?,?,?,?,?)",
                (story_id, chapter, pos, (str(note).strip()[:2000] or None) if note else None,
                 (str(quote).strip()[:1000] or None) if quote else None, time.time())).lastrowid
            return dict(self.conn.execute("SELECT * FROM bookmarks WHERE id=?", (bid,)).fetchone())

    def update_bookmark(self, bookmark_id, note):
        """Change a bookmark's note (empty = delete the note)."""
        with self.lock, self.conn:
            if not self.conn.execute("UPDATE bookmarks SET note=? WHERE id=?",
                                     (str(note or "").strip()[:2000] or None, bookmark_id)).rowcount:
                raise NotFound("bookmark not found", "bookmark_not_found")

    def delete_bookmark(self, bookmark_id):
        """Delete a bookmark."""
        with self.lock, self.conn:
            if not self.conn.execute("DELETE FROM bookmarks WHERE id=?", (bookmark_id,)).rowcount:
                raise NotFound("bookmark not found", "bookmark_not_found")

    # ================================================================== import
    def apply_import(self, items, read_state=None, favorite=False, shelf=None):
        """Apply imported entries to existing stories.

        items: ``[{site, sid, last_visited?}]`` – found directly or through crossposts.
        read_state: reading state for all found ones; never downgraded (read stays read).
        favorite:   mark all found ones as favorite.
        shelf:      shelf name – created if needed, all found ones are put on it.
        ``last_visited`` (Unix time, AO3 history) is taken over as "last opened" if newer.

        Returns: ``{matched, changed, missing: [{site, sid}], shelf_id}``.
        """
        if read_state is not None and read_state not in _STATE_RANK:
            raise ValueError("invalid reading state")
        matched, changed, missing = 0, 0, []
        with self.lock, self.conn:
            shelf_id = self._shelf_by_name(shelf, create=True) if shelf else None
            now = time.time()
            for it in items[:10000]:
                site, sid = it.get("site"), str(it.get("sid") or "")
                story_id, _ = self._resolve(site, sid)
                if not story_id:
                    missing.append({"site": site, "sid": sid})
                    continue
                matched += 1
                row = self.conn.execute("SELECT read_state, favorite, last_opened FROM stories WHERE id=?", (story_id,)).fetchone()
                sets = {}
                if read_state and _STATE_RANK[read_state] > _STATE_RANK.get(row["read_state"], 0):
                    sets["read_state"] = read_state
                if favorite and not row["favorite"]:
                    sets["favorite"] = 1
                visited = it.get("last_visited")
                if isinstance(visited, (int, float)) and 0 < visited <= now + 86400 and visited > (row["last_opened"] or 0):
                    sets["last_opened"] = float(visited)
                if sets:
                    self.conn.execute(f"UPDATE stories SET {', '.join(f'{k}=?' for k in sets)} WHERE id=?", (*sets.values(), story_id))
                if shelf_id:
                    cur = self.conn.execute("INSERT OR IGNORE INTO shelf_stories (shelf_id, story_id, added_at) VALUES (?,?,?)",
                                            (shelf_id, story_id, now))
                    if cur.rowcount:
                        sets["shelf"] = True
                changed += bool(sets)
        return {"matched": matched, "changed": changed, "missing": missing, "shelf_id": shelf_id}
