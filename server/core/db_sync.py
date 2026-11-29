"""Sync reading progress between devices (KOReader sync and the reader on the home network).

Flow with KOReader & co.:

1. The device downloads an EPUB through OPDS. When serving it, Fanshelf remembers its document hashes
   (``register_document``): KOReader's binary hash and the hash of the file name.
2. While reading, the device reports ``PUT /syncs/progress`` with hash, XPointer and percentage
   (``kosync_put``). Fanshelf stores the report unchanged and converts it to chapter + share. That
   becomes the story's reading position – the position reported last wins.
3. When a device asks (``kosync_get``), it gets its own exact report back as long as nothing newer was
   read in Fanshelf; otherwise Fanshelf's position as XPointer + percentage.

When reading offline, the device sends its report as soon as it reaches the server again.
"""
import time

from . import kosync


class SyncMixin:
    """Mixed into ``Library``."""

    # ------------------------------------------------------------------ Dokumente
    def register_document(self, story_id, data, filenames, chapters):
        """Remember the hashes of a served EPUB file. Returns the binary hash."""
        now = time.time()
        rows = [(kosync.partial_md5(data), "binary")] + [(kosync.filename_md5(f), "filename") for f in filenames if f]
        with self.lock, self.conn:
            for h, kind in rows:
                self.conn.execute(
                    """INSERT INTO kosync_docs (hash, story_id, kind, chapters, created_at) VALUES (?,?,?,?,?)
                       ON CONFLICT(hash) DO UPDATE SET story_id=excluded.story_id, chapters=excluded.chapters""",
                    (h, story_id, kind, chapters, now))
        return rows[0][0]

    def _doc(self, document):
        """Entry for a document hash or ``None``. Expects the lock."""
        row = self.conn.execute("SELECT story_id, chapters FROM kosync_docs WHERE hash=?", (document,)).fetchone()
        return dict(row) if row else None

    def _words(self, story_id, limit):
        """Words per chapter (the first ``limit`` chapters). Expects the lock."""
        return [r[0] or 0 for r in self.conn.execute(
            "SELECT words FROM chapters WHERE story_id=? AND idx < ? ORDER BY idx", (story_id, limit))]

    # ------------------------------------------------------------------ report from a device
    def kosync_put(self, document, progress, percentage, device, device_id):
        """Store a device's position and – if the book comes from Fanshelf – apply it.

        Returns ``(timestamp, story_id | None)``."""
        document = str(document or "").strip().lower()[:64]
        if not document:
            raise ValueError("document missing")
        progress = str(progress or "")[:2000]
        try:
            percentage = min(1.0, max(0.0, float(percentage or 0)))
        except (TypeError, ValueError):
            raise ValueError("invalid percentage")
        device = str(device or "Reading device")[:80]
        device_id = str(device_id or "")[:80]
        now = time.time()
        with self.lock, self.conn:
            self.conn.execute(
                """INSERT OR REPLACE INTO kosync_progress (document, progress, percentage, device, device_id, timestamp)
                   VALUES (?,?,?,?,?,?)""", (document, progress, percentage, device, device_id, now))
            doc = self._doc(document)
            if not doc:
                return now, None
            sid = doc["story_id"]
            story = self.conn.execute("SELECT chapter_count, status, read_state FROM stories WHERE id=?", (sid,)).fetchone()
            if not story or not story["chapter_count"]:
                return now, None
            n = min(doc["chapters"], story["chapter_count"])
            words = self._words(sid, n)
            chapter = kosync.chapter_of(progress, n)
            pos = None
            if chapter is not None:
                ch = self.conn.execute("SELECT title, html FROM chapters WHERE story_id=? AND idx=?",
                                       (sid, chapter)).fetchone()
                if ch:
                    pos = kosync.pos_in_chapter(progress, ch["title"], ch["html"])
                if pos is None:   # chapter known, estimate the place within it from the percentage
                    pc, pp = kosync.from_percentage(percentage, words)
                    pos = pp if pc == chapter else 0.0
            else:
                chapter, pos = kosync.from_percentage(percentage, words)
            state = story["read_state"]
            at_end = chapter >= story["chapter_count"] - 1 and (pos >= 0.97 or percentage >= 0.995)
            if at_end and story["status"] == "complete":
                state = "read"
            elif state == "unread":
                state = "reading"
            self.conn.execute(
                """UPDATE stories SET progress_chapter=?, progress_pos=?, progress_at=?, progress_device=?,
                   read_state=?, last_opened=? WHERE id=?""",
                (chapter, round(pos, 4), now, device, state, now, sid))
        return now, sid

    # ------------------------------------------------------------------ request from a device
    def kosync_get(self, document):
        """Last position for a document in KOReader's format, or ``{}``."""
        document = str(document or "").strip().lower()[:64]
        with self.lock:
            raw = self.conn.execute("SELECT * FROM kosync_progress WHERE document=?", (document,)).fetchone()
            doc = self._doc(document)
            story = None
            if doc:
                story = self.conn.execute(
                    "SELECT chapter_count, progress_chapter, progress_pos, progress_at, progress_device FROM stories WHERE id=?",
                    (doc["story_id"],)).fetchone()
            newer_here = story and story["progress_at"] and (not raw or story["progress_at"] > raw["timestamp"] + 1)
            if not newer_here:
                if not raw:
                    return {}
                return {"document": document, "progress": raw["progress"], "percentage": raw["percentage"],
                        "device": raw["device"], "device_id": raw["device_id"], "timestamp": int(raw["timestamp"])}
            n = min(doc["chapters"], story["chapter_count"])
            chapter, pos = story["progress_chapter"] or 0, story["progress_pos"] or 0.0
            if chapter >= n:                        # the device has an older version with fewer chapters
                chapter, pos = n - 1, 1.0
            ch = self.conn.execute("SELECT title, html FROM chapters WHERE story_id=? AND idx=?",
                                   (doc["story_id"], chapter)).fetchone()
            words = self._words(doc["story_id"], n)
        xp = kosync.to_xpointer(chapter, pos, ch["title"], ch["html"]) if ch else f"/body/DocFragment[{chapter + 2}]/body"
        return {"document": document, "progress": xp, "percentage": kosync.to_percentage(chapter, pos, words),
                "device": story["progress_device"] or "Fanshelf", "device_id": "fanshelf",
                "timestamp": int(story["progress_at"])}

    def sync_status(self):
        """For the settings: known reading devices and their last report."""
        with self.lock:
            rows = self.conn.execute(
                "SELECT device, MAX(timestamp) AS last FROM kosync_progress GROUP BY device ORDER BY last DESC LIMIT 10")
            return {"devices": [{"device": r["device"], "last": r["last"]} for r in rows]}
