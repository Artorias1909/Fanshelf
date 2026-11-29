"""OPDS catalog (OPDS 1.2, Atom) for e-reader apps like KOReader, Moon+ Reader or Thorium.

Structure:
    /opds                    start menu (navigation)
    /opds/new                recently added              /opds/unread     unread
    /opds/reading            reading                     /opds/favorites  favorites
    /opds/all                all (by title)              /opds/search?q=  search in title, author, fandom
    /opds/shelves            shelves (navigation) →  /opds/shelf/<id>
    /opds/fandoms            fandoms (navigation) →  /opds/fandom?name=<name>
    /opds/opensearch.xml     search description (so the app offers a search field)

Every list entry links the EPUB file (``/api/stories/<id>/epub``). Lists are split into pages of
``PAGE`` entries (``?page=N``, link ``rel="next"``). All texts are XML-escaped.
"""
import datetime
from urllib.parse import quote
from xml.sax.saxutils import escape, quoteattr

from .fandoms import canonical
from .sanitize import html_to_text

PAGE = 50
NAV = "application/atom+xml;profile=opds-catalog;kind=navigation"
ACQ = "application/atom+xml;profile=opds-catalog;kind=acquisition"
LABELS = {
    "de": {"title": "Fanshelf", "new": "Zuletzt hinzugefügt", "unread": "Ungelesen", "reading": "Lese gerade",
           "favorites": "Favoriten", "all": "Alle Geschichten", "shelves": "Regale", "fandoms": "Fandoms",
           "search": "Suche", "results": "Suchergebnisse", "stories": "{n} Geschichten", "next": "Weiter"},
    "en": {"title": "Fanshelf", "new": "Recently added", "unread": "Unread", "reading": "Reading",
           "favorites": "Favorites", "all": "All stories", "shelves": "Shelves", "fandoms": "Fandoms",
           "search": "Search", "results": "Search results", "stories": "{n} stories", "next": "Next"},
}


def _iso(ts):
    """Unix-Zeit → ISO 8601 (UTC)."""
    return datetime.datetime.fromtimestamp(ts or 0, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _feed(fid, title, kind, entries, self_href, extra_links=""):
    """Atom-Feed zusammensetzen."""
    return (f'<?xml version="1.0" encoding="UTF-8"?>\n'
            f'<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/" '
            f'xmlns:opds="http://opds-spec.org/2010/catalog">\n'
            f'<id>urn:fanshelf:{escape(fid)}</id><title>{escape(title)}</title><updated>{_iso(datetime.datetime.now().timestamp())}</updated>\n'
            f'<author><name>Fanshelf</name></author>\n'
            f'<link rel="self" href={quoteattr(self_href)} type="{kind}"/>\n'
            f'<link rel="start" href="/opds" type="{NAV}"/>\n'
            f'<link rel="search" href="/opds/opensearch.xml" type="application/opensearchdescription+xml"/>\n'
            f'{extra_links}{"".join(entries)}</feed>\n')


def _nav_entry(eid, title, href, content="", kind=ACQ):
    return (f'<entry><id>urn:fanshelf:{escape(eid)}</id><title>{escape(title)}</title><updated>{_iso(0)}</updated>'
            f'<content type="text">{escape(content)}</content>'
            f'<link rel="subsection" href={quoteattr(href)} type="{kind}"/></entry>\n')


def _story_entry(s):
    """Entry with metadata and EPUB link."""
    summary = html_to_text(s.get("summary") or "")
    cats = "".join(f'<category term={quoteattr(f)} label={quoteattr(f)}/>' for f in s.get("fandoms") or [])
    meta = " · ".join(x for x in [", ".join(s.get("fandoms") or []), s.get("rating") or "",
                                   f'{s.get("words") or 0:,} words'.replace(",", "."), f'{s.get("chapter_count")} ch.'] if x)
    lang = "<dc:language>" + escape(s["language"]) + "</dc:language>" if s.get("language") else ""
    return (f'<entry><id>urn:fanshelf:story:{s["id"]}</id><title>{escape(s["title"])}</title>'
            f'<author><name>{escape(s.get("author") or "?")}</name></author>'
            f'<updated>{_iso(s.get("fetched_at"))}</updated>{lang}'
            f'{cats}<summary type="text">{escape(meta + (" — " + summary if summary else ""))}</summary>'
            f'<link rel="http://opds-spec.org/acquisition" href="/api/stories/{s["id"]}/epub" type="application/epub+zip"/>'
            f'<link rel="alternate" href="/read?id={s["id"]}" type="text/html"/></entry>\n')


def _acq(fid, title, stories, base_href, page):
    """Acquisition feed (list with EPUB links), paginated."""
    page = max(1, page)
    chunk = stories[(page - 1) * PAGE: page * PAGE]
    sep = "&" if "?" in base_href else "?"
    nxt = (f'<link rel="next" href={quoteattr(f"{base_href}{sep}page={page + 1}")} type="{ACQ}"/>\n'
           if page * PAGE < len(stories) else "")
    return _feed(f"{fid}:{page}", title, ACQ, [_story_entry(s) for s in chunk], f"{base_href}{sep}page={page}", nxt)


def opensearch(lang="de"):
    """OpenSearch description: tells the app how to search."""
    L = LABELS.get(lang, LABELS["de"])
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">'
            f'<ShortName>Fanshelf</ShortName><Description>{escape(L["search"])}</Description>'
            f'<Url type="{ACQ}" template="/opds/search?q={{searchTerms}}"/></OpenSearchDescription>\n')


def render(lib, path, query, lang="de"):
    """OPDS response for a path under /opds → ``(xml, content_type)`` or ``None`` (unknown path)."""
    L = LABELS.get(lang, LABELS["de"])
    page = int((query.get("page") or ["1"])[0] or 1)
    if path == "/opds/opensearch.xml":
        return opensearch(lang), "application/opensearchdescription+xml; charset=utf-8"
    stories = lib.list_stories()
    by_title = sorted(stories, key=lambda s: s["title"].lower())
    count = lambda n: L["stories"].format(n=n)

    if path in ("/opds", "/opds/"):
        groups = [("new", "/opds/new", len(stories)), ("unread", "/opds/unread", sum(s["read_state"] == "unread" for s in stories)),
                  ("reading", "/opds/reading", sum(s["read_state"] == "reading" for s in stories)),
                  ("favorites", "/opds/favorites", sum(bool(s["favorite"]) for s in stories)),
                  ("all", "/opds/all", len(stories))]
        entries = [_nav_entry(k, L[k], href, count(n)) for k, href, n in groups]
        entries.append(_nav_entry("shelves", L["shelves"], "/opds/shelves", "", NAV))
        entries.append(_nav_entry("fandoms", L["fandoms"], "/opds/fandoms", "", NAV))
        return _feed("root", L["title"], NAV, entries, "/opds"), NAV + "; charset=utf-8"

    lists = {
        "/opds/new": lambda: stories,                                    # list_stories: newest first
        "/opds/unread": lambda: [s for s in by_title if s["read_state"] == "unread"],
        "/opds/reading": lambda: sorted((s for s in stories if s["read_state"] == "reading"),
                                        key=lambda s: -(s.get("last_opened") or 0)),
        "/opds/favorites": lambda: [s for s in by_title if s["favorite"]],
        "/opds/all": lambda: by_title,
    }
    if path in lists:
        key = path.rsplit("/", 1)[1]
        return _acq(key, L[key], lists[path](), path, page), ACQ + "; charset=utf-8"

    if path == "/opds/search":
        q = (query.get("q") or [""])[0].strip().lower()
        hits = [s for s in by_title if q and q in " ".join([s["title"], s.get("author") or "", *s.get("fandoms", [])]).lower()]
        return _acq("search", f'{L["results"]}: {q}', hits, f"/opds/search?q={quote(q)}", page), ACQ + "; charset=utf-8"

    if path == "/opds/shelves":
        entries = [_nav_entry(f"shelf:{sh['id']}", sh["name"], f"/opds/shelf/{sh['id']}", count(sh["count"]))
                   for sh in lib.list_shelves()]
        return _feed("shelves", L["shelves"], NAV, entries, "/opds/shelves"), NAV + "; charset=utf-8"
    if path.startswith("/opds/shelf/") and path.rsplit("/", 1)[1].isdigit():
        shelf_id = int(path.rsplit("/", 1)[1])
        shelf = next((sh for sh in lib.list_shelves() if sh["id"] == shelf_id), None)
        if not shelf:
            return None
        return _acq(f"shelf:{shelf_id}", shelf["name"], [s for s in by_title if shelf_id in s.get("shelves", [])],
                    path, page), ACQ + "; charset=utf-8"

    if path == "/opds/fandoms":
        counts = {}
        for s in stories:
            for f in s.get("fandoms") or []:
                counts[f] = counts.get(f, 0) + 1
        entries = [_nav_entry(f"fandom:{f}", f, f"/opds/fandom?name={quote(f)}", count(n))
                   for f, n in sorted(counts.items(), key=lambda x: (-x[1], x[0].lower()))]
        return _feed("fandoms", L["fandoms"], NAV, entries, "/opds/fandoms"), NAV + "; charset=utf-8"
    if path == "/opds/fandom":
        name = (query.get("name") or [""])[0]
        hits = [s for s in by_title if name in (s.get("fandoms") or []) or canonical(name) in (s.get("fandoms") or [])]
        return _acq(f"fandom:{name}", name, hits, f"/opds/fandom?name={quote(name)}", page), ACQ + "; charset=utf-8"
    return None

