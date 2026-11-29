"""Discover: taste profile, "not interested", saved searches and their hits.

The logic (what is hidden, which URLs are loaded) is in ``taste.py``; this mixin stores things and applies the
logic to lists the extension has loaded (``filter_items``).
"""
import json
import time

from . import taste as T
from .errors import InputError, NotFound

SITES = ("ao3", "ffnet")


class DiscoverMixin:
    """Mixed into ``Library``."""

    # ================================================================== taste profile
    def get_taste(self):
        """The taste profile (complete, with defaults)."""
        return T.normalize_taste(self.get_state("taste", {}))

    def set_taste(self, data):
        """Replace the taste profile → the stored (validated) version."""
        taste = T.normalize_taste(data)
        self.set_state("taste", taste)
        return taste

    # ================================================================== not interested
    def list_dismissed(self):
        with self.lock:
            return [dict(r) for r in self.conn.execute(
                "SELECT site, sid, title, author, created_at FROM dismissed ORDER BY created_at DESC")]

    def dismiss(self, item):
        site, sid = item.get("site"), str(item.get("sid") or "")
        if site not in SITES or not sid.isdigit():
            raise InputError("invalid site/sid", "bad_story")
        with self.lock, self.conn:
            self.conn.execute("INSERT OR REPLACE INTO dismissed (site, sid, title, author, created_at) VALUES (?,?,?,?,?)",
                              (site, sid, str(item.get("title") or "")[:300], str(item.get("author") or "")[:200], time.time()))

    def undismiss(self, site, sid):
        with self.lock, self.conn:
            if not self.conn.execute("DELETE FROM dismissed WHERE site=? AND sid=?", (site, sid)).rowcount:
                raise NotFound("not in the list", "not_found")

    # ================================================================== saved searches
    def _search_row(self, r, unseen=0, hits=0):
        return {"id": r["id"], "name": r["name"], "spec": json.loads(r["spec"]), "notify": bool(r["notify"]),
                "interval_days": r["interval_days"], "last_run": r["last_run"], "unseen": unseen, "hits": hits}

    def list_searches(self):
        """``[{id, name, spec, notify, interval_days, last_run, unseen, hits}]`` – unseen = new hits."""
        with self.lock:
            counts = {r["search_id"]: (r["unseen"], r["hits"]) for r in self.conn.execute(
                "SELECT search_id, SUM(seen = 0) AS unseen, COUNT(*) AS hits FROM search_hits GROUP BY search_id")}
            rows = self.conn.execute("SELECT * FROM saved_searches ORDER BY name COLLATE NOCASE").fetchall()
        return [self._search_row(r, *counts.get(r["id"], (0, 0))) for r in rows]

    def get_search(self, search_id):
        with self.lock:
            r = self.conn.execute("SELECT * FROM saved_searches WHERE id=?", (search_id,)).fetchone()
        if not r:
            raise NotFound("search not found", "search_not_found")
        return self._search_row(r)

    def _search_fields(self, data, partial=False):
        out = {}
        if "name" in data or not partial:
            name = str(data.get("name") or "").strip()[:100]
            if not name:
                raise InputError("name missing", "search_name_missing")
            out["name"] = name
        if "spec" in data or not partial:
            out["spec"] = json.dumps(T.normalize_spec(data.get("spec")))
        if "notify" in data:
            out["notify"] = 1 if data.get("notify") else 0
        if "interval_days" in data:
            out["interval_days"] = max(1, min(60, int(data.get("interval_days") or 7)))
        return out

    def create_search(self, data):
        f = self._search_fields(data)
        with self.lock, self.conn:
            new_id = self.conn.execute(
                "INSERT INTO saved_searches (name, spec, notify, interval_days, created_at) VALUES (?,?,?,?,?)",
                (f["name"], f["spec"], f.get("notify", 0), f.get("interval_days", 7), time.time())).lastrowid
        return self.get_search(new_id)

    def update_search(self, search_id, data):
        f = self._search_fields(data, partial=True)
        self.get_search(search_id)
        if f:
            with self.lock, self.conn:
                self.conn.execute(f"UPDATE saved_searches SET {', '.join(k + '=?' for k in f)} WHERE id=?",
                                  (*f.values(), search_id))
                if "spec" in f:      # different search → old hits say nothing any more
                    self.conn.execute("DELETE FROM search_hits WHERE search_id=?", (search_id,))
                    self.conn.execute("UPDATE saved_searches SET last_run=NULL WHERE id=?", (search_id,))
        return self.get_search(search_id)

    def delete_search(self, search_id):
        with self.lock, self.conn:
            if not self.conn.execute("DELETE FROM saved_searches WHERE id=?", (search_id,)).rowcount:
                raise NotFound("search not found", "search_not_found")

    def due_searches(self, limit=1):
        """Saved searches to check now (notify on, interval over) with their URLs → for the extension."""
        now = time.time()
        with self.lock:
            rows = self.conn.execute(
                "SELECT * FROM saved_searches WHERE notify=1 AND (last_run IS NULL OR last_run < ? - interval_days * 86400) "
                "ORDER BY COALESCE(last_run, 0) LIMIT ?", (now, max(1, min(5, limit)))).fetchall()
        taste = self.get_taste()
        out = []
        for r in rows:
            spec = json.loads(r["spec"])
            try:
                out.append({"id": r["id"], "name": r["name"], "requests": T.plan(T.normalize_spec(spec), taste)})
            except InputError:
                continue
        return out

    # ================================================================== planning and filtering
    def plan_searches(self, specs):
        """Specs → ``{"requests": [{url, site, pages, spec}]}`` (spec = index in the input)."""
        if not isinstance(specs, list) or not specs:
            raise InputError("no search", "search_invalid")
        taste = self.get_taste()
        out = []
        for i, spec in enumerate(specs[:8]):
            for req in T.plan(T.normalize_spec(spec), taste):
                out.append({**req, "spec": i})
        return {"requests": out}

    def filter_items(self, items, spec=None, search_id=None, context="discover"):
        """Apply taste, "not interested", the library and the search to a loaded list.

        ``items`` as the extension delivers them (site, sid, title, author, fandoms, preview …).
        → ``{"items": [{key, have, hidden: [[code, detail]], new}], "counts": {...}}``.
        With ``search_id`` the hits are recorded: ``new`` = found for the first time (not on the very first
        run, that only sets the baseline) or still unseen. ``context="check"`` (the extension's background
        check) leaves them unseen so the page shows them as new; otherwise they count as seen now."""
        if not isinstance(items, list):
            raise InputError("items must be a list", "bad_items")
        items = [it for it in items[:3000] if isinstance(it, dict) and it.get("site") in SITES and str(it.get("sid") or "").isdigit()]
        taste = self.get_taste()
        nspec = T.normalize_spec(spec) if spec else None
        search = self.get_search(search_id) if search_id else None
        if search and not nspec:
            nspec = T.normalize_spec(search["spec"])
        have = self.lookup_many([{"site": it["site"], "sid": str(it["sid"])} for it in items])
        with self.lock:
            dismissed = {(r["site"], r["sid"]) for r in self.conn.execute("SELECT site, sid FROM dismissed")}
            known = {}
            if search:
                known = {(r["site"], r["sid"]): r["seen"] for r in self.conn.execute(
                    "SELECT site, sid, seen FROM search_hits WHERE search_id=?", (search_id,))}
        apply_taste = context != "author" or taste["apply_to_authors"]
        out, by_reason = [], {}
        shown = hidden = owned = 0
        fresh = []
        for it in items:
            key = f'{it["site"]}:{it["sid"]}'
            reasons = T.evaluate(it, taste, nspec) if apply_taste else []
            if (it["site"], str(it["sid"])) in dismissed and context != "author":
                reasons.append(["dismissed", ""])
            row = {"key": key, "have": key in have, "hidden": reasons, "new": False}
            if row["have"]:
                owned += 1
            elif reasons:
                hidden += 1
                for code, _ in reasons:
                    by_reason[code] = by_reason.get(code, 0) + 1
            else:
                shown += 1
                if search:
                    k = (it["site"], str(it["sid"]))
                    if k not in known:
                        row["new"] = search["last_run"] is not None
                        fresh.append((k, it))
                    elif known[k] == 0:
                        row["new"] = True
            out.append(row)
        new_count = sum(1 for r in out if r["new"])
        if search:
            now = time.time()
            with self.lock, self.conn:
                baseline = search["last_run"] is None
                seen = 1 if (context != "check" or baseline) else 0
                self.conn.executemany(
                    "INSERT OR IGNORE INTO search_hits (search_id, site, sid, title, author, first_seen, seen) VALUES (?,?,?,?,?,?,?)",
                    [(search_id, k[0], k[1], str(it.get("title") or "")[:300], str(it.get("author") or "")[:200], now, seen)
                     for k, it in fresh])
                if context != "check":
                    self.conn.execute("UPDATE search_hits SET seen=1 WHERE search_id=?", (search_id,))
                self.conn.execute("UPDATE saved_searches SET last_run=? WHERE id=?", (now, search_id))
        return {"items": out, "counts": {"total": len(items), "shown": shown, "hidden": hidden, "have": owned,
                                         "new": new_count, "by_reason": by_reason}}

    def ffn_fandoms(self):
        """FF.net fandoms in the library (for the FF.net search) with a story to resolve their address from."""
        with self.lock:
            rows = self.conn.execute("SELECT sid, fandoms FROM stories WHERE site='ffnet' ORDER BY last_opened DESC").fetchall()
        known = self.get_state("ffn_fandoms", {})
        out = {}
        for r in rows:
            for f in json.loads(r["fandoms"] or "[]"):
                e = out.setdefault(f, {"name": f, "count": 0, "sid": r["sid"], **(known.get(f) or {})})
                e["count"] += 1
        for name, info in known.items():           # fandoms added by address
            out.setdefault(name, {"name": name, "count": 0, "sid": None, **info})
        return sorted(out.values(), key=lambda e: (-e["count"], e["name"].casefold()))

    def remember_ffn_fandom(self, name, url, category_id=None):
        """Remember a resolved FF.net fandom address (and FF.net's numeric fandom ID for the keyword search)."""
        name = str(name or "").strip()[:150]
        url = str(url or "").strip()
        if not name or not T._FFN_FANDOM.match(url):
            raise InputError("not an FF.net fandom address", "search_bad_fandom")
        known = self.get_state("ffn_fandoms", {})
        known[name] = {"url": url, **({"category_id": str(category_id)} if str(category_id or "").isdigit() else {})}
        self.set_state("ffn_fandoms", known)
        return known[name]
