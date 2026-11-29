"""AO3 series: store, list, determine previous/next part."""
import json
import time


class SeriesMixin:
    """Mixed into ``Library``. Methods starting with ``_`` expect the caller to hold ``self.lock``."""

    def _store_series(self, story_id, series, series_info):
        """Store series links and series info.

        series:      ``[{id, name, part}]`` – all series of this story (replaces existing links,
                     placeholders included). ``None`` = leave the links alone.
        series_info: ``[{id, name, total, complete, works: [{sid, title, author}]}]`` – content of the series pages.
        """
        now = time.time()
        if series is not None:
            self.conn.execute("DELETE FROM story_series WHERE story_id=?", (story_id,))
            for x in series:
                if not str(x.get("id", "")).isdigit():
                    continue
                part = x.get("part")
                self.conn.execute("INSERT OR REPLACE INTO story_series (story_id, series_id, name, part) VALUES (?,?,?,?)",
                                  (story_id, str(x["id"]), str(x.get("name") or "")[:300],
                                   part if isinstance(part, int) else None))
            self.conn.execute("UPDATE stories SET series_checked=? WHERE id=?", (now, story_id))
        for info in series_info or []:
            if not str(info.get("id", "")).isdigit():
                continue
            works = [{"sid": str(w.get("sid")), "title": str(w.get("title") or "")[:300],
                      "author": str(w.get("author") or "")[:200], "part": i + 1}
                     for i, w in enumerate(info.get("works") or []) if str(w.get("sid", "")).isdigit()]
            total = info.get("total")
            self.conn.execute("INSERT OR REPLACE INTO series (id, name, total, complete, works, fetched_at) VALUES (?,?,?,?,?,?)",
                              (str(info["id"]), str(info.get("name") or "")[:300],
                               total if isinstance(total, int) else len(works),
                               1 if info.get("complete") else 0, json.dumps(works, ensure_ascii=False), now))

    def series_fetched(self):
        """``{series_id: fetched_at}`` – so the crawler knows which series pages are outdated."""
        with self.lock:
            return {r["id"]: r["fetched_at"] for r in self.conn.execute("SELECT id, fetched_at FROM series")}

    def _ao3_story_index(self):
        """AO3 work ID → story ID, directly or through an alias (crosspost with FF.net as primary source)."""
        idx = {r["sid"]: r["id"] for r in self.conn.execute("SELECT id, sid FROM stories WHERE site='ao3'")}
        for r in self.conn.execute("SELECT sid, story_id FROM aliases WHERE site='ao3'"):
            idx.setdefault(r["sid"], r["story_id"])
        return idx

    def _series_details(self, only_ids=None):
        """Series with all parts (``works``, sorted) and ``saved`` (number of saved parts).

        only_ids: only compute these series (e.g. when opening a story) – otherwise all series
        that at least one story belongs to."""
        cond, args = "", ()
        if only_ids is not None:
            if not only_ids:
                return {}
            cond = f" WHERE series_id IN ({','.join('?' * len(only_ids))})"
            args = tuple(only_ids)
        links = self.conn.execute("SELECT story_id, series_id, name, part FROM story_series" + cond, args).fetchall()
        if not links:
            return {}
        ids = {link["series_id"] for link in links}
        infos = {r["id"]: r for r in self.conn.execute(
            f"SELECT * FROM series WHERE id IN ({','.join('?' * len(ids))})", tuple(ids))}
        idx = self._ao3_story_index()

        out = {}
        for link in links:
            ser = out.get(link["series_id"])
            if ser is None:
                info = infos.get(link["series_id"])
                ser = out[link["series_id"]] = {
                    "id": link["series_id"], "name": (info and info["name"]) or link["name"],
                    "total": info and info["total"], "complete": bool(info and info["complete"]),
                    "fetched_at": info and info["fetched_at"],
                    "works": json.loads(info["works"]) if info else [], "_parts": {}}
            ser["_parts"][link["story_id"]] = link["part"]
        for ser in out.values():
            for w in ser["works"]:
                w["story_id"] = idx.get(w["sid"])
            listed = {w["story_id"] for w in ser["works"] if w["story_id"]}
            # saved parts that are not (yet) in the series list (e.g. placeholder series)
            for story_id, part in ser.pop("_parts").items():
                if story_id not in listed:
                    ser["works"].append({"sid": None, "title": None, "part": part, "story_id": story_id})
            ser["works"].sort(key=lambda w: w.get("part") or 9999)
            ser["saved"] = sum(1 for w in ser["works"] if w.get("story_id"))
        return out

    def list_series(self):
        """All series (sorted by name) for ``GET /api/series``."""
        with self.lock:
            details = self._series_details()
        return sorted(details.values(), key=lambda x: (x["name"] or "").lower())

    def _series_for_story(self, story_id):
        """Series of a story with part number, previous and next part (for the reader)."""
        linked = [r["series_id"] for r in self.conn.execute(
            "SELECT series_id FROM story_series WHERE story_id=?", (story_id,))]
        out = []
        neighbour = lambda w: w and {k: w.get(k) for k in ("sid", "title", "part", "story_id")}
        for ser in self._series_details(linked).values():
            works = ser["works"]
            i = next((n for n, w in enumerate(works) if w.get("story_id") == story_id), None)
            if i is None:
                continue
            out.append({"id": ser["id"], "name": ser["name"], "part": works[i].get("part"), "total": ser["total"],
                        "complete": ser["complete"],
                        "prev": neighbour(works[i - 1]) if i > 0 else None,
                        "next": neighbour(works[i + 1]) if i + 1 < len(works) else None})
        return out

    def _story_series(self, story_id=None):
        """``{story_id: [{id, name, part, total, complete}]}`` – short info for the library cards."""
        q = ("SELECT ss.story_id, ss.series_id, COALESCE(se.name, ss.name) AS name, ss.part, se.total, se.complete "
             "FROM story_series ss LEFT JOIN series se ON se.id = ss.series_id")
        rows = self.conn.execute(q + (" WHERE ss.story_id=?" if story_id else ""), (story_id,) if story_id else ()).fetchall()
        out = {}
        for r in rows:
            out.setdefault(r["story_id"], []).append({"id": r["series_id"], "name": r["name"], "part": r["part"],
                                                      "total": r["total"], "complete": bool(r["complete"])})
        return out
