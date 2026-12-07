"""Reception: how a story is received by its readers.

Two sources, both loaded by the extension (only it can reach AO3/FF.net):

1. **Public numbers** – AO3: kudos, hits, comments, bookmarks; FF.net: reviews, favs, follows. They come with every
   download and crawler check and are kept as a history in ``story_stats`` (one row per change).
   ``reception_metrics`` turns them into comparable figures: kudos per 100 hits (approval), comments per chapter
   (engagement), bookmarks per kudos (worth keeping), each as a percentile *among the stories in this library* on
   the same site – approval only against stories of a similar length, because AO3 counts a hit for every chapter
   opened, so long stories have fewer kudos per hit by nature.
2. **Comments/reviews** – loaded on request (button in the reader) and evaluated by a local LLM
   (``reception_llm.py``). The state of an evaluation lives in ``reception_analysis``:
   ``requested`` (waiting for the extension to load comments) → ``queued`` (waiting for the LLM) → ``running`` →
   ``done`` | ``error``.
"""
import hashlib
import json
import time

#: numbers per site (anything else in a payload is ignored)
STAT_FIELDS = {"ao3": ("kudos", "hits", "comments", "bookmarks"), "ffnet": ("reviews", "favs", "follows")}
ALL_STAT_FIELDS = ("kudos", "hits", "comments", "bookmarks", "reviews", "favs", "follows")
#: chapter buckets for the approval comparison (upper bounds)
BUCKETS = ((1, "1"), (5, "2–5"), (15, "6–15"), (40, "16–40"), (10 ** 9, "41+"))
#: fewer stories than this in a comparison group → compare with the whole site instead (or not at all)
MIN_PEERS = 5
MAX_COMMENTS_PER_REQUEST = 3000
MAX_COMMENT_CHARS = 4000


def _int(v):
    """Non-negative int or None."""
    if isinstance(v, bool):
        return None
    try:
        n = int(v)
    except (TypeError, ValueError):
        return None
    return n if n >= 0 else None


def bucket(chapters):
    """Chapter count → label of its length group."""
    n = max(1, int(chapters or 1))
    for upper, label in BUCKETS:
        if n <= upper:
            return label
    return BUCKETS[-1][1]


def percentile(value, values):
    """Share (0–100) of ``values`` that ``value`` beats; ties count half. ``None`` without a comparison."""
    if value is None or len(values) < MIN_PEERS:
        return None
    below = sum(1 for v in values if v < value)
    equal = sum(1 for v in values if v == value)
    return round(100 * (below + 0.5 * max(0, equal - 1)) / max(1, len(values) - 1))


def raw_metrics(site, row):
    """One stats row → the comparable figures (``None`` where a number is missing)."""
    ch = max(1, row.get("chapters") or 1)
    if site == "ao3":
        kudos, hits = row.get("kudos"), row.get("hits")
        return {
            "popularity": kudos,
            "approval": round(100 * kudos / hits, 3) if kudos is not None and hits else None,   # kudos per 100 hits
            "engagement": round(row["comments"] / ch, 3) if row.get("comments") is not None else None,
            "keep": round(row["bookmarks"] / kudos, 4) if row.get("bookmarks") is not None and kudos else None,
        }
    favs, follows = row.get("favs"), row.get("follows")
    both = (favs or 0) + (follows or 0)
    return {
        "popularity": both if favs is not None or follows is not None else None,
        # favourites among everyone who keeps the story: people who mark it a favourite liked it, followers wait
        "approval": round(100 * (favs or 0) / both, 3) if both else None,
        "engagement": round(row["reviews"] / ch, 3) if row.get("reviews") is not None else None,
        "keep": None,
    }


def _comment_id(site, c):
    """FF.net reviews have no ID on the page: a stable hash of author, time and text."""
    if site == "ao3" and str(c.get("cid") or "").isdigit():
        return str(c["cid"])
    raw = f"{c.get('author') or ''}|{c.get('posted') or ''}|{(c.get('text') or '')[:200]}"
    return "h" + hashlib.sha1(raw.encode("utf-8", "replace")).hexdigest()[:16]


def _author_key(site, author_url):
    """Who is the story's author, as the comments name them: AO3 user name, FF.net user ID."""
    url = author_url or ""
    if site == "ao3" and "/users/" in url:
        return url.split("/users/", 1)[1].split("/", 1)[0].lower()
    if site == "ffnet" and "/u/" in url:
        return url.split("/u/", 1)[1].split("/", 1)[0]
    return None


class ReceptionMixin:
    """Mixed into ``Library``."""

    # ------------------------------------------------------------------ numbers
    def _record_stats(self, story_id, site, stats, chapters=None, now=None):
        """Store the public numbers of a story (caller holds the lock). A new row only when something changed."""
        if not isinstance(stats, dict) or site not in STAT_FIELDS:
            return False
        vals = {k: _int(stats.get(k)) for k in STAT_FIELDS[site]}
        if all(v is None for v in vals.values()):
            return False
        now = now or time.time()
        chapters = _int(chapters)
        self.conn.execute("UPDATE stories SET stats_checked=? WHERE id=?", (now, story_id))
        last = self.conn.execute("SELECT * FROM story_stats WHERE story_id=? ORDER BY at DESC LIMIT 1", (story_id,)).fetchone()
        if last and last["site"] == site and all(last[k] == v for k, v in vals.items()) and \
                (chapters is None or last["chapters"] == chapters):
            return False
        cols = ["story_id", "at", "site", "chapters", *vals]
        self.conn.execute(f"INSERT OR REPLACE INTO story_stats ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                          (story_id, now, site, chapters, *vals.values()))
        return True

    def record_stats(self, story_id, site, stats, chapters=None):
        """Public version of ``_record_stats`` (takes the lock)."""
        with self.lock, self.conn:
            if not self.conn.execute("SELECT 1 FROM stories WHERE id=?", (story_id,)).fetchone():
                return False
            return self._record_stats(story_id, site, stats, chapters)

    def _latest_stats(self):
        """``{story_id: row}`` – the newest numbers of every story (caller holds the lock)."""
        rows = self.conn.execute(
            "SELECT s.* FROM story_stats s JOIN (SELECT story_id, MAX(at) AS at FROM story_stats GROUP BY story_id) m "
            "ON s.story_id = m.story_id AND s.at = m.at").fetchall()
        return {r["story_id"]: dict(r) for r in rows}

    def reception_metrics(self):
        """``{story_id: {site, stats, figures, pct, group}}`` for every story with numbers.

        ``figures``: popularity, approval, engagement, keep (see ``raw_metrics``); ``pct``: the same as percentiles
        within this library (site; approval: site + length group, FF.net: site + complete/in progress)."""
        with self.lock:
            latest = self._latest_stats()
            meta = {r["id"]: dict(r) for r in self.conn.execute("SELECT id, status, chapter_count FROM stories")}
        items = {}
        for sid, row in latest.items():
            if sid not in meta:
                continue
            row["chapters"] = row.get("chapters") or meta[sid]["chapter_count"]
            site = row["site"]
            group = bucket(row["chapters"]) if site == "ao3" else (meta[sid]["status"] or "in_progress")
            items[sid] = {"site": site, "group": group, "figures": raw_metrics(site, row),
                          "stats": {k: row.get(k) for k in ("at", "chapters", *STAT_FIELDS[site])}}
        # comparison values
        by_site, by_group = {}, {}
        for it in items.values():
            for k, v in it["figures"].items():
                if v is not None:
                    by_site.setdefault((it["site"], k), []).append(v)
                    if k == "approval":
                        by_group.setdefault((it["site"], it["group"]), []).append(v)
        for it in items.values():
            pct, f = {}, it["figures"]
            for k, v in f.items():
                if k == "approval":
                    peers = by_group.get((it["site"], it["group"]), [])
                    it["compared"] = "group" if len(peers) >= MIN_PEERS else "site"
                    if len(peers) < MIN_PEERS:
                        peers = by_site.get((it["site"], k), [])
                    it["peers"] = len(peers)
                else:
                    peers = by_site.get((it["site"], k), [])
                pct[k] = percentile(v, peers)
            it["pct"] = pct
        return items

    def stats_history(self, story_id, limit=60):
        """The numbers of one story over time, oldest first."""
        with self.lock:
            rows = self.conn.execute("SELECT * FROM story_stats WHERE story_id=? ORDER BY at DESC LIMIT ?",
                                     (story_id, limit)).fetchall()
        return [{k: r[k] for k in ("at", "site", "chapters", *ALL_STAT_FIELDS) if r[k] is not None or k in ("at", "site")}
                for r in reversed(rows)]

    def stats_due(self, story, cfg, now):
        """Are the public numbers of this story due although its chapters are not? (crawler, see db_crawl)."""
        if story.get("removed_at"):
            return False
        if story.get("stats_checked") is None:
            return True                       # never read (saved before 4.10) → once
        days = cfg.get("reception_stats_days", 30)
        return days > 0 and now - story["stats_checked"] > days * 86400

    # ------------------------------------------------------------------ comments
    def store_comments(self, story_id, site, comments, complete=True):
        """Store comments/reviews loaded by the extension (known ones are kept) and queue the evaluation.

        ``comments``: ``[{cid?, parent?, chapter?, author?, user?, posted?, text}]``.
        Returns ``{added, total, status}``; ``None`` if the story doesn't exist."""
        if site not in STAT_FIELDS:
            raise ValueError("invalid site")
        now = time.time()
        with self.lock, self.conn:
            story = self.conn.execute("SELECT id, author_url, site FROM stories WHERE id=?", (story_id,)).fetchone()
            if story is None:
                return None
            # the author's key for the site the comments come from (crossposts: the primary source's URL may differ)
            author_url = story["author_url"] if story["site"] == site else ""
            me = _author_key(site, author_url)
            rows = []
            for c in (comments or [])[:MAX_COMMENTS_PER_REQUEST]:
                if not isinstance(c, dict):
                    continue
                text = " ".join(str(c.get("text") or "").split())[:MAX_COMMENT_CHARS] if site == "ffnet" else \
                    "\n".join(line.strip() for line in str(c.get("text") or "").splitlines() if line.strip())[:MAX_COMMENT_CHARS]
                if not text:
                    continue
                user = str(c.get("user") or "").lower()
                rows.append((story_id, site, _comment_id(site, c), str(c.get("parent") or "")[:20] or None,
                             _int(c.get("chapter")), str(c.get("author") or "")[:120] or None,
                             1 if (me and user and user == me) or c.get("by_author") is True else 0,
                             str(c.get("posted") or "")[:40] or None, text, now))
            before = self.conn.total_changes
            self.conn.executemany(
                "INSERT OR IGNORE INTO reception_comments (story_id, site, cid, parent, chapter, author, by_author, posted, "
                "text, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?)", rows)
            added = self.conn.total_changes - before
            total = self.conn.execute("SELECT COUNT(*) FROM reception_comments WHERE story_id=?", (story_id,)).fetchone()[0]
            # an evaluation follows if one was asked for (or already exists and should be renewed)
            cur = self.conn.execute("SELECT status FROM reception_analysis WHERE story_id=?", (story_id,)).fetchone()
            status = cur["status"] if cur else None
            if cur and status in ("requested", "done", "error"):
                status = "queued" if total else "error"
                self.conn.execute(
                    "UPDATE reception_analysis SET status=?, comments_at=?, progress=NULL, error=? WHERE story_id=?",
                    (status, now, None if total else "no_comments", story_id))
        if status == "queued":
            self._reception_wake()
        return {"added": added, "total": total, "status": status, "complete": bool(complete)}

    def comment_summary(self, story_id):
        """How many comments are stored, from how many readers, the author's replies, per chapter."""
        with self.lock:
            r = self.conn.execute(
                "SELECT COUNT(*) AS n, SUM(by_author) AS mine, COUNT(DISTINCT author) AS readers, MAX(fetched_at) AS at "
                "FROM reception_comments WHERE story_id=?", (story_id,)).fetchone()
            chapters = [dict(x) for x in self.conn.execute(
                "SELECT chapter, COUNT(*) AS n FROM reception_comments WHERE story_id=? AND by_author=0 "
                "GROUP BY chapter ORDER BY chapter", (story_id,))]
        return {"count": r["n"] or 0, "by_author": r["mine"] or 0, "readers": r["readers"] or 0, "fetched_at": r["at"],
                "per_chapter": chapters}

    def comments_for_analysis(self, story_id):
        """Story context and all stored comments (for the LLM), in reading order."""
        with self.lock:
            s = self.conn.execute("SELECT id, title, author, fandoms, tags, summary, chapter_count FROM stories WHERE id=?",
                                  (story_id,)).fetchone()
            if s is None:
                return None
            rows = self.conn.execute(
                "SELECT cid, parent, chapter, author, by_author, posted, text FROM reception_comments WHERE story_id=? "
                "ORDER BY COALESCE(chapter, 0), rowid", (story_id,)).fetchall()
        story = dict(s)
        story["fandoms"] = json.loads(story["fandoms"] or "[]")
        story["tags"] = json.loads(story["tags"] or "{}")
        return {"story": story, "comments": [dict(r) for r in rows]}

    def delete_comments(self, story_id):
        """Forget the comments and the evaluation of a story."""
        with self.lock, self.conn:
            self.conn.execute("DELETE FROM reception_comments WHERE story_id=?", (story_id,))
            cur = self.conn.execute("DELETE FROM reception_analysis WHERE story_id=?", (story_id,))
        return cur.rowcount > 0

    # ------------------------------------------------------------------ evaluation state
    def request_reception(self, story_id):
        """Ask for an evaluation: the extension loads the comments next (``requested``)."""
        now = time.time()
        with self.lock, self.conn:
            if not self.conn.execute("SELECT 1 FROM stories WHERE id=?", (story_id,)).fetchone():
                return None
            self.conn.execute(
                "INSERT INTO reception_analysis (story_id, status, requested_at) VALUES (?, 'requested', ?) "
                "ON CONFLICT(story_id) DO UPDATE SET status = CASE WHEN status = 'running' THEN status ELSE 'requested' END, "
                "requested_at = excluded.requested_at, error = NULL", (story_id, now))
        return self.reception_state(story_id)

    def reanalyze(self, story_id):
        """Evaluate the stored comments again without loading them (e.g. after changing the model)."""
        with self.lock, self.conn:
            n = self.conn.execute("SELECT COUNT(*) FROM reception_comments WHERE story_id=?", (story_id,)).fetchone()[0]
            if not n:
                return None
            self.conn.execute(
                "INSERT INTO reception_analysis (story_id, status, requested_at) VALUES (?, 'queued', ?) "
                "ON CONFLICT(story_id) DO UPDATE SET status='queued', requested_at=excluded.requested_at, error=NULL, "
                "progress=NULL", (story_id, time.time()))
        self._reception_wake()
        return self.reception_state(story_id)

    def reception_state(self, story_id):
        """The evaluation row of a story (result parsed) or ``None``."""
        with self.lock:
            r = self.conn.execute("SELECT * FROM reception_analysis WHERE story_id=?", (story_id,)).fetchone()
        if r is None:
            return None
        d = dict(r)
        d["result"] = json.loads(d["result"]) if d["result"] else None
        return d

    def reception_queue(self, limit=1, now=None):
        """Stories whose comments the extension should load: asked for in the reader, or (``reception_refresh``)
        evaluated before and the public comment count has grown a lot since. Oldest request first."""
        now = now or time.time()
        cfg = self.get_settings()
        with self.lock, self.conn:
            if cfg.get("reception_refresh"):
                latest = self._latest_stats()
                for r in self.conn.execute("SELECT story_id, base_comments, finished_at FROM reception_analysis "
                                           "WHERE status='done'").fetchall():
                    st = latest.get(r["story_id"]) or {}
                    count = st.get("comments") if st.get("comments") is not None else st.get("reviews")
                    base = r["base_comments"] or 0
                    if count is not None and count >= base + 20 and count >= base * 1.25 and \
                            now - (r["finished_at"] or 0) > 7 * 86400:
                        self.conn.execute("UPDATE reception_analysis SET status='requested', requested_at=? WHERE story_id=?",
                                          (now, r["story_id"]))
            rows = self.conn.execute(
                "SELECT s.id, s.site, s.sid, s.title, s.author_url, s.chapter_count FROM reception_analysis a "
                "JOIN stories s ON s.id = a.story_id WHERE a.status='requested' ORDER BY a.requested_at LIMIT ?",
                (limit,)).fetchall()
        return [dict(r) for r in rows]

    def reception_failed(self, story_id, error):
        """The extension could not load the comments: note it (the button in the reader can ask again)."""
        with self.lock, self.conn:
            cur = self.conn.execute("UPDATE reception_analysis SET status='error', error=? WHERE story_id=? AND status='requested'",
                                    (str(error)[:300], story_id))
        return cur.rowcount > 0

    def next_analysis_job(self):
        """Take the oldest queued evaluation (→ ``running``) or ``None``."""
        with self.lock, self.conn:
            r = self.conn.execute("SELECT story_id FROM reception_analysis WHERE status='queued' "
                                  "ORDER BY requested_at LIMIT 1").fetchone()
            if r is None:
                return None
            self.conn.execute("UPDATE reception_analysis SET status='running', progress=NULL WHERE story_id=?", (r["story_id"],))
        return r["story_id"]

    def analysis_progress(self, story_id, done, total):
        with self.lock, self.conn:
            self.conn.execute("UPDATE reception_analysis SET progress=? WHERE story_id=?", (f"{done}/{total}", story_id))

    def finish_analysis(self, story_id, result=None, error=None, model=None):
        """Store the result (or the error) of an evaluation."""
        now = time.time()
        with self.lock, self.conn:
            latest = self.conn.execute("SELECT comments, reviews FROM story_stats WHERE story_id=? ORDER BY at DESC LIMIT 1",
                                       (story_id,)).fetchone()
            base = None
            if latest is not None:
                base = latest["comments"] if latest["comments"] is not None else latest["reviews"]
            if error:
                self.conn.execute("UPDATE reception_analysis SET status='error', error=?, progress=NULL, finished_at=? "
                                  "WHERE story_id=?", (str(error)[:300], now, story_id))
            else:
                self.conn.execute(
                    "UPDATE reception_analysis SET status='done', result=?, model=?, used=?, total=?, base_comments=?, "
                    "error=NULL, progress=NULL, finished_at=? WHERE story_id=?",
                    (json.dumps(result, ensure_ascii=False), model, result.get("used"), result.get("total"), base, now, story_id))

    def reset_running_analyses(self):
        """At startup: evaluations interrupted by a restart start again."""
        with self.lock, self.conn:
            self.conn.execute("UPDATE reception_analysis SET status='queued', progress=NULL WHERE status='running'")

    def _reception_wake(self):
        """Tell the LLM worker there is work (set by ``reception_llm.start_worker``)."""
        ev = getattr(self, "reception_event", None)
        if ev is not None:
            ev.set()

    # ------------------------------------------------------------------ one story, everything
    def story_reception(self, story_id):
        """Everything for the reader's "Reception" box."""
        metrics = self.reception_metrics().get(story_id)
        state = self.reception_state(story_id)
        cfg = self.get_settings()
        return {"metrics": metrics, "history": self.stats_history(story_id), "comments": self.comment_summary(story_id),
                "analysis": state, "llm": bool(cfg.get("llm_url") and cfg.get("llm_model"))}
