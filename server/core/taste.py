"""Taste profile and discovery searches (pure functions, no database).

The **taste profile** says what you never want to see in suggestions: AO3 categories (e.g. M/M = slash),
ratings, warnings, any tags, fandoms, characters, keywords in title/summary, pairing rules (with main and side
pairings), languages, a minimum length and stale works in progress. It is stored once (``Library.get_taste``)
and applies to every suggestion list – and, if wanted, to the online work lists of authors.

A **search spec** describes one search:

- AO3: ``{"site": "ao3", "include": [tags…], "exclude": [tags…], "crossover": ""|"F"|"T", "complete": ""|"T"|"F",
  "words_from", "words_to", "kudos_min", "language": "en", "updated_within_days", "query", "sort", "pages"}``
  → the tag page of the first included tag with AO3's own filters (other tags, excluded tags, …).
- FF.net browse: ``{"site": "ffnet", "mode": "browse", "fandom_url": "https://www.fanfiction.net/book/Harry-Potter/",
  "filters": {"srt": "4", "g1": "2", "_g1": "10", "c1": "…", "_c1": "…", "pm": "1", …}}`` → the fandom list with
  FF.net's filter parameters (the same ones FF.net's own filter dialog produces).
- FF.net keyword search: ``{"site": "ffnet", "mode": "search", "keywords": "…", "match": "any"|"title"|"summary",
  "categoryid", "formatid", "sort", "languageid", "censorid", "statusid", "genreid1", "words"}``.

Common to all: ``require_main`` (the *main* pairing must be this one), ``keywords_any`` (at least one keyword),
``keywords_none``, ``min_words``, ``max_words``, ``complete_only``, ``pages`` (1–5).

``plan(spec, taste)`` turns a spec into the URLs the extension loads; ``evaluate(item, taste, spec)`` says why an
item from such a list is hidden (empty list = show it). Everything that AO3 can filter itself is put into the
AO3 URL (more fitting works per page); everything is checked here again, because FF.net has no tags and some
rules (main/side pairing, wildcards, keywords) can't be expressed as AO3 filters at all.

Pairings: relationship tags with "/" (AO3) or bracket groups ``[Harry P., Hermione G.]`` (FF.net). The *main*
pairing is the first one (authors list it first; FF.net's first bracket) – ``main_pairings`` widens that to the
first N. Names match loosely so AO3 and FF.net agree: "Harry Potter" = "Harry P." = "Harry"; the order inside a
pairing doesn't matter; ``*`` stands for "anyone else" ("Draco Malfoy/*" = every pairing with Draco).
"""
import re
import time
import urllib.parse

from .errors import InputError
from .fandoms import canonical as canonical_fandom

AO3_CATEGORIES = ["F/F", "F/M", "Gen", "M/M", "Multi", "Other"]
AO3_RATINGS = ["General Audiences", "Teen And Up Audiences", "Mature", "Explicit", "Not Rated"]
AO3_WARNINGS = ["Graphic Depictions Of Violence", "Major Character Death", "Rape/Non-Con", "Underage Sex",
                "Creator Chose Not To Use Archive Warnings"]
#: older blurbs and FF.net-style short forms of the same warning
_WARNING_ALIASES = {"underage": "Underage Sex", "underage sex": "Underage Sex"}
#: FF.net ratings on AO3's scale (FF.net has nothing above M)
FFN_RATING = {"K": "General Audiences", "K+": "General Audiences", "T": "Teen And Up Audiences", "M": "Mature"}
#: FF.net has no categories – with "M/M" or "F/F" excluded, these words in the summary give a story away
SLASH_WORDS = {"M/M": ["slash", "yaoi", "boyxboy", "boy x boy", "m/m", "mxm", "shounen-ai", "shonen-ai", "shounen ai", "bl"],
               "F/F": ["femslash", "yuri", "girlxgirl", "girl x girl", "f/f", "fxf", "shoujo-ai", "shojo-ai"]}
PAIR_RULES = ("never", "not_main", "not_side")

AO3_SORTS = ["kudos_count", "hits", "bookmarks_count", "comments_count", "revised_at", "created_at", "word_count", "_score"]
FFN_BROWSE_PARAMS = ["srt", "t", "g1", "g2", "_g1", "lan", "r", "len", "s", "c1", "c2", "c3", "c4", "_c1", "_c2",
                     "v1", "_v1", "pm", "_pm"]
FFN_SEARCH_PARAMS = ["match", "categoryid", "formatid", "sort", "languageid", "censorid", "statusid", "genreid1",
                     "genreid2", "words"]
AO3_ORIGIN = "https://archiveofourown.org"
FFN_ORIGIN = "https://www.fanfiction.net"
_FFN_FANDOM = re.compile(r"^https://www\.fanfiction\.net/(?:[a-z]+/[A-Za-z0-9._%-]+|[A-Za-z0-9._%-]+-Crossovers/\d+/\d+)/$")

DEFAULT_TASTE = {
    "categories": [], "ratings": [], "warnings": [], "tags": [], "fandoms": [], "characters": [],
    "keywords": [], "languages": [], "pairings": [],
    "main_pairings": 1,       # how many of the first pairings count as "main"
    "min_words": 0,
    "stale_wip_days": 0,      # hide works in progress without an update for this many days (0 = off)
    "slash_words": True,      # FF.net: recognize slash/femslash by words in the summary (see SLASH_WORDS)
    "apply_to_authors": True, # also hide in the "Available online" list of author profiles
}


# ============================================================================ validation
def _str_list(value, field, limit=300, length=150):
    if value is None:
        return []
    if not isinstance(value, list):
        raise InputError(f"{field} must be a list", "taste_invalid")
    out = []
    for v in value:
        s = re.sub(r"\s+", " ", str(v or "")).strip()[:length]
        if s and s.casefold() not in {x.casefold() for x in out}:
            out.append(s)
    return out[:limit]


def _int(value, lo, hi, default=0):
    try:
        return max(lo, min(hi, int(value)))
    except (TypeError, ValueError):
        return default


def normalize_taste(data):
    """Validated, complete taste profile from (possibly partial) input. ``InputError`` for wrong types."""
    data = data if isinstance(data, dict) else {}
    taste = dict(DEFAULT_TASTE)
    for key in ("tags", "fandoms", "characters", "keywords", "languages"):
        taste[key] = _str_list(data.get(key), key)
    taste["categories"] = [c for c in _str_list(data.get("categories"), "categories") if c in AO3_CATEGORIES]
    taste["ratings"] = [r for r in _str_list(data.get("ratings"), "ratings") if r in AO3_RATINGS]
    taste["warnings"] = [w for w in _str_list(data.get("warnings"), "warnings") if w in AO3_WARNINGS]
    pairs = []
    for p in (data.get("pairings") or [])[:200]:
        if not isinstance(p, dict):
            raise InputError("pairing rules must be objects", "taste_invalid")
        names = split_pairing(p.get("pair"))
        rule = p.get("rule") if p.get("rule") in PAIR_RULES else "never"
        if len([n for n in names if n != "*"]) >= 1 and len(names) >= 2:
            pairs.append({"pair": "/".join(names), "rule": rule})
    taste["pairings"] = pairs
    taste["main_pairings"] = _int(data.get("main_pairings", 1), 1, 5, 1)
    taste["min_words"] = _int(data.get("min_words", 0), 0, 1_000_000)
    taste["stale_wip_days"] = _int(data.get("stale_wip_days", 0), 0, 3650)
    for key in ("slash_words", "apply_to_authors"):
        taste[key] = bool(data.get(key, DEFAULT_TASTE[key]))
    return taste


def normalize_spec(spec):
    """Validated search spec (see module docstring). ``InputError`` if it can't be searched."""
    if not isinstance(spec, dict):
        raise InputError("search must be an object", "search_invalid")
    site = spec.get("site")
    out = {"site": site, "pages": _int(spec.get("pages", 1), 1, 5, 1),
           "require_main": "/".join(split_pairing(spec.get("require_main"))) if spec.get("require_main") else "",
           "keywords_any": _str_list(spec.get("keywords_any"), "keywords_any", 30),
           "keywords_none": _str_list(spec.get("keywords_none"), "keywords_none", 30),
           "min_words": _int(spec.get("min_words", 0), 0, 1_000_000),
           "max_words": _int(spec.get("max_words", 0), 0, 10_000_000),
           "complete_only": bool(spec.get("complete_only")),
           "label": str(spec.get("label") or "")[:150]}
    if site == "ao3" and spec.get("mode") == "search":
        # free text like AO3's search box (title, author, tags, summary) – Fanshelf's "Search" tab
        query = re.sub(r"\s+", " ", str(spec.get("query") or "")).strip()[:200]
        if not query:
            raise InputError("the search needs a search term", "search_no_keywords")
        out.update({"mode": "search", "query": query,
                    "complete": spec.get("complete") if spec.get("complete") in ("", "T", "F") else "",
                    "language": spec.get("language") if re.fullmatch(r"[a-z]{2,3}(-[a-zA-Z]{2,4})?", str(spec.get("language") or "")) else "",
                    "sort": spec.get("sort") if spec.get("sort") in AO3_SORTS else "_score"})
    elif site == "ao3":
        out.update({
            "include": _str_list(spec.get("include"), "include", 10),
            "exclude": _str_list(spec.get("exclude"), "exclude", 60),
            "crossover": spec.get("crossover") if spec.get("crossover") in ("", "F", "T") else "",
            "complete": spec.get("complete") if spec.get("complete") in ("", "T", "F") else "",
            "words_from": _int(spec.get("words_from", 0), 0, 10_000_000),
            "words_to": _int(spec.get("words_to", 0), 0, 10_000_000),
            "kudos_min": _int(spec.get("kudos_min", 0), 0, 1_000_000),
            "language": spec.get("language") if re.fullmatch(r"[a-z]{2,3}(-[a-zA-Z]{2,4})?", str(spec.get("language") or "")) else "",
            "updated_within_days": _int(spec.get("updated_within_days", 0), 0, 3650),
            "query": str(spec.get("query") or "")[:200],
            "sort": spec.get("sort") if spec.get("sort") in AO3_SORTS else "kudos_count",
        })
        if not out["include"]:
            raise InputError("an AO3 search needs at least one tag", "search_no_tag")
    elif site == "ffnet":
        mode = spec.get("mode") if spec.get("mode") in ("browse", "search") else "browse"
        out["mode"] = mode
        if mode == "browse":
            url = str(spec.get("fandom_url") or "").strip()
            if not url.endswith("/"):
                url += "/"
            if not _FFN_FANDOM.match(url):
                raise InputError("not an FF.net fandom address", "search_bad_fandom")
            filters = spec.get("filters") if isinstance(spec.get("filters"), dict) else {}
            out["fandom_url"] = url
            out["fandom_name"] = str(spec.get("fandom_name") or "")[:150]
            out["filters"] = {k: str(v) for k, v in filters.items() if k in FFN_BROWSE_PARAMS and re.fullmatch(r"-?\d{1,7}", str(v or "")) and str(v) != "0"}
        else:
            kw = re.sub(r"\s+", " ", str(spec.get("keywords") or "")).strip()[:150]
            if not kw:
                raise InputError("the FF.net search needs keywords", "search_no_keywords")
            out["keywords"] = kw
            for k in FFN_SEARCH_PARAMS:
                v = str(spec.get(k) or "")
                if k in ("match", "formatid", "sort"):
                    ok = re.fullmatch(r"[a-z0-9]{1,12}", v)
                else:
                    ok = re.fullmatch(r"\d{1,7}", v)
                if ok and v not in ("0", "any"):
                    out[k] = v
            out["fandom_name"] = str(spec.get("fandom_name") or "")[:150]
    else:
        raise InputError("unknown site", "search_invalid")
    return out


# ============================================================================ names and pairings
def _tokens(name):
    """"Harry P." → ["harry", "p"]; parentheses ("(Harry Potter)") and punctuation are ignored."""
    s = re.sub(r"\([^)]*\)", " ", str(name or "")).casefold()
    s = re.sub(r"[^\w*]+", " ", s.replace("'", "").replace("’", ""))
    return s.split()


def names_match(a, b):
    """Same person? "Harry Potter" = "Harry P." = "Harry"; "Draco Malfoy" ≠ "Harry Potter"."""
    x, y = _tokens(a), _tokens(b)
    if not x or not y:
        return False
    if x == y:
        return True
    if x[0] != y[0]:
        return False
    if len(x) == 1 or len(y) == 1:
        return True
    p, q = x[-1], y[-1]
    return p == q or (len(p) == 1 and q.startswith(p)) or (len(q) == 1 and p.startswith(q))


def split_pairing(text):
    """"Draco Malfoy/Harry Potter" → ["Draco Malfoy", "Harry Potter"] (also "x" and " & " are not split)."""
    return [p.strip() for p in str(text or "").split("/") if p.strip()][:6]


def pairing_matches(rule, pairing):
    """Does a rule ("A/B", "A/*") describe a pairing (list of names)? The order doesn't matter."""
    names = split_pairing(rule) if isinstance(rule, str) else list(rule)
    wildcard = "*" in names
    names = [n for n in names if n != "*"]
    if not names or (not wildcard and len(names) != len(pairing)):
        return False
    left = list(pairing)
    for n in names:
        hit = next((i for i, p in enumerate(left) if names_match(n, p)), None)
        if hit is None:
            return False
        left.pop(hit)
    return True


def item_pairings(item):
    """Pairings of an item in order: [[name, name], …] (only romantic "/" relationships)."""
    p = item.get("preview") or {}
    return [split_pairing(r) for r in (p.get("relationships") or []) if "/" in str(r)]


# ============================================================================ evaluation
def _text_hits(word, text):
    """Does ``word`` occur in ``text`` – as a whole word and not negated ("no slash", "non-yaoi")?"""
    w = re.escape(word.casefold())
    pattern = rf"(?<![\w/]){w}(?![\w/])" if re.match(r"\w", word) else w
    for m in re.finditer(pattern, text):
        before = text[max(0, m.start() - 14):m.start()]
        if re.search(r"(?:\bno|\bnon|\bnot|\bwithout|\bnever|\bzero)[\s\-:]*$", before):
            continue
        return True
    return False


def _item_text(item):
    p = item.get("preview") or {}
    parts = [item.get("title") or "", *(p.get("summary") or []), *(p.get("genres") or [])]
    return " \n ".join(str(x) for x in parts).casefold()


def _days_since(date):
    try:
        t = time.mktime(time.strptime(str(date)[:10], "%Y-%m-%d"))
    except (ValueError, OverflowError):
        return None
    return (time.time() - t) / 86400


def evaluate(item, taste, spec=None):
    """Why is this item hidden? → list of ``[code, detail]`` (empty = show it)."""
    taste = taste or DEFAULT_TASTE
    p = item.get("preview") or {}
    site = item.get("site")
    reasons = []
    add = lambda code, detail="": reasons.append([code, str(detail)])  # noqa: E731

    cats = p.get("categories") or []
    for c in taste["categories"]:
        if c in cats:
            add("category", c)
    if site == "ffnet" and taste.get("slash_words"):
        text = _item_text(item)
        for c in taste["categories"]:
            for w in SLASH_WORDS.get(c, []):
                if _text_hits(w, text):
                    add("category", f"{c} ({w})")
                    break

    rating = str(p.get("rating") or "").replace("Fiction", "").strip()
    rating = FFN_RATING.get(rating, rating)
    if rating and rating in taste["ratings"]:
        add("rating", rating)

    warnings = {_WARNING_ALIASES.get(str(w).casefold(), w) for w in (p.get("warnings") or [])}
    for w in taste["warnings"]:
        if w in warnings:
            add("warning", w)

    tagset = {str(x).casefold() for x in [*(p.get("genres") or []), *(p.get("relationships") or []),
                                          *(p.get("characters") or []), *(item.get("fandoms") or [])]}
    for t in taste["tags"]:
        if t.casefold() in tagset:
            add("tag", t)

    fandoms = {canonical_fandom(f).casefold() for f in (item.get("fandoms") or [])}
    for f in taste["fandoms"]:
        if canonical_fandom(f).casefold() in fandoms:
            add("fandom", f)

    chars = list(p.get("characters") or []) + [n for pr in item_pairings(item) for n in pr]
    for c in taste["characters"]:
        if any(names_match(c, x) for x in chars):
            add("character", c)

    text = _item_text(item)
    for k in taste["keywords"]:
        if _text_hits(k, text):
            add("keyword", k)

    langs = [x.casefold() for x in taste["languages"]]
    lang = str(p.get("language") or "").casefold()
    if langs and lang and lang not in langs:
        add("language", p.get("language"))

    pairs = item_pairings(item)
    n_main = taste.get("main_pairings", 1)
    for rule in taste["pairings"]:
        hits = [i for i, pr in enumerate(pairs) if pairing_matches(rule["pair"], pr)]
        if not hits:
            continue
        if rule["rule"] == "never" or (rule["rule"] == "not_main" and any(i < n_main for i in hits)) \
                or (rule["rule"] == "not_side" and any(i >= n_main for i in hits)):
            add("pairing", f'{rule["pair"]} ({rule["rule"]})')

    words = p.get("words") or 0
    if taste["min_words"] and words and words < taste["min_words"]:
        add("words", words)
    if taste["stale_wip_days"] and p.get("complete") is False:
        days = _days_since(p.get("updated"))
        if days is not None and days > taste["stale_wip_days"]:
            add("stale", int(days))

    if spec:
        if spec.get("require_main"):
            if not any(pairing_matches(spec["require_main"], pr) for pr in pairs[:n_main]):
                add("not_main", spec["require_main"])
        if spec.get("keywords_any") and not any(_text_hits(k, text) for k in spec["keywords_any"]):
            add("no_keyword", ", ".join(spec["keywords_any"]))
        for k in spec.get("keywords_none") or []:
            if _text_hits(k, text):
                add("keyword", k)
        if spec.get("min_words") and words and words < spec["min_words"]:
            add("words", words)
        if spec.get("max_words") and words and words > spec["max_words"]:
            add("words", words)
        if spec.get("complete_only") and p.get("complete") is False:
            add("incomplete")
        if spec.get("site") == "ao3" and spec.get("kudos_min") and p.get("kudos") is not None and p["kudos"] < spec["kudos_min"]:
            add("kudos", p["kudos"])
    return reasons


# ============================================================================ URLs
def _ao3_tag_path(tag):
    """AO3 tag → path of its works page (AO3 replaces "/" "&" "." "?" "#" by placeholders)."""
    enc = tag.replace("/", "*s*").replace("&", "*a*").replace(".", "*d*").replace("?", "*q*").replace("#", "*h*")
    return f"/tags/{urllib.parse.quote(enc, safe='*')}/works"


def ao3_exclusions(taste):
    """Taste rules AO3 can apply itself, as tag names for ``excluded_tag_names``.

    Only full names: a single word would be matched as text against every tag on AO3 ("Harry" would hide
    nearly everything). Pairing rules only with "never" and without "*"; the rest is checked in ``evaluate``."""
    names = list(taste["categories"]) + list(taste["ratings"]) + list(taste["warnings"])
    full = lambda n: len(_tokens(n)) >= 2 and not re.search(r"\b\w\.", n)  # noqa: E731  ("Harry P." is FF.net style)
    names += [t for t in taste["tags"] if t]
    names += [f for f in taste["fandoms"] if f]
    names += [c for c in taste["characters"] if full(c)]
    names += [r["pair"] for r in taste["pairings"]
              if r["rule"] == "never" and "*" not in r["pair"] and all(full(n) for n in split_pairing(r["pair"]))]
    seen, out = set(), []
    for n in names:
        if n.casefold() not in seen and "," not in n:
            seen.add(n.casefold())
            out.append(n)
    return out[:80]


def _ffn_rating_param(taste):
    """FF.net's rating filter matching the taste: without M → "K–T" (103), without T and M → "K–K+" (102)."""
    ex = set(taste["ratings"])
    if "Teen And Up Audiences" in ex and "Mature" in ex:
        return "102"
    if "Mature" in ex:
        return "103"
    return "10"           # all ratings (FF.net's fandom pages default to K–T otherwise)


def plan(spec, taste):
    """URLs for a (normalized) spec → ``[{"url", "site", "pages"}]``."""
    if spec["site"] == "ao3" and spec.get("mode") == "search":
        q = [("work_search[query]", spec["query"]), ("work_search[sort_column]", spec["sort"]),
             ("work_search[sort_direction]", "desc")]
        if spec["complete"]:
            q.append(("work_search[complete]", spec["complete"]))
        if spec["language"]:
            q.append(("work_search[language_id]", spec["language"]))
        q.append(("commit", "Search"))
        return [{"url": f"{AO3_ORIGIN}/works/search?" + urllib.parse.urlencode(q), "site": "ao3", "pages": spec["pages"]}]
    if spec["site"] == "ao3":
        q = [("work_search[sort_column]", spec["sort"])]
        if spec["include"][1:]:
            q.append(("work_search[other_tag_names]", ",".join(spec["include"][1:])))
        excluded = ao3_exclusions(taste) + [x for x in spec["exclude"] if "," not in x]
        if excluded:
            q.append(("work_search[excluded_tag_names]", ",".join(dict.fromkeys(excluded))))
        for key, field in (("crossover", "crossover"), ("complete", "complete"), ("language", "language_id"),
                           ("query", "query")):
            if spec[key]:
                q.append((f"work_search[{field}]", spec[key]))
        if spec["words_from"]:
            q.append(("work_search[words_from]", str(spec["words_from"])))
        if spec["words_to"]:
            q.append(("work_search[words_to]", str(spec["words_to"])))
        if spec["kudos_min"]:
            q.append(("work_search[kudos_count]", f">{spec['kudos_min'] - 1}"))
        if spec["updated_within_days"]:
            q.append(("work_search[date_from]", time.strftime("%Y-%m-%d", time.gmtime(time.time() - spec["updated_within_days"] * 86400))))
        q.append(("commit", "Sort and Filter"))
        url = AO3_ORIGIN + _ao3_tag_path(spec["include"][0]) + "?" + urllib.parse.urlencode(q)
        return [{"url": url, "site": "ao3", "pages": spec["pages"]}]
    if spec["mode"] == "browse":
        params = dict(spec["filters"])
        params.setdefault("r", _ffn_rating_param(taste))
        query = "&".join(f"{k}={params[k]}" for k in FFN_BROWSE_PARAMS if k in params)
        return [{"url": f"{spec['fandom_url']}?&{query}", "site": "ffnet", "pages": spec["pages"]}]
    q = [("ready", "1"), ("keywords", spec["keywords"]), ("type", "story")]
    if "censorid" not in spec:
        r = _ffn_rating_param(taste)
        if r != "10":
            q.append(("censorid", r))
    q += [(k, spec[k]) for k in FFN_SEARCH_PARAMS if spec.get(k)]
    return [{"url": f"{FFN_ORIGIN}/search/?" + urllib.parse.urlencode(q), "site": "ffnet", "pages": spec["pages"]}]
