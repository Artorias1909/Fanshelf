"""Crawler support: which stories are due, storing check results.

The actual crawler runs in the Firefox extension (only there can it get past Cloudflare). The server
decides *what* is checked when – so the logic lives in one place and stays testable.
"""
import datetime
import time

#: reload series pages at most this often (seconds).
SERIES_MAX_AGE = 7 * 86400


def parse_date(s):
    """``'2026-11-20'`` → Unix time (UTC), ``None`` for anything else."""
    try:
        return datetime.datetime.strptime((s or "")[:10], "%Y-%m-%d").replace(tzinfo=datetime.timezone.utc).timestamp()
    except ValueError:
        return None


class CrawlMixin:
    """Mixed into ``Library``."""

    @staticmethod
    def check_interval(story, cfg, now):
        """Seconds between two checks of a story – or ``None`` for "never check".

        - complete:     ``crawl_complete_days`` (0 = never)
        - in progress:  ``crawl_interval_min``, but at most daily if the last update is older
                        than ``crawl_stale_days``
        - deleted online (``removed_at``): at most weekly – in case it comes back
        """
        if story.get("removed_at"):
            return 7 * 86400
        if story["status"] == "complete":
            days = cfg["crawl_complete_days"]
            return days * 86400 if days > 0 else None
        interval = cfg["crawl_interval_min"] * 60
        updated = parse_date(story["updated"])
        if updated and now - updated > cfg["crawl_stale_days"] * 86400:
            interval = max(interval, 86400)
        return interval

    def crawl_queue(self, limit=40, now=None):
        """Due stories, longest unchecked first.

        AO3 stories without series info (saved before 2.3) are due once, immediately; stories whose public numbers
        (kudos, hits …) were never read or are older than ``reception_stats_days`` too (``stats_due``).
        Returns ``{total_due, items, series_fetched, series_max_age}``."""
        now = now or time.time()
        cfg = self.get_settings()
        with self.lock:
            rows = self.conn.execute(
                "SELECT id, site, sid, url, title, status, updated, chapter_count, last_checked, "
                "fetched_at, series_checked, removed_at, stats_checked FROM stories ORDER BY COALESCE(last_checked, fetched_at) ASC").fetchall()
        due = []
        for r in rows:
            r = dict(r)
            if r["site"] == "ao3" and r["series_checked"] is None:
                due.append(r)
                continue
            interval = self.check_interval(r, cfg, now)
            last = r["last_checked"] if r["last_checked"] is not None else r["fetched_at"]
            if (interval is not None and last + interval <= now) or self.stats_due(r, cfg, now):
                due.append(r)
        return {"total_due": len(due), "items": due[:limit], "series_fetched": self.series_fetched(),
                "series_max_age": SERIES_MAX_AGE}

    def mark_checked(self, story_id, remote_chapters=None, error=None, series=None, series_info=None, stats=None):
        """Store the result of a check (``stats``: public numbers, see db_reception). ``False`` if the story
        doesn't exist (anymore)."""
        with self.lock, self.conn:
            row = self.conn.execute("SELECT site FROM stories WHERE id=?", (story_id,)).fetchone()
            if not row:
                return False   # e.g. deleted meanwhile – store nothing (would be a foreign key error)
            if stats and not error:
                self._record_stats(story_id, row["site"], stats, remote_chapters)
            if series is not None or series_info:
                self._store_series(story_id, series, series_info)
            now = time.time()
            self.conn.execute(
                "UPDATE stories SET last_checked=?, check_error=?, remote_chapters=COALESCE(?, remote_chapters) WHERE id=?",
                (now, str(error)[:300] if error else None,
                 int(remote_chapters) if remote_chapters is not None else None, story_id))
            # deleted-online watch: "not found" → since when; every successful check clears it again.
            # Other errors (login required, unreadable) say nothing about it and leave removed_at alone.
            if error == "not_found":
                self.conn.execute("UPDATE stories SET removed_at=COALESCE(removed_at, ?) WHERE id=?", (now, story_id))
            elif not error:
                self.conn.execute("UPDATE stories SET removed_at=NULL WHERE id=?", (story_id,))
        return True
