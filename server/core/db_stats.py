"""Statistics only the server can compute: disk usage and exact words read.

Everything that can be derived from the story list (fandoms, pairings, authors, reading state …)
is computed by the statistics page itself from ``GET /api/stories`` – so there is no duplicated logic.
"""
import glob
import os


def _size(path):
    """File size in bytes, 0 if the file doesn't exist."""
    try:
        return os.path.getsize(path)
    except OSError:
        return 0


class StatsMixin:
    """Mixed into ``Library``."""

    def storage_stats(self, largest=5):
        """Disk usage and reading progress in words.

        Returns::

            {db_bytes, wal_bytes, backup_bytes, backups, text_bytes, chapters,
             words_read, chapters_read, largest: [{id, title, bytes, chapters}]}

        - ``db_bytes``: database file incl. WAL/SHM (what is really on disk)
        - ``text_bytes``: pure chapter text (HTML) – the rest is metadata, indexes and free pages
        - ``words_read``: read stories completely, started ones up to the current position
          (chapters before it + share of the current chapter according to the scroll position)
        """
        wal = _size(self.path + "-wal") + _size(self.path + "-shm")
        # one-time safety copies (e.g. before the fandom cleanup) + daily backups
        backups = sorted(glob.glob(glob.escape(self.path) + ".*.bak"))
        backups += sorted(glob.glob(os.path.join(glob.escape(os.path.dirname(os.path.abspath(self.path))), "backups", "library-*.db")))
        with self.lock:
            text_bytes, chapters = self.conn.execute(
                "SELECT COALESCE(SUM(LENGTH(CAST(html AS BLOB))), 0), COUNT(*) FROM chapters").fetchone()
            read = self.conn.execute(
                """SELECT COALESCE(SUM(c.words), 0), COUNT(*) FROM chapters c JOIN stories s ON s.id = c.story_id
                   WHERE s.read_state = 'read' OR (s.read_state IN ('reading', 'dropped') AND c.idx < s.progress_chapter)""").fetchone()
            partial = self.conn.execute(
                """SELECT COALESCE(SUM(c.words * s.progress_pos), 0) FROM chapters c JOIN stories s ON s.id = c.story_id
                   WHERE s.read_state IN ('reading', 'dropped') AND c.idx = s.progress_chapter""").fetchone()[0]
            big = self.conn.execute(
                """SELECT s.id, s.title, SUM(LENGTH(CAST(c.html AS BLOB))) AS bytes, COUNT(*) AS chapters
                   FROM chapters c JOIN stories s ON s.id = c.story_id GROUP BY s.id ORDER BY bytes DESC LIMIT ?""",
                (largest,)).fetchall()
        return {
            "db_bytes": _size(self.path) + wal, "wal_bytes": wal,
            "backup_bytes": sum(_size(b) for b in backups), "backups": len(backups),
            "text_bytes": text_bytes, "chapters": chapters,
            "words_read": int(read[0] + partial), "chapters_read": read[1],
            "largest": [dict(r) for r in big],
        }
