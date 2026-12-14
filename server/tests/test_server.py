"""End-to-end tests: start the server on a free port and talk to the API.
Run:  python3 -m unittest discover -s tests
"""
import contextlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
import zipfile
import io
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from core.sanitize import sanitize_html  # noqa: E402
from core.db import Library as _Library  # noqa: E402

_open_libraries = []


class Library(_Library):
    """The real Library, remembered so ``temp_dir`` can close it (Windows can't delete open database files)."""
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        _open_libraries.append(self)


@contextlib.contextmanager
def temp_dir():
    """Like ``tempfile.TemporaryDirectory()``, but closes the libraries opened inside it before deleting it."""
    with tempfile.TemporaryDirectory() as d:
        try:
            yield d
        finally:
            for lib in [x for x in _open_libraries if os.path.abspath(x.path).startswith(os.path.abspath(d))]:
                lib.close()
                _open_libraries.remove(lib)


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


SAMPLE = {
    "site": "ao3", "sid": "123456", "url": "https://archiveofourown.org/works/123456",
    "title": "Der Test & das <Werk>", "author": "Musterautor", "summary": "<p>Eine <b>kurze</b> Zusammenfassung.<script>alert(1)</script></p>",
    "fandoms": ["Harry Potter - J. K. Rowling"], "rating": "Teen And Up Audiences", "language": "Deutsch",
    "status": "in_progress", "words": 0, "chapters_total": None, "published": "2026-01-01", "updated": "2026-11-01",
    "tags": {"relationships": ["Harry Potter/Draco Malfoy"], "freeform": ["Slow Burn"]}, "series": [],
    "chapters": [{"title": "Kapitel 1: Anfang", "html": "<p>Hallo <i>Welt</i>&nbsp;!</p><p onclick='x()'>Zwei<img src='javascript:x'></p>"},
                 {"title": "Kapitel 2", "html": "<p>Weiter geht's</p><iframe src='https://evil'>x</iframe>"}],
}


class SanitizerTest(unittest.TestCase):
    def test_plain_text_and_words(self):
        from core.sanitize import count_words, html_to_text
        self.assertEqual(html_to_text("<p>a  \n b</p><p>c&amp;d</p>"), "a b c&d", "whitespace collapsed, entities decoded")
        self.assertEqual(count_words("<p>one two</p>\n<p>three</p>"), 3)
        self.assertEqual(count_words(""), 0)

    def test_strips_dangerous(self):
        out = sanitize_html('<p onclick="x">a<script>b</script><a href="javascript:alert(1)">l</a>'
                            '<a href="https://x.y/">ok</a><span style="background:url(x)">s</span></p>')
        self.assertNotIn("script", out); self.assertNotIn("onclick", out)
        self.assertNotIn("javascript", out); self.assertNotIn("url(", out)
        self.assertIn('href="https://x.y/"', out)

    def test_wellformed_xhtml(self):
        import xml.dom.minidom
        out = sanitize_html("<p>a<br>b<p>c &amp; d &nbsp; <em>unclosed<div>x</div><hr><img src='https://a/b.png'>")
        xml.dom.minidom.parseString(f"<root>{out}</root>")  # raises on broken XML

    def test_fs_class_only(self):
        out = sanitize_html('<div class="fs-notes evil">x</div><p class="foo">y</p>')
        self.assertIn('class="fs-notes"', out); self.assertNotIn("evil", out); self.assertNotIn("foo", out)


class TasteTest(unittest.TestCase):
    """Taste profile and search specs (core/taste.py) – pure logic."""

    def test_ao3_free_text_search(self):
        """Discover → Search: AO3's search box (no tag needed), best match first; empty text is refused."""
        from core import taste as T
        from core.errors import InputError
        spec = T.normalize_spec({"site": "ao3", "mode": "search", "query": "  time  travel ", "complete": "T", "pages": 9})
        self.assertEqual((spec["query"], spec["sort"], spec["pages"]), ("time travel", "_score", 5))
        url = T.plan(spec, T.normalize_taste({}))[0]["url"]
        self.assertTrue(url.startswith("https://archiveofourown.org/works/search?work_search%5Bquery%5D=time+travel&"), url)
        self.assertIn("work_search%5Bcomplete%5D=T", url)
        with self.assertRaises(InputError):
            T.normalize_spec({"site": "ao3", "mode": "search", "query": "  "})

    def item(self, site="ao3", **preview):
        base = {"rating": "Teen And Up Audiences", "categories": [], "warnings": [], "relationships": [],
                "characters": [], "genres": [], "summary": [], "words": 20000, "complete": True,
                "updated": "2026-11-01", "language": "English"}
        base.update(preview)
        return {"site": site, "sid": "1", "title": preview.pop("title", "T"), "author": "A",
                "fandoms": ["Harry Potter - J. K. Rowling"], "preview": base}

    def test_names_and_pairings(self):
        from core import taste as T
        self.assertTrue(T.names_match("Harry Potter", "Harry P."))
        self.assertTrue(T.names_match("Harry", "Harry Potter"))
        self.assertTrue(T.names_match("Albus Severus Potter", "Albus S. P."))
        self.assertFalse(T.names_match("Harry Potter", "Draco Malfoy"))
        self.assertFalse(T.names_match("Ron Weasley", "Ginny Weasley"))
        self.assertTrue(T.pairing_matches("Harry Potter/Draco Malfoy", ["Draco M.", "Harry P."]), "order doesn't matter")
        self.assertTrue(T.pairing_matches("Draco Malfoy/*", ["Draco Malfoy", "Hermione Granger", "Harry Potter"]))
        self.assertFalse(T.pairing_matches("Draco Malfoy/Harry Potter", ["Draco Malfoy", "Harry Potter", "Ron Weasley"]),
                         "without * the pairing must have exactly these people")

    def test_main_and_side_pairings(self):
        from core import taste as T
        taste = T.normalize_taste({"pairings": [{"pair": "Ron Weasley/Hermione Granger", "rule": "not_main"},
                                                {"pair": "Harry Potter/Hermione Granger", "rule": "not_side"}]})
        main_rh = self.item(relationships=["Hermione Granger/Ron Weasley", "Harry Potter/Ginny Weasley"])
        side_rh = self.item(relationships=["Harry Potter/Draco Malfoy", "Hermione Granger/Ron Weasley"])
        side_hh = self.item(relationships=["Ginny Weasley/Luna Lovegood", "Harry Potter/Hermione Granger"])
        main_hh = self.item(relationships=["Harry Potter/Hermione Granger", "Ron Weasley & Harry Potter"])
        self.assertEqual([r[0] for r in T.evaluate(main_rh, taste)], ["pairing"], "Ron/Hermione as main pairing → hidden")
        self.assertEqual(T.evaluate(side_rh, taste), [], "as side pairing it's fine")
        self.assertEqual([r[0] for r in T.evaluate(side_hh, taste)], ["pairing"], "Harry/Hermione only as main")
        self.assertEqual(T.evaluate(main_hh, taste), [], "'&' (friendship) is no pairing")
        wide = T.normalize_taste({**taste, "main_pairings": 2})
        self.assertEqual(T.evaluate(side_hh, wide), [], "with two main pairings the second one counts as main")
        ffn = self.item("ffnet", relationships=["Ron W./Hermione G."], rating="T")
        self.assertEqual([r[0] for r in T.evaluate(ffn, taste)], ["pairing"], "FF.net names match AO3 names")

    def test_exclusions(self):
        from core import taste as T
        taste = T.normalize_taste({"categories": ["M/M"], "ratings": ["Mature", "Explicit"], "warnings": ["Major Character Death"],
                                   "tags": ["Time Travel"], "fandoms": ["Naruto"], "characters": ["Ginny Weasley"],
                                   "keywords": ["mpreg"], "languages": ["English"], "min_words": 10000,
                                   "stale_wip_days": 365, "pairings": [{"pair": "Draco Malfoy/*", "rule": "never"}]})
        codes = lambda it, spec=None: [r[0] for r in T.evaluate(it, taste, spec)]  # noqa: E731
        self.assertEqual(codes(self.item()), [])
        self.assertEqual(codes(self.item(categories=["M/M", "F/M"])), ["category"])
        self.assertEqual(codes(self.item(rating="Explicit")), ["rating"])
        self.assertEqual(codes(self.item("ffnet", rating="M")), ["rating"], "FF.net M counts as Mature")
        self.assertEqual(codes(self.item(warnings=["Major Character Death"])), ["warning"])
        self.assertEqual(codes(self.item(genres=["time travel"])), ["tag"], "tags case-insensitive")
        self.assertEqual(codes(self.item(characters=["Ginny W."])), ["character"])
        self.assertEqual(codes(self.item(summary=["An MPREG story."])), ["keyword"])
        self.assertEqual(codes(self.item(summary=["Definitely no mpreg!"])), [], "negated mention doesn't count")
        self.assertEqual(codes(self.item(language="Deutsch")), ["language"])
        self.assertEqual(codes(self.item(words=500)), ["words"])
        self.assertEqual(codes(self.item(complete=False, updated="2020-01-01")), ["stale"])
        self.assertEqual(codes(self.item(relationships=["Draco Malfoy/Hermione Granger"])), ["pairing"])
        fandom = self.item(); fandom["fandoms"] = ["Naruto (Anime & Manga)"]
        self.assertEqual(codes(fandom), ["fandom"], "fandom names are normalized")
        # FF.net has no categories: "M/M" also catches slash words – but not "no slash"
        self.assertEqual(codes(self.item("ffnet", rating="T", summary=["HP/DM slash. Don't like, don't read"])), ["category"])
        self.assertEqual(codes(self.item("ffnet", rating="T", summary=["Harry/Hermione, no slash"])), [])
        self.assertEqual(codes(self.item("ffnet", rating="T", summary=["A YAOI fic"])), ["category"])
        off = T.normalize_taste({**taste, "slash_words": False})
        self.assertEqual(T.evaluate(self.item("ffnet", rating="T", summary=["A yaoi fic"]), off), [])

    def test_spec_filters(self):
        from core import taste as T
        taste = T.normalize_taste({})
        spec = T.normalize_spec({"site": "ffnet", "mode": "search", "keywords": "time travel",
                                 "require_main": "Harry Potter/Hermione Granger", "keywords_any": ["time travel", "time-travel"],
                                 "keywords_none": ["slash"], "min_words": 50000, "complete_only": True})
        good = self.item("ffnet", rating="T", relationships=["Harry P./Hermione G."], summary=["Time travel fix-it"],
                         words=90000, complete=True)
        self.assertEqual(T.evaluate(good, taste, spec), [])
        side = self.item("ffnet", rating="T", relationships=["Ron W./Lavender B.", "Harry P./Hermione G."],
                         summary=["Time travel"], words=90000)
        self.assertIn("not_main", [r[0] for r in T.evaluate(side, taste, spec)])
        self.assertIn("no_keyword", [r[0] for r in T.evaluate(self.item("ffnet", relationships=["Harry P./Hermione G."],
                                                                          words=90000), taste, spec)])
        self.assertIn("incomplete", [r[0] for r in T.evaluate(dict(good, preview=dict(good["preview"], complete=False)), taste, spec)])

    def test_plan_urls(self):
        import urllib.parse as up
        from core import taste as T
        taste = T.normalize_taste({"categories": ["M/M"], "ratings": ["Mature"], "characters": ["Ginny Weasley", "Ron W.", "Harry"],
                                   "keywords": ["mpreg"], "pairings": [{"pair": "Draco Malfoy/Harry Potter", "rule": "never"},
                                                                       {"pair": "Ron Weasley/Hermione Granger", "rule": "not_main"},
                                                                       {"pair": "Draco Malfoy/*", "rule": "never"}]})
        [req] = T.plan(T.normalize_spec({"site": "ao3", "include": ["Harry Potter/Hermione Granger", "Time Travel"],
                                         "exclude": ["Character Bashing"], "complete": "T", "kudos_min": 100, "language": "en",
                                         "updated_within_days": 30, "words_from": 50000, "pages": 3}), taste)
        u = up.urlparse(req["url"])
        self.assertEqual(u.path, "/tags/Harry%20Potter*s*Hermione%20Granger/works")
        q = dict(up.parse_qsl(u.query))
        excluded = q["work_search[excluded_tag_names]"].split(",")
        self.assertEqual(excluded, ["M/M", "Mature", "Ginny Weasley", "Draco Malfoy/Harry Potter", "Character Bashing"],
                         "only full names, only 'never' rules without *, no keywords")
        self.assertEqual(q["work_search[other_tag_names]"], "Time Travel")
        self.assertEqual((q["work_search[complete]"], q["work_search[kudos_count]"], q["work_search[language_id]"],
                          q["work_search[words_from]"]), ("T", ">99", "en", "50000"))
        self.assertIn("work_search[date_from]", q)
        self.assertEqual(req["pages"], 3)
        [ffn] = T.plan(T.normalize_spec({"site": "ffnet", "mode": "browse", "fandom_url": "https://www.fanfiction.net/book/Harry-Potter",
                                         "filters": {"srt": "4", "_g1": "10", "c1": "1", "c2": "5", "pm": "1", "evil": "1", "g1": "0"}}), taste)
        self.assertEqual(ffn["url"], "https://www.fanfiction.net/book/Harry-Potter/?&srt=4&_g1=10&r=103&c1=1&c2=5&pm=1",
                         "unknown/empty parameters dropped; rating from the taste (no M → K–T)")
        [srch] = T.plan(T.normalize_spec({"site": "ffnet", "mode": "search", "keywords": "time travel", "categoryid": "224",
                                          "match": "summary", "evil": "x"}), taste)
        self.assertEqual(srch["url"], "https://www.fanfiction.net/search/?ready=1&keywords=time+travel&type=story&censorid=103&match=summary&categoryid=224")
        with self.assertRaises(ValueError):
            T.normalize_spec({"site": "ffnet", "mode": "browse", "fandom_url": "https://evil.example/book/x/"})
        with self.assertRaises(ValueError):
            T.normalize_spec({"site": "ao3", "include": []})


def wait_port_closed(port, timeout=15):
    """Wait until nothing answers on ``port`` any more (so the data folder can be deleted, also on Windows)."""
    end = time.time() + timeout
    while time.time() < end:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                pass
        except OSError:
            return
        time.sleep(0.2)


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.port = free_port()
        cls.proc = subprocess.Popen([sys.executable, str(ROOT / "fanshelf.py"), "--port", str(cls.port),
                                     "--data-dir", cls.tmp.name, "--quiet"],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                    env={**os.environ, "FANSHELF_UPDATE_URL": ""})   # tests never ask GitHub
        cls.base = f"http://127.0.0.1:{cls.port}"
        for _ in range(50):
            try:
                urllib.request.urlopen(cls.base + "/api/health"); break
            except OSError:
                time.sleep(0.1)
        cls.token = json.loads((Path(cls.tmp.name) / "config.json").read_text())["token"]

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate(); cls.proc.wait(); cls.tmp.cleanup()

    def req(self, method, path, body=None, token=True, host=None):
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(self.base + path, data=data, method=method)
        r.add_header("Content-Type", "application/json")
        if token: r.add_header("X-Fanshelf-Token", self.token)
        if host: r.add_header("Host", host)
        try:
            with urllib.request.urlopen(r) as resp:
                raw = resp.read()
                return resp.status, raw, resp.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers

    def test_gzip_and_error_codes(self):
        """Large text responses are gzip-compressed on request; user-facing errors carry a stable code."""
        import gzip
        ids = [self._story(str(881000 + i), ["Text " * 200], title=f"Gzip {i}") for i in range(6)]
        r = urllib.request.Request(self.base + "/api/stories", headers={"Accept-Encoding": "gzip"})
        with urllib.request.urlopen(r) as resp:
            self.assertEqual(resp.headers.get("Content-Encoding"), "gzip")
            self.assertIn("Accept-Encoding", resp.headers.get("Vary", ""))
            stories = json.loads(gzip.decompress(resp.read()))
        self.assertTrue(set(ids) <= {s["id"] for s in stories})
        st, raw, h = self.req("GET", "/api/stories")            # without Accept-Encoding: plain
        self.assertEqual((st, h.get("Content-Encoding")), (200, None))
        small = urllib.request.Request(self.base + "/api/health", headers={"Accept-Encoding": "gzip"})
        with urllib.request.urlopen(small) as resp:
            self.assertIsNone(resp.headers.get("Content-Encoding"), "small responses stay uncompressed")
        # error codes the interface translates
        shelf = json.loads(self.req("POST", "/api/shelves", {"name": "Codes A"})[1])
        other = json.loads(self.req("POST", "/api/shelves", {"name": "Codes B"})[1])
        st, raw, _ = self.req("PATCH", f"/api/shelves/{other['id']}", {"name": "codes a"})
        self.assertEqual((st, json.loads(raw)["code"]), (400, "shelf_exists"))
        st, raw, _ = self.req("GET", f"/api/stories/{ids[0]}/chapters/99")
        self.assertEqual((st, json.loads(raw)["code"]), (404, "chapter_not_found"))
        st, raw, _ = self.req("GET", "/api/search?q=x", token=False)
        self.assertEqual((st, json.loads(raw)["code"]), (400, "search_too_short"))
        st, raw, _ = self.req("GET", "/api/nothing-here")
        self.assertNotIn("code", json.loads(raw))
        for x in (shelf, other):
            self.req("DELETE", f"/api/shelves/{x['id']}")
        for i in ids:
            self.req("DELETE", f"/api/stories/{i}")

    def test_bulk_delete(self):
        """"Delete all filtered": many stories in one request, unknown IDs ignored, chapters and search entries gone."""
        ids = [self._story(str(882000 + i), ["Löschtext Kapitel"], title=f"Bulk {i}") for i in range(5)]
        keep = self._story("882099", ["Bleibt"], title="Bulk bleibt")
        st, raw, _ = self.req("POST", "/api/stories/delete", {"ids": ids + [999999, "x", True]})
        self.assertEqual((st, json.loads(raw)["deleted"]), (200, 5))
        left = {s["id"] for s in json.loads(self.req("GET", "/api/stories")[1])}
        self.assertFalse(set(ids) & left)
        self.assertIn(keep, left)
        self.assertEqual(self.req("GET", f"/api/stories/{ids[0]}/chapters/0")[0], 404)
        for bad in ({}, {"ids": []}, {"ids": "1"}, {"ids": list(range(1, 20002))}):
            self.assertEqual(self.req("POST", "/api/stories/delete", bad)[0], 400, bad)
        self.assertEqual(self.req("POST", "/api/stories/delete", {"ids": [keep]}, token=False)[0], 401)
        self.req("DELETE", f"/api/stories/{keep}")

    def test_full_flow(self):
        st, raw, _ = self.req("POST", "/api/stories", SAMPLE)
        self.assertEqual(st, 200, raw)
        res = json.loads(raw); sid = res["id"]
        self.assertTrue(res["created"]); self.assertEqual(res["chapter_count"], 2)

        st, raw, _ = self.req("GET", "/api/lookup?site=ao3&sid=123456")
        self.assertEqual(json.loads(raw)["chapter_count"], 2)
        st, raw, _ = self.req("GET", "/api/lookup?site=ffnet&sid=42&title=Der%20Test%20%26%20das%20%3CWerk%3E&author=Musterautor")
        self.assertEqual(json.loads(raw)["match"]["id"], sid)
        self.assertEqual(self.req("POST", f"/api/stories/{sid}/alias", {"site": "ffnet", "sid": "42"})[0], 200)
        self.assertTrue(json.loads(self.req("GET", "/api/lookup?site=ffnet&sid=42")[1])["exists"])
        self.assertEqual(self.req("POST", "/api/stories/99999/alias", {"site": "ffnet", "sid": "43"})[0], 404)

        st, raw, _ = self.req("GET", f"/api/stories/{sid}/chapters/0")
        ch = json.loads(raw)
        self.assertNotIn("onclick", ch["html"]); self.assertNotIn("javascript", ch["html"])
        self.assertIn("<i>Welt</i>", ch["html"])

        # set progress, then update with 3 chapters – the progress must stay
        self.req("PATCH", f"/api/stories/{sid}", {"opened": True})
        self.req("PATCH", f"/api/stories/{sid}", {"progress_chapter": 1, "progress_pos": 0.5, "favorite": True})
        upd = dict(SAMPLE, chapters=SAMPLE["chapters"] + [{"title": "Kapitel 3", "html": "<p>Neu</p>"}])
        st, raw, _ = self.req("POST", "/api/stories", upd)
        res = json.loads(raw)
        self.assertFalse(res["created"]); self.assertEqual(res["new_chapters"], 1)
        s = json.loads(self.req("GET", f"/api/stories/{sid}")[1])
        self.assertEqual(s["progress_chapter"], 1); self.assertEqual(s["favorite"], 1)
        self.assertEqual(s["read_state"], "reading"); self.assertEqual(s["seen_chapters"], 2)
        self.assertEqual(len(s["chapters"]), 3)
        self.assertNotIn("script", s["summary"])

        # check the EPUB
        st, raw, headers = self.req("GET", f"/api/stories/{sid}/epub")
        self.assertEqual(st, 200)
        self.assertIn("filename*=UTF-8", headers["Content-Disposition"])
        z = zipfile.ZipFile(io.BytesIO(raw))
        self.assertEqual(z.namelist()[0], "mimetype")
        self.assertEqual(z.getinfo("mimetype").compress_type, zipfile.ZIP_STORED)
        import xml.dom.minidom
        for n in z.namelist():
            if n.endswith((".xhtml", ".opf", ".ncx", ".xml")):
                xml.dom.minidom.parseString(z.read(n))  # everything well-formed

        # delete
        st, _, _ = self.req("DELETE", f"/api/stories/{sid}")
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(self.req("GET", "/api/stories")[1]), [])

    def test_stats(self):
        """Statistics page and /api/stats: disk usage, words read (proportionally), largest stories."""
        st, raw, h = self.req("GET", "/stats", token=False)
        self.assertEqual(st, 200)
        self.assertIn(b"/static/stats.js", raw)
        self.assertIn("script-src 'self'", h["Content-Security-Policy"])
        story = dict(SAMPLE, sid="777001", title="Statistik-Test",
                     chapters=[{"title": f"K{i}", "html": "<p>" + "wort " * 100 + "</p>"} for i in range(4)])
        sid = json.loads(self.req("POST", "/api/stories", story)[1])["id"]
        before = json.loads(self.req("GET", "/api/stats", token=False)[1])
        self.req("PATCH", f"/api/stories/{sid}", {"read_state": "reading", "progress_chapter": 2, "progress_pos": 0.5})
        after = json.loads(self.req("GET", "/api/stats", token=False)[1])
        self.assertEqual(after["words_read"] - before["words_read"], 250, "2 whole chapters + half of the third")
        self.assertEqual(after["chapters_read"] - before["chapters_read"], 2)
        self.assertGreater(after["db_bytes"], after["text_bytes"])
        self.assertGreaterEqual(after["chapters"], 4)
        self.assertTrue(any(x["id"] == sid for x in after["largest"]) or len(after["largest"]) == 5)
        self.assertEqual(after["data_dir"], self.tmp.name)
        self.req("DELETE", f"/api/stories/{sid}")

    def _story(self, sid, chapters, **kw):
        """Helper: save a story with its own chapter texts → id."""
        story = dict(SAMPLE, sid=sid, title=kw.pop("title", f"Test {sid}"),
                     chapters=[{"title": f"K{i}", "html": f"<p>{t}</p>"} for i, t in enumerate(chapters)], **kw)
        return json.loads(self.req("POST", "/api/stories", story)[1])["id"]

    def test_update_api(self):
        """Update notice endpoints: switched off by the environment here; notice, dismiss and the setting."""
        j = lambda *a: json.loads(self.req(*a)[1])  # noqa: E731
        st = j("GET", "/api/update")
        self.assertFalse(st["enabled"], "FANSHELF_UPDATE_URL='' switches the check off")
        self.assertEqual(st["install"], "folder" if not (ROOT / ".git").exists() and not (ROOT.parent / ".git").exists() else "git")
        self.assertTrue(j("GET", "/api/settings")["update_check"], "on by default")
        self.assertEqual(j("POST", "/api/update/check")["error"], "disabled")
        self.assertFalse(st["notice_ack"])
        self.assertTrue(j("POST", "/api/update/notice", {"enabled": False})["notice_ack"])
        self.assertFalse(j("GET", "/api/settings")["update_check"])
        self.assertEqual(self.req("PATCH", "/api/settings", {"update_check": "yes"})[0], 400)
        j("PATCH", "/api/settings", {"update_check": True})
        j("POST", "/api/update/dismiss", {"version": "9.9.9"})
        j("POST", "/api/update/dismiss", {"version": "8.8.8", "part": "extension"})
        st = j("GET", "/api/update")
        self.assertEqual((st["dismissed"], st["ext_dismissed"]), ("9.9.9", "8.8.8"))
        self.assertEqual(self.req("POST", "/api/update/check", {}, token=False)[0], 401)

    def test_preview_api(self):
        """Read before saving: the extension stores pages, the reader reads them, saving takes the position over."""
        j = lambda *a: json.loads(self.req(*a)[1])  # noqa: E731
        base = "/api/previews/ffnet/770001"
        st, raw, _ = self.req("GET", base)
        self.assertEqual((st, json.loads(raw)["code"]), (404, "preview_missing"))
        meta = {"title": "Preview Story", "author": "P", "fandoms": ["Harry Potter"], "status": "in_progress",
                "url": "https://www.fanfiction.net/s/770001/1/", "chapter_titles": ["Eins", "Zwei", "Drei"], "chapter_count": 3,
                "chapters": [{"index": 0, "title": "Eins", "html": "<p>Erstes <script>alert(1)</script>Kapitel</p>"}]}
        self.assertEqual(self.req("PUT", base, meta, token=False)[0], 401, "storing needs the token")
        self.assertEqual(self.req("PUT", "/api/previews/ffnet/770002", {"chapters": [{"index": 0, "html": "x"}]})[0], 400,
                         "the first part needs the metadata")
        self.assertEqual(j("PUT", base, meta)["cached"], [0])
        pv = j("GET", base)
        self.assertTrue(pv["preview"])
        self.assertEqual([c["title"] for c in pv["chapters"]], ["Eins", "Zwei", "Drei"])
        self.assertEqual([c["cached"] for c in pv["chapters"]], [True, False, False])
        self.assertEqual(j("GET", base + "/chapters/0")["html"], "<p>Erstes Kapitel</p>", "sanitized")
        st, raw, _ = self.req("GET", base + "/chapters/1")
        self.assertEqual((st, json.loads(raw)["code"]), (404, "chapter_missing"))
        j("PUT", base, {"chapters": [{"index": 1, "title": "", "html": "<p>Zwei</p>"}]})
        self.assertTrue(j("POST", base + "/progress", {"chapter": 1, "pos": 0.5})["ok"])
        self.assertEqual(j("GET", base + "/seed"), {"chapter_count": 3, "chapters": [
            {"title": "Eins", "html": "<p>Erstes Kapitel</p>"}, {"title": "Zwei", "html": "<p>Zwei</p>"}]})
        listed = j("GET", "/api/previews")
        self.assertEqual([(p["sid"], p["cached"], p["progress_chapter"]) for p in listed], [("770001", 2, 1)])
        self.assertFalse(any(s["sid"] == "770001" for s in j("GET", "/api/stories")), "not in the library")
        # saving it: the new story starts at the preview's position, the preview is gone
        story = dict(SAMPLE, site="ffnet", sid="770001", url=meta["url"], title="Preview Story",
                     chapters=[{"title": f"K{i}", "html": f"<p>{i}</p>"} for i in range(3)])
        sid = json.loads(self.req("POST", "/api/stories", story)[1])["id"]
        saved = j("GET", f"/api/stories/{sid}")
        self.assertEqual((saved["progress_chapter"], saved["progress_pos"]), (1, 0.5))
        self.assertEqual(j("GET", base), {"saved_id": sid}, "the reader switches to the saved story")
        self.assertEqual(j("GET", "/api/previews"), [])
        # forget
        j("PUT", "/api/previews/ao3/770003", {"title": "Other", "chapters": [{"index": 0, "html": "<p>a</p>"}]})
        self.assertTrue(j("DELETE", "/api/previews/ao3/770003")["ok"])
        self.assertEqual(self.req("GET", "/api/previews/ao3/770003")[0], 404)

    def test_discover_api(self):
        """Taste profile, filtering loaded lists, "not interested", saved searches with new hits."""
        j = lambda *a: json.loads(self.req(*a)[1])  # noqa: E731
        own = self._story("990001", ["x"])
        got = j("GET", "/api/taste")
        self.assertIn("M/M", got["choices"]["categories"])
        self.assertEqual(got["taste"]["main_pairings"], 1)
        saved = j("PUT", "/api/taste", {"categories": ["M/M", "nonsense"], "pairings": [{"pair": "Ginny Weasley/Harry Potter", "rule": "never"}]})
        self.assertEqual(saved["taste"]["categories"], ["M/M"], "unknown categories dropped")
        mk = lambda sid, **p: {"site": "ao3", "sid": sid, "title": f"W{sid}", "author": "A", "fandoms": ["Harry Potter"],  # noqa: E731
                               "preview": {"rating": "Teen And Up Audiences", "categories": p.get("cat", ["F/M"]),
                                           "relationships": p.get("rel", []), "summary": [], "words": 1000}}
        items = [mk("990001"), mk("990002"), mk("990003", cat=["M/M"]), mk("990004", rel=["Ginny Weasley/Harry Potter"]), mk("990005")]
        res = j("POST", "/api/discover/filter", {"items": items})
        by = {r["key"]: r for r in res["items"]}
        self.assertTrue(by["ao3:990001"]["have"])
        self.assertEqual(by["ao3:990003"]["hidden"][0][0], "category")
        self.assertEqual(by["ao3:990004"]["hidden"][0][0], "pairing")
        self.assertEqual(res["counts"], {"total": 5, "shown": 2, "hidden": 2, "have": 1, "new": 0, "by_reason": {"category": 1, "pairing": 1}})
        # not interested
        self.assertEqual(self.req("POST", "/api/dismissed", {"site": "ao3", "sid": "990002", "title": "W990002"})[0], 200)
        self.assertEqual(j("GET", "/api/dismissed")[0]["sid"], "990002")
        res = j("POST", "/api/discover/filter", {"items": items})
        self.assertEqual({r["key"]: r["hidden"] for r in res["items"]}["ao3:990002"], [["dismissed", ""]])
        author = j("POST", "/api/discover/filter", {"items": items, "context": "author"})
        self.assertEqual({r["key"]: r["hidden"] for r in author["items"]}["ao3:990002"], [], "author lists ignore 'not interested'")
        self.assertEqual(self.req("DELETE", "/api/dismissed/ao3/990002")[0], 200)
        # plan
        plan = j("POST", "/api/discover/plan", {"specs": [{"site": "ao3", "include": ["Time Travel"]}]})
        self.assertIn("excluded_tag_names%5D=M%2FM%2CGinny+Weasley%2FHarry+Potter", plan["requests"][0]["url"])
        self.assertEqual(self.req("POST", "/api/discover/plan", {"specs": [{"site": "ao3"}]})[0], 400)
        # saved search: first run is the baseline, later new hits count (and stay new after a background check)
        s = j("POST", "/api/searches", {"name": "Zeitreise", "spec": {"site": "ao3", "include": ["Time Travel"]}, "notify": True})
        self.assertEqual(j("GET", "/api/searches/due")[0]["id"], s["id"])
        first = j("POST", "/api/discover/filter", {"items": items[1:2], "search_id": s["id"]})
        self.assertEqual(first["counts"]["new"], 0, "baseline")
        self.assertEqual(j("GET", "/api/searches/due"), [], "checked just now")
        check = j("POST", "/api/discover/filter", {"items": items[1:2] + [mk("990006")], "search_id": s["id"], "context": "check"})
        self.assertEqual(check["counts"]["new"], 1)
        listed = j("GET", "/api/searches")[0]
        self.assertEqual((listed["unseen"], listed["hits"]), (1, 2))
        ui = j("POST", "/api/discover/filter", {"items": items[1:2] + [mk("990006")], "search_id": s["id"]})
        self.assertEqual([r["key"] for r in ui["items"] if r["new"]], ["ao3:990006"], "still marked as new once in the page")
        self.assertEqual(j("GET", "/api/searches")[0]["unseen"], 0, "seen now")
        upd = j("PATCH", f"/api/searches/{s['id']}", {"spec": {"site": "ao3", "include": ["Fix-It"]}, "name": "Fix-It"})
        self.assertEqual((upd["name"], upd["last_run"]), ("Fix-It", None), "new search → new baseline")
        self.assertEqual(self.req("DELETE", f"/api/searches/{s['id']}")[0], 200)
        self.assertEqual(self.req("PATCH", f"/api/searches/{s['id']}", {"name": "x"})[0], 404)
        # FF.net fandom addresses
        self.assertEqual(self.req("POST", "/api/discover/ffn-fandoms", {"name": "Harry Potter", "url": "https://evil.example/"})[0], 400)
        j("POST", "/api/discover/ffn-fandoms", {"name": "Harry Potter", "url": "https://www.fanfiction.net/book/Harry-Potter/", "category_id": "224"})
        hp = [f for f in j("GET", "/api/discover/ffn-fandoms") if f["name"] == "Harry Potter"][0]
        self.assertEqual((hp["url"], hp["category_id"]), ("https://www.fanfiction.net/book/Harry-Potter/", "224"))
        self.req("PUT", "/api/taste", {})
        self.req("DELETE", f"/api/stories/{own}")

    def test_rating_note_shelves_bookmarks(self):
        """Own rating/note, shelves, bookmarks – incl. validation and cleanup on delete."""
        sid = self._story("880001", ["Eins", "Zwei"])
        self.assertEqual(self.req("PATCH", f"/api/stories/{sid}", {"my_rating": 4, "my_note": "  toll  "})[0], 200)
        st = json.loads(self.req("GET", f"/api/stories/{sid}")[1])
        self.assertEqual((st["my_rating"], st["my_note"]), (4, "toll"))
        self.assertEqual(self.req("PATCH", f"/api/stories/{sid}", {"my_rating": 6})[0], 400)
        self.req("PATCH", f"/api/stories/{sid}", {"my_rating": 0, "my_note": ""})
        st = json.loads(self.req("GET", f"/api/stories/{sid}")[1])
        self.assertEqual((st["my_rating"], st["my_note"]), (None, None))
        # shelves
        shelf = json.loads(self.req("POST", "/api/shelves", {"name": "Comfort"})[1])
        self.assertEqual(json.loads(self.req("POST", "/api/shelves", {"name": "comfort"})[1])["id"], shelf["id"], "name unique ignoring case")
        self.assertEqual(self.req("POST", "/api/shelves", {"name": " "})[0], 400)
        self.assertEqual(self.req("POST", f"/api/stories/{sid}/shelves", {"shelf_id": shelf["id"], "member": True})[0], 200)
        self.assertIn(shelf["id"], json.loads(self.req("GET", f"/api/stories/{sid}")[1])["shelves"])
        self.assertIn(shelf["id"], next(s for s in json.loads(self.req("GET", "/api/stories")[1]) if s["id"] == sid)["shelves"])
        self.assertEqual(self.req("POST", f"/api/stories/{sid}/shelves", {"shelf_id": 9999, "member": True})[0], 404)
        self.assertEqual(self.req("PATCH", f"/api/shelves/{shelf['id']}", {"name": "Wohlfühlen"})[0], 200)
        other = json.loads(self.req("POST", "/api/shelves", {"name": "Andere"})[1])
        self.assertEqual(self.req("PATCH", f"/api/shelves/{other['id']}", {"name": "wohlfühlen"})[0], 400, "name already taken")
        self.assertEqual(self.req("DELETE", f"/api/shelves/{other['id']}")[0], 200)
        # bookmarks
        bm = json.loads(self.req("POST", f"/api/stories/{sid}/bookmarks", {"chapter": 1, "pos": 0.4, "note": "Hier!", "quote": "Zwei"})[1])
        self.assertEqual((bm["chapter"], bm["pos"], bm["note"], bm["quote"]), (1, 0.4, "Hier!", "Zwei"))
        self.assertEqual(self.req("POST", f"/api/stories/{sid}/bookmarks", {"chapter": 7})[0], 404, "chapter doesn't exist")
        self.assertEqual(self.req("PATCH", f"/api/bookmarks/{bm['id']}", {"note": "geändert"})[0], 200)
        self.assertEqual(json.loads(self.req("GET", f"/api/stories/{sid}/bookmarks")[1])[0]["note"], "geändert")
        self.assertEqual(json.loads(self.req("GET", "/api/bookmarks")[1])[0]["title"], "Test 880001")
        # deleting also removes shelf membership and bookmarks
        self.req("DELETE", f"/api/stories/{sid}")
        self.assertEqual(json.loads(self.req("GET", "/api/bookmarks")[1]), [])
        self.assertEqual(next(x for x in json.loads(self.req("GET", "/api/shelves")[1]) if x["id"] == shelf["id"])["count"], 0)
        self.req("DELETE", f"/api/shelves/{shelf['id']}")

    def test_search_import_backup(self):
        """Full-text search (after saving/updating), applying an import, backup."""
        sid = self._story("880101", ["Harry fand den Zeitumkehrer.", "Später im Kerker."], title="Suchtest")
        for _ in range(50):     # the index is built in the background at startup
            res = json.loads(self.req("GET", "/api/search?q=zeitumkehrer", token=False)[1])
            if res["results"]:
                break
            time.sleep(0.1)
        hit = res["results"][0]
        self.assertEqual((hit["story_id"], hit["chapter"]), (sid, 0))
        self.assertEqual(hit["snippet"]["match"].lower(), "zeitumkehrer")
        self.assertEqual(json.loads(self.req("GET", '/api/search?q=%22im%20Kerker%22', token=False)[1])["results"][0]["chapter"], 1)
        self.assertEqual(self.req("GET", "/api/search?q=a", token=False)[0], 400, "zu kurz")
        self._story("880101", ["Ganz anderer Text."], title="Suchtest")
        self.assertEqual(json.loads(self.req("GET", "/api/search?q=zeitumkehrer", token=False)[1])["results"], [], "old text removed from the index")
        # import: read + favorite + shelf, missing ones are reported, never downgrade
        res = json.loads(self.req("POST", "/api/import/apply", {"items": [{"site": "ao3", "sid": "880101", "last_visited": 1700000000},
              {"site": "ao3", "sid": "999999"}], "read_state": "read", "favorite": True, "shelf": "AO3-Verlauf"})[1])
        self.assertEqual((res["matched"], res["changed"], res["missing"]), (1, 1, [{"site": "ao3", "sid": "999999"}]))
        st = json.loads(self.req("GET", f"/api/stories/{sid}")[1])
        self.assertEqual((st["read_state"], st["favorite"], st["last_opened"]), ("read", 1, 1700000000))
        self.req("POST", "/api/import/apply", {"items": [{"site": "ao3", "sid": "880101"}], "read_state": "reading"})
        self.assertEqual(json.loads(self.req("GET", f"/api/stories/{sid}")[1])["read_state"], "read", "not downgraded")
        self.assertEqual(self.req("POST", "/api/import/apply", {"items": [], "read_state": "quatsch"})[0], 400)
        # backup
        b = json.loads(self.req("POST", "/api/backup", {})[1])
        self.assertRegex(b["name"], r"^library-\d{4}-\d{2}-\d{2}\.db$")
        self.assertIn(b["name"], [x["name"] for x in json.loads(self.req("GET", "/api/backups", token=False)[1])["backups"]])
        self.req("DELETE", f"/api/stories/{sid}")

    def test_removed_watch(self):
        """Deleted-online watch: "not found" sets removed_at, a successful check clears it; checked less often."""
        sid = self._story("880201", ["x"])
        self.req("POST", f"/api/stories/{sid}/checked", {"error": "not_found"})
        st = json.loads(self.req("GET", f"/api/stories/{sid}")[1])
        self.assertIsNotNone(st["removed_at"])
        self.req("POST", f"/api/stories/{sid}/checked", {"error": "login"})
        self.assertIsNotNone(json.loads(self.req("GET", f"/api/stories/{sid}")[1])["removed_at"], "other errors change nothing")
        self.req("POST", f"/api/stories/{sid}/checked", {"remote_chapters": 1})
        self.assertIsNone(json.loads(self.req("GET", f"/api/stories/{sid}")[1])["removed_at"])
        from core.db_crawl import CrawlMixin
        cfg = {"crawl_complete_days": 7, "crawl_interval_min": 60, "crawl_stale_days": 365}
        self.assertEqual(CrawlMixin.check_interval({"status": "in_progress", "updated": "", "removed_at": 1.0}, cfg, time.time()), 7 * 86400)
        self.req("DELETE", f"/api/stories/{sid}")

    def test_opds_and_lan(self):
        """OPDS feeds and the home network server: password, read-only, only allowed routes, no token in pages."""
        import base64
        sid = self._story("880301", ["x"], title="OPDS & <Test>")
        st, raw, h = self.req("GET", "/opds", token=False)
        self.assertEqual(st, 200); self.assertIn("kind=navigation", h["Content-Type"])
        st, raw, h = self.req("GET", "/opds/all", token=False)
        self.assertIn(f'/api/stories/{sid}/epub'.encode(), raw)
        self.assertIn(b"OPDS &amp; &lt;Test&gt;", raw)
        self.assertEqual(self.req("GET", "/opds/nichts", token=False)[0], 404)
        # switch the home network on
        port = free_port()
        self.req("PATCH", "/api/settings", {"lan_enabled": True, "lan_port": port})
        info = json.loads(self.req("GET", "/api/lan")[1])
        self.assertTrue(info["running"], info)
        self.assertEqual(self.req("GET", "/api/lan", token=False)[0], 401, "password only visible with the token")
        pw = json.loads((Path(self.tmp.name) / "config.json").read_text())["read_token"]
        self.assertEqual(info["password"], pw)

        def lan(method, path, password=pw, body=None):
            r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method, data=json.dumps(body).encode() if body else None)
            if password is not None:
                r.add_header("Authorization", "Basic " + base64.b64encode(f"fanshelf:{password}".encode()).decode())
            try:
                with urllib.request.urlopen(r) as resp:
                    return resp.status, resp.read(), resp.headers
            except urllib.error.HTTPError as e:
                return e.code, e.read(), e.headers

        st, _, h = lan("GET", "/opds", password=None)
        self.assertEqual(st, 401); self.assertIn("Basic", h["WWW-Authenticate"])
        self.assertEqual(lan("GET", "/opds", password="falsch")[0], 401)
        self.assertEqual(lan("GET", "/opds")[0], 200)
        self.assertEqual(lan("GET", "/opds")[2]["Cross-Origin-Resource-Policy"], "same-origin")
        self.assertEqual(lan("GET", f"/api/stories/{sid}/epub")[0], 200)
        st, page, _ = lan("GET", "/")
        self.assertEqual(st, 200)
        self.assertNotIn(self.token.encode(), page, "no write token on the home network")
        self.assertIn(b'name="fs-readonly"', page)
        self.assertEqual(lan("POST", "/api/stories", body={"x": 1})[0], 405)
        self.assertEqual(lan("DELETE", f"/api/stories/{sid}")[0], 405)
        self.assertEqual(lan("GET", "/api/lan")[0], 404, "password page not on the home network")
        self.assertEqual(lan("GET", "/api/crawl/queue")[0], 404, "only allowed routes")
        # switch off → port closed
        self.req("PATCH", "/api/settings", {"lan_enabled": False})
        with self.assertRaises(OSError):
            urllib.request.urlopen(f"http://127.0.0.1:{port}/opds", timeout=2)
        self.req("DELETE", f"/api/stories/{sid}")

    @unittest.skipIf(os.name == "nt", "Windows has no Unix file modes")
    def test_file_permissions(self):
        """Data folder for the own user only: folders 700, database/config/backups 600."""
        import stat
        self.req("POST", "/api/backup", {})
        data = Path(self.tmp.name)
        mode = lambda p: stat.S_IMODE(os.stat(p).st_mode)
        self.assertEqual(mode(data), 0o700)
        for f in ["library.db", "config.json"]:
            self.assertEqual(mode(data / f), 0o600, f)
        backups = list((data / "backups").glob("library-*.db"))
        self.assertTrue(backups)
        self.assertEqual(mode(data / "backups"), 0o700)
        self.assertEqual(mode(backups[0]), 0o600)

    def test_private_networks_only(self):
        """Home network server: private networks only (RFC 1918, ULA, link-local, loopback), no carrier-grade NAT, nothing public."""
        from core.security import is_private_client
        for ok in ["192.168.178.20", "10.1.2.3", "172.16.0.9", "127.0.0.1", "::1", "fd00::1", "fe80::2%wlan0", "::ffff:10.0.0.7"]:
            self.assertTrue(is_private_client(ok), ok)
        for bad in ["8.8.8.8", "100.64.1.1", "172.32.1.1", "2001:4860::8888", "kaputt"]:
            self.assertFalse(is_private_client(bad), bad)
        # the main server in network mode allows Tailscale's range, but still nothing public
        self.assertTrue(is_private_client("100.101.1.2", allow_cgnat=True))
        self.assertFalse(is_private_client("8.8.8.8", allow_cgnat=True))

    def test_kosync(self):
        """KOReader sync on the home network: stable EPUB hashes, login via MD5, position back and forth,
        conflict "last read wins", the home network reader saves progress, switching off."""
        import base64, hashlib
        from core import kosync
        long = " ".join(["Satz"] * 300)
        sid = self._story("880401", [long, long, long], title="Sync-Test", status="complete")
        port = free_port()
        self.req("PATCH", "/api/settings", {"lan_enabled": True, "lan_port": port, "lan_sync": True})
        pw = json.loads((Path(self.tmp.name) / "config.json").read_text())["read_token"]
        key = hashlib.md5(pw.encode()).hexdigest()

        def lan(method, path, body=None, auth="key", k=key):
            r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method,
                                       data=json.dumps(body).encode() if body is not None else None)
            r.add_header("Content-Type", "application/json")
            if auth == "key":
                r.add_header("x-auth-user", "fanshelf"); r.add_header("x-auth-key", k)
            elif auth == "basic":
                r.add_header("Authorization", "Basic " + base64.b64encode(f"fanshelf:{pw}".encode()).decode())
            try:
                with urllib.request.urlopen(r) as resp:
                    return resp.status, resp.read()
            except urllib.error.HTTPError as e:
                return e.code, e.read()

        try:
            # the EPUB is byte-identical on repeated download → same document hash
            st, epub1 = lan("GET", f"/api/stories/{sid}/epub", auth="basic")
            _, epub2 = lan("GET", f"/api/stories/{sid}/epub", auth="basic")
            self.assertEqual(st, 200); self.assertEqual(epub1, epub2)
            doc = kosync.partial_md5(epub1)
            # login
            self.assertEqual(lan("GET", "/healthcheck", auth=None)[0], 200)
            self.assertEqual(lan("GET", "/users/auth")[0], 200)
            self.assertEqual(lan("GET", "/users/auth", k="0" * 32)[0], 401)
            self.assertEqual(lan("GET", "/users/auth", auth=None)[0], 401)
            self.assertEqual(lan("POST", "/users/create", {"username": "x", "password": "y"})[0], 402)
            self.assertEqual(lan("GET", "/kosync/users/auth")[0], 200, "also with path prefix")
            # unknown document → empty
            self.assertEqual(json.loads(lan("GET", "/syncs/progress/" + "ab" * 16)[1]), {})
            # device reports: chapter 2 (DocFragment 4 = title page + 2), middle of the paragraph
            xp = "/body/DocFragment[4]/body/p/text().600"
            st, raw = lan("PUT", "/syncs/progress", {"document": doc, "progress": xp, "percentage": 0.8,
                                                     "device": "KOReader", "device_id": "dev1"})
            self.assertEqual(st, 200, raw); self.assertEqual(json.loads(raw)["document"], doc)
            story = json.loads(self.req("GET", f"/api/stories/{sid}")[1])
            self.assertEqual(story["progress_chapter"], 2)
            self.assertTrue(0.3 < story["progress_pos"] < 0.6, story["progress_pos"])
            self.assertEqual(story["progress_device"], "KOReader")
            self.assertEqual(story["read_state"], "reading")
            # the request returns the device's own report exactly
            got = json.loads(lan("GET", f"/syncs/progress/{doc}")[1])
            self.assertEqual((got["progress"], got["device_id"]), (xp, "dev1"))
            # read on in Fanshelf → the device gets Fanshelf's position as XPointer + percentage
            time.sleep(1.2)
            self.req("PATCH", f"/api/stories/{sid}", {"progress_chapter": 0, "progress_pos": 0.0})
            got = json.loads(lan("GET", f"/syncs/progress/{doc}")[1])
            self.assertTrue(got["progress"].startswith("/body/DocFragment[2]/body"), got)
            self.assertEqual(got["device"], "Fanshelf"); self.assertLess(got["percentage"], 0.05)
            # read to the end → a complete story counts as read
            lan("PUT", "/syncs/progress", {"document": doc, "progress": "/body/DocFragment[4]/body/p/text().1490",
                                           "percentage": 1.0, "device": "KOReader", "device_id": "dev1"})
            self.assertEqual(json.loads(self.req("GET", f"/api/stories/{sid}")[1])["read_state"], "read")
            # the home network reader may only save progress
            self.assertEqual(lan("POST", f"/api/stories/{sid}/progress", {"chapter": 1, "pos": 0.25}, auth="basic")[0], 200)
            story = json.loads(self.req("GET", f"/api/stories/{sid}")[1])
            self.assertEqual((story["progress_chapter"], story["progress_pos"]), (1, 0.25))
            self.assertEqual(story["progress_device"], "Fanshelf (home network)")
            self.assertEqual(lan("POST", f"/api/stories/{sid}/progress", {"chapter": 1}, auth=None)[0], 401)
            self.assertEqual(lan("PATCH", f"/api/stories/{sid}", {"favorite": True}, auth="basic")[0], 405)
            st, page = lan("GET", "/", auth="basic")
            self.assertIn(b'name="fs-sync"', page)
            # the local server has no sync
            self.assertEqual(self.req("GET", "/users/auth")[0], 404)
            # switch off
            self.req("PATCH", "/api/settings", {"lan_sync": False})
            self.assertEqual(lan("GET", "/users/auth")[0], 404)
            self.assertEqual(lan("POST", f"/api/stories/{sid}/progress", {"chapter": 0}, auth="basic")[0], 405)
            self.assertNotIn(b'name="fs-sync"', lan("GET", "/", auth="basic")[1])
        finally:
            self.req("PATCH", "/api/settings", {"lan_enabled": False, "lan_sync": True})
            self.req("DELETE", f"/api/stories/{sid}")

    def test_lan_https(self):
        """Home network with HTTPS: self-signed certificate, fingerprint in /api/lan, Basic Auth over TLS."""
        import base64, shutil, ssl
        from core import security
        if not security.find_openssl():
            self.skipTest("openssl missing")
        port = free_port()
        self.req("PATCH", "/api/settings", {"lan_enabled": True, "lan_port": port, "lan_https": True})
        info = json.loads(self.req("GET", "/api/lan")[1])
        self.assertTrue(info["running"] and info["https"], info)
        self.assertRegex(info["fingerprint"], r"^([0-9A-F]{2}:){31}[0-9A-F]{2}$")
        self.assertTrue(all(u.startswith("https://") for u in info["urls"]))
        ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
        pw = json.loads((Path(self.tmp.name) / "config.json").read_text())["read_token"]
        r = urllib.request.Request(f"https://127.0.0.1:{port}/opds")
        r.add_header("Authorization", "Basic " + base64.b64encode(f"x:{pw}".encode()).decode())
        with urllib.request.urlopen(r, context=ctx) as resp:
            self.assertEqual(resp.status, 200)
        with self.assertRaises(OSError):   # without TLS the port doesn't talk
            urllib.request.urlopen(f"http://127.0.0.1:{port}/opds", timeout=3).read()
        key = Path(self.tmp.name) / "tls" / "key.pem"
        import stat
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(os.stat(key).st_mode), 0o600)
        self.req("PATCH", "/api/settings", {"lan_enabled": False, "lan_https": False})

    def test_security(self):
        self.assertEqual(self.req("POST", "/api/stories", SAMPLE, token=False)[0], 401)
        self.assertEqual(self.req("GET", "/api/stories", host="evil.example:%d" % self.port)[0], 403)
        st, raw, h = self.req("GET", "/")
        self.assertEqual(st, 200); self.assertIn("script-src 'self'", h["Content-Security-Policy"])
        self.assertIn(self.token.encode(), raw)
        self.assertIsNone(h.get("Access-Control-Allow-Origin"))
        self.assertEqual(self.req("GET", "/static/../fanshelf.py")[0], 404)
        self.assertEqual(self.req("POST", "/api/stories", {"site": "x", "sid": "1", "chapters": []})[0], 400)

    def test_robustness(self):
        # static files: ETag → 304 on the second request
        st, raw, h = self.req("GET", "/static/app.css")
        self.assertEqual(st, 200); self.assertIn("ETag", h)
        r = urllib.request.Request(self.base + "/static/app.css", headers={"If-None-Match": h["ETag"]})
        try:
            urllib.request.urlopen(r); self.fail("304 erwartet")
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 304)
        # broken / wrong body → 400 (not a dropped connection)
        r = urllib.request.Request(self.base + "/api/stories", data=b"{kaputt", method="POST",
                                   headers={"X-Fanshelf-Token": self.token, "Content-Type": "application/json"})
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(r)
        self.assertEqual(cm.exception.code, 400)
        self.assertEqual(self.req("PATCH", "/api/settings", ["liste"])[0], 400)
        self.assertEqual(self.req("PATCH", "/api/stories/1", {"progress_chapter": "x"})[0], 400)
        # check report for a deleted story → 404 instead of a database error
        self.assertEqual(self.req("POST", "/api/stories/99999/checked",
                                  {"remote_chapters": 3, "series": [{"id": "1", "name": "S", "part": 1}]})[0], 404)
        self.assertEqual(self.req("DELETE", "/api/stories/99999")[0], 404)
        self.assertEqual(self.req("GET", "/api/stories/99999/epub")[0], 404)
        self.assertEqual(self.req("GET", "/api/gibtsnicht")[0], 404)
        self.assertEqual(self.req("TRACE", "/api/stories")[0], 501)   # method doesn't exist

    def test_settings_and_language(self):
        st, raw, _ = self.req("GET", "/api/settings")
        cfg = json.loads(raw)
        self.assertEqual(cfg["language"], "de"); self.assertTrue(cfg["crawl_enabled"])
        self.assertEqual(self.req("PATCH", "/api/settings", {"language": "fr"})[0], 400)
        self.assertEqual(self.req("PATCH", "/api/settings", {"crawl_interval_min": 1})[0], 400)
        self.assertEqual(self.req("PATCH", "/api/settings", {"language": "x"}, token=False)[0], 401)
        st, raw, _ = self.req("PATCH", "/api/settings", {"language": "en", "crawl_interval_min": 120})
        self.assertEqual(json.loads(raw)["crawl_interval_min"], 120)
        self.assertIn(b'<html lang="en">', self.req("GET", "/")[1])
        st, raw, _ = self.req("GET", "/api/health")
        self.assertEqual(json.loads(raw)["language"], "en")
        self.req("PATCH", "/api/settings", {"language": "de", "crawl_interval_min": 60})

    def test_crawl_flow(self):
        sid = json.loads(self.req("POST", "/api/stories", dict(SAMPLE, sid="777"))[1])["id"]
        # freshly loaded → not due
        q = json.loads(self.req("GET", "/api/crawl/queue")[1])
        self.assertNotIn(sid, [i["id"] for i in q["items"]])
        # report a check: 5 chapters online
        self.assertEqual(self.req("POST", f"/api/stories/{sid}/checked", {"remote_chapters": 5})[0], 200)
        s = json.loads(self.req("GET", f"/api/stories/{sid}")[1])
        self.assertEqual(s["remote_chapters"], 5); self.assertIsNone(s["check_error"])
        self.req("POST", f"/api/stories/{sid}/checked", {"error": "not_found"})
        s = json.loads(self.req("GET", f"/api/stories/{sid}")[1])
        self.assertEqual(s["check_error"], "not_found"); self.assertEqual(s["remote_chapters"], 5)
        # report
        self.assertEqual(self.req("POST", "/api/crawl/report", {"started": 1, "finished": 2, "checked": 3, "updated": 1, "errors": 0, "paused": []})[0], 200)
        st = json.loads(self.req("GET", "/api/crawl/status")[1])
        self.assertEqual(st["report"]["checked"], 3); self.assertIsNotNone(st["extension_seen"])
        self.assertEqual(self.req("POST", "/api/crawl/report", {}, token=False)[0], 401)
        self.req("DELETE", f"/api/stories/{sid}")


class CrossSiteTest(unittest.TestCase):
    def test_classify(self):
        from core.match import classify
        ffn = {"title": "Harry Potter and the Methods of Rationality", "author": "Less Wrong", "fandoms": ["Harry Potter"]}
        self.assertEqual(classify({"title": "Harry Potter and the Methods of Rationality", "author": "LessWrong",
                                   "fandoms": ["Harry Potter - J. K. Rowling"]}, ffn), "strong")
        self.assertEqual(classify({"title": "Harry Potter & the Methods of Rationality!", "author": "Less Wrong"}, ffn), "strong")
        self.assertEqual(classify({"title": "Harry Potter and the Methods of Rationality", "author": "Someone Else",
                                   "fandoms": ["Harry Potter - J. K. Rowling"]}, ffn), "weak")
        self.assertIsNone(classify({"title": "Harry Potter and the Methods of Rationality", "author": "Someone Else",
                                    "fandoms": ["Naruto"]}, ffn))
        self.assertIsNone(classify({"title": "A Completely Different Story", "author": "Less Wrong"}, ffn))
        self.assertEqual(classify({"title": "The Phantom", "author": "Musterautor, CoAuthor"},
                                  {"title": "Phantom", "author": "musterautor"}), "strong")

    def test_lookup_alias_merge(self):
        with temp_dir() as d:
            lib = Library(f"{d}/lib.db")
            ch = lambda n: [{"title": f"C{i+1}", "html": f"<p>{i}</p>"} for i in range(n)]
            ffn = lib.upsert_story(dict(site="ffnet", sid="555", url="https://ffn/s/555", title="Phantom of Hogwarts",
                                        author="Musterautor", fandoms=["Harry Potter"], chapters=ch(10)))["id"]
            lib.update_meta(ffn, {"opened": True, "progress_chapter": 4, "favorite": True})
            # AO3 page: matching finds the FF.net version
            r = lib.lookup("ao3", "999", title="Phantom of Hogwarts", author="Musterautor",
                           fandoms=["Harry Potter - J. K. Rowling"])
            self.assertFalse(r["exists"]); self.assertEqual(r["match"]["type"], "strong"); self.assertEqual(r["match"]["id"], ffn)
            # shorter AO3 version → only link, overwrite nothing
            res = lib.upsert_story(dict(site="ao3", sid="999", url="https://ao3/works/999", title="Phantom of Hogwarts",
                                        author="Musterautor", chapters=ch(8), merge_into=ffn))
            self.assertTrue(res["kept"]); self.assertEqual(res["chapter_count"], 10)
            r = lib.lookup("ao3", "999")
            self.assertTrue(r["exists"]); self.assertEqual(r["via"], "alias"); self.assertEqual(r["site"], "ffnet")
            # AO3 later has more chapters → AO3 becomes primary, FF.net alias, progress stays
            res = lib.upsert_story(dict(site="ao3", sid="999", url="https://ao3/works/999", title="Phantom of Hogwarts",
                                        author="Musterautor", chapters=ch(12)))
            self.assertEqual(res["id"], ffn); self.assertEqual(res["new_chapters"], 2)
            s = lib.get_story(ffn)
            self.assertEqual((s["site"], s["sid"], s["chapter_count"]), ("ao3", "999", 12))
            self.assertEqual(s["progress_chapter"], 4); self.assertEqual(s["favorite"], 1)
            self.assertEqual([(a["site"], a["sid"]) for a in s["aliases"]], [("ffnet", "555")])
            self.assertEqual(lib.lookup("ffnet", "555")["id"], ffn)
            self.assertEqual(len(lib.list_stories()), 1)   # no duplicates
            # bulk lookup (direct + alias)
            many = lib.lookup_many([{"site": "ao3", "sid": "999"}, {"site": "ffnet", "sid": "555"}, {"site": "ao3", "sid": "1"}])
            self.assertEqual(sorted(many), ["ao3:999", "ffnet:555"]); self.assertEqual(many["ffnet:555"]["via"], "alias")
            # link manually + protection against linking a separately saved story
            other = lib.upsert_story(dict(site="ffnet", sid="777", title="X", chapters=ch(1)))["id"]
            with self.assertRaises(ValueError):
                lib.add_alias(ffn, "ffnet", "777")
            self.assertTrue(lib.add_alias(other, "ao3", "1234"))
            # deleting also removes the aliases
            lib.delete_story(ffn)
            self.assertFalse(lib.lookup("ffnet", "555")["exists"])


class SeriesTest(unittest.TestCase):
    def test_series(self):
        with temp_dir() as d:
            lib = Library(f"{d}/lib.db")
            ch = lambda n: [{"title": f"C{i+1}", "html": "<p>x</p>"} for i in range(n)]
            info = {"id": "3084219", "name": "The Cadence Opus", "total": 3, "complete": False,
                    "works": [{"sid": "100", "title": "Teil Eins"}, {"sid": "200", "title": "Teil Zwei"},
                              {"sid": "300", "title": "Teil Drei"}]}
            ser = lambda part: [{"id": "3084219", "name": "The Cadence Opus", "part": part}]
            t2 = lib.upsert_story(dict(site="ao3", sid="200", title="Teil Zwei", chapters=ch(2),
                                       series=ser(2), series_info=[info]))["id"]
            # part 1 only saved as the FF.net version, but linked with AO3
            t1 = lib.upsert_story(dict(site="ffnet", sid="9", title="Teil Eins", chapters=ch(1)))["id"]
            lib.add_alias(t1, "ao3", "100")
            lib.mark_checked(t1, 1, series=ser(1))
            got = lib.list_series()
            self.assertEqual(len(got), 1)
            s0 = got[0]
            self.assertEqual((s0["name"], s0["total"], s0["saved"]), ("The Cadence Opus", 3, 2))
            self.assertEqual([w["story_id"] for w in s0["works"]], [t1, t2, None])
            st = lib.get_story(t2)["series"][0]
            self.assertEqual((st["part"], st["prev"]["story_id"], st["next"]["sid"], st["next"]["story_id"]), (2, t1, "300", None))
            self.assertEqual(lib.list_stories()[0]["series"][0]["total"], 3)
            # payload without series field (e.g. FF.net merge) leaves the link alone
            lib.upsert_story(dict(site="ao3", sid="200", title="Teil Zwei", chapters=ch(3)))
            self.assertEqual(len(lib.get_story(t2)["series"]), 1)
            # work removed from the series
            lib.upsert_story(dict(site="ao3", sid="200", title="Teil Zwei", chapters=ch(3), series=[]))
            self.assertEqual(lib.get_story(t2)["series"], [])

    def test_series_from_old_tags(self):
        """Stories from versions < 2.3: series right away from "Part N of NAME", later replaced by the real series."""
        import sqlite3
        with temp_dir() as d:
            lib = Library(f"{d}/lib.db")
            ch = [{"title": "C", "html": "<p>x</p>"}]
            a = lib.upsert_story(dict(site="ao3", sid="14949759", title="A Step to the Right", chapters=ch,
                                      tags={"series": ["Part 1 of A Step to the Right"]}))["id"]
            b = lib.upsert_story(dict(site="ao3", sid="96458496", title="Another Dimension", chapters=ch,
                                      tags={"series": ["Part 3 of A Step to the Right"]}))["id"]
            lib.conn.close()
            lib = Library(f"{d}/lib.db")          # restart → migration
            ser = lib.list_series()
            self.assertEqual(len(ser), 1)
            self.assertEqual(ser[0]["name"], "A Step to the Right")
            self.assertEqual([(w["part"], w["story_id"]) for w in ser[0]["works"]], [(1, a), (3, b)])
            self.assertEqual(lib.list_stories()[0]["series"][0]["part"] in (1, 3), True)
            # the crawler delivers the real series → the placeholder disappears
            info = {"id": "1313258", "name": "A Step to the Right", "total": 3, "complete": True,
                    "works": [{"sid": "14949759", "title": "A Step to the Right"}, {"sid": "1", "title": "Mitte"},
                              {"sid": "96458496", "title": "Another Dimension"}]}
            lib.mark_checked(a, 1, series=[{"id": "1313258", "name": "A Step to the Right", "part": 1}], series_info=[info])
            lib.mark_checked(b, 1, series=[{"id": "1313258", "name": "A Step to the Right", "part": 3}])
            ser = lib.list_series()
            self.assertEqual([x["id"] for x in ser], ["1313258"])
            self.assertEqual(ser[0]["saved"], 2); self.assertEqual(ser[0]["total"], 3)
            lib2 = Library(f"{d}/lib.db")          # another start creates no placeholders anymore
            self.assertEqual([x["id"] for x in lib2.list_series()], ["1313258"])

    def test_auto_reload(self):
        self._auto_reload({})

    def test_auto_reload_supervisor(self):
        """The Windows way (supervisor + child), tested on every system."""
        self._auto_reload({"FANSHELF_SUPERVISOR": "1"})

    def test_supervised_child_stops_with_supervisor(self):
        """If the supervisor is killed hard, its child must not keep running (and keep the port)."""
        with temp_dir() as d:
            port = free_port()
            proc = subprocess.Popen([sys.executable, str(ROOT / "fanshelf.py"), "--port", str(port), "--data-dir", f"{d}/data",
                                     "--quiet", "--auto-reload"], env={**os.environ, "FANSHELF_SUPERVISOR": "1"},
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _ in range(60):
                try:
                    urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1); break
                except OSError:
                    time.sleep(0.25)
            else:
                proc.kill(); self.fail("server did not start")
            proc.kill(); proc.wait()          # no chance to clean up
            wait_port_closed(port, timeout=10)
            with self.assertRaises(OSError):
                urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1)

    def test_output_without_console(self):
        """pythonw.exe: no stdout/stderr → logs go to fanshelf.log; unprintable characters never crash."""
        with temp_dir() as d:
            code = ("import sys; sys.stdout = None; sys.stderr = None\n"
                    f"sys.path.insert(0, {str(ROOT)!r}); import fanshelf; from pathlib import Path\n"
                    f"fanshelf.setup_output(Path({d!r}))\n"
                    "print('Fanshelf läuft ✓ 漢字'); sys.stderr.write('[fanshelf] saved: Ünïcödé\\n')")
            subprocess.run([sys.executable, "-c", code], check=True, timeout=30)
            log = (Path(d) / "fanshelf.log").read_text("utf-8")
            self.assertIn("Fanshelf läuft ✓ 漢字", log)
            self.assertIn("Ünïcödé", log)
            # a console that can only do ASCII: escaped instead of an exception
            code = (f"import sys; sys.path.insert(0, {str(ROOT)!r}); import fanshelf; from pathlib import Path\n"
                    f"fanshelf.setup_output(Path({d!r})); print('漢字 ✓')")
            out = subprocess.run([sys.executable, "-c", code], capture_output=True, timeout=30,
                                 env={**os.environ, "PYTHONIOENCODING": "ascii"})
            self.assertEqual(out.returncode, 0, out.stderr)
            self.assertIn(b"\\u6f22", out.stdout)

    def test_default_data_dir(self):
        import fanshelf
        if os.name == "nt":
            self.assertEqual(fanshelf.default_data_dir().name, "Fanshelf")
            self.assertIn("AppData", str(fanshelf.default_data_dir()))
        else:
            self.assertEqual(fanshelf.default_data_dir().name, "fanshelf")

    def _auto_reload(self, env):
        import shutil
        with temp_dir() as d:
            app = Path(d) / "app"
            shutil.copytree(ROOT, app, ignore=shutil.ignore_patterns("__pycache__", "tests"))
            port = free_port()
            proc = subprocess.Popen([sys.executable, str(app / "fanshelf.py"), "--port", str(port), "--data-dir", f"{d}/data",
                                     "--quiet", "--auto-reload"], env={**os.environ, **env},
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                def version():
                    for _ in range(60):
                        try:
                            return json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1).read())["version"]
                        except OSError:
                            time.sleep(0.25)
                v1 = version()
                init = app / "core" / "__init__.py"
                init.write_text('VERSION = "9.9.9"\n')
                for _ in range(40):
                    time.sleep(0.5)
                    try:
                        if version() == "9.9.9":
                            break
                    except Exception:
                        pass
                self.assertNotEqual(v1, "9.9.9")
                self.assertEqual(version(), "9.9.9")
            finally:
                proc.terminate(); proc.wait()
                wait_port_closed(port)   # Windows: the supervised child follows a moment later

    def test_backfill_queue(self):
        with temp_dir() as d:
            lib = Library(f"{d}/lib.db")
            old = lib.upsert_story(dict(site="ao3", sid="1", title="Alt", status="complete",
                                        chapters=[{"title": "C", "html": "<p>x</p>"}]))["id"]   # without series field (v2.2)
            ffn = lib.upsert_story(dict(site="ffnet", sid="2", title="F", status="complete",
                                        chapters=[{"title": "C", "html": "<p>x</p>"}]))["id"]
            q = lib.crawl_queue()
            self.assertEqual([i["id"] for i in q["items"]], [old])     # AO3 only, once
            self.assertIn("series_fetched", q)
            lib.mark_checked(old, 1, series=[])
            self.assertEqual(lib.crawl_queue()["items"], [])            # then the normal rhythm


class FandomTest(unittest.TestCase):
    def test_canonical(self):
        from core.fandoms import canonical, canonical_list
        cases = {
            "Harry Potter - J. K. Rowling": "Harry Potter",
            "Harry Potter": "Harry Potter",
            "Percy Jackson and the Olympians & Related Fandoms - All Media Types": "Percy Jackson and the Olympians",
            "Percy Jackson and the Olympians": "Percy Jackson and the Olympians",
            "Sherlock (TV)": "Sherlock",
            "Doctor Who (2005) (TV)": "Doctor Who",
            "Discworld - Terry Pratchett": "Discworld",
            "僕のヒーローアカデミア | Boku no Hero Academia | My Hero Academia": "My Hero Academia",
            "Harry Potter and the Cursed Child - Thorne & Tiffany": "Harry Potter and the Cursed Child",
            "Marvel Cinematic Universe": "Marvel Cinematic Universe",
            "Anime X-overs": "Anime X-overs",
            "Spider-Man": "Spider-Man",
            "  Worm  ": "Worm",
        }
        for raw, want in cases.items():
            self.assertEqual(canonical(raw), want, raw)
        self.assertEqual(canonical_list(["Harry Potter - J. K. Rowling", "Harry Potter (Movies)", "harry potter", "Naruto"]),
                         ["Harry Potter", "Naruto"])

    def test_save_and_migrate(self):
        import sqlite3
        with temp_dir() as d:
            # existing data like yours: AO3 variant + FF.net name
            con = sqlite3.connect(f"{d}/lib.db"); con.close()
            lib = Library(f"{d}/lib.db")
            ch = [{"title": "C", "html": "<p>x</p>"}]
            a = lib.upsert_story(dict(site="ffnet", sid="1", title="A", fandoms=["Harry Potter", "Inheritance Cycle"], chapters=ch))["id"]
            b = lib.upsert_story(dict(site="ao3", sid="2", title="B", fandoms=["Harry Potter - J. K. Rowling"], series=[], chapters=ch,
                                      tags={"freeform": ["Slow Burn"]}))["id"]
            sb = lib.get_story(b)
            self.assertEqual(sb["fandoms"], ["Harry Potter"])
            self.assertEqual(sb["tags"]["fandom_tags"], ["Harry Potter - J. K. Rowling"])   # the original is kept
            self.assertEqual(sb["tags"]["freeform"], ["Slow Burn"])
            self.assertNotIn("fandom_tags", lib.get_story(a)["tags"])                        # unchanged → nothing extra
            # old database with raw names → normalized at startup
            lib.conn.execute("UPDATE stories SET fandoms=?, tags='{}' WHERE id=?",
                             (json.dumps(["Harry Potter - J. K. Rowling", "Percy Jackson and the Olympians & Related Fandoms - All Media Types"]), b))
            lib.conn.commit(); lib.conn.close()
            lib = Library(f"{d}/lib.db")
            sb = lib.get_story(b)
            self.assertEqual(sb["fandoms"], ["Harry Potter", "Percy Jackson and the Olympians"])
            bak = Path(f"{d}/lib.db.before-fandom-cleanup.bak")
            self.assertTrue(bak.exists(), "safety copy before the cleanup")
            with contextlib.closing(sqlite3.connect(bak)) as con:
                old = con.execute("SELECT fandoms FROM stories WHERE id=?", (b,)).fetchone()[0]
            self.assertIn("J. K. Rowling", old)
            self.assertEqual(len(sb["tags"]["fandom_tags"]), 2)
            all_f = sorted({f for s in lib.list_stories() for f in s["fandoms"]})
            self.assertEqual(all_f, ["Harry Potter", "Inheritance Cycle", "Percy Jackson and the Olympians"])
            # the spelling of an existing name is taken over
            c = lib.upsert_story(dict(site="ffnet", sid="3", title="C", fandoms=["harry potter"], chapters=ch))["id"]
            self.assertEqual(lib.get_story(c)["fandoms"], ["Harry Potter"])
            # crosspost matching keeps working
            r = lib.lookup("ao3", "99", title="A", author="", fandoms=["Harry Potter - J. K. Rowling"])
            self.assertFalse(r["exists"])


class QueueLogicTest(unittest.TestCase):
    def test_intervals(self):
        from core.db import DEFAULT_SETTINGS
        cfg = dict(DEFAULT_SETTINGS)
        now = 1_800_000_000
        iv = Library.check_interval
        self.assertEqual(iv({"status": "in_progress", "updated": "2027-01-01"}, cfg, now), 3600)
        self.assertEqual(iv({"status": "complete", "updated": ""}, cfg, now), 7 * 86400)
        self.assertEqual(iv({"status": "in_progress", "updated": "2020-01-01"}, cfg, now), 86400)  # quiet for a long time
        self.assertIsNone(iv({"status": "complete", "updated": ""}, dict(cfg, crawl_complete_days=0), now))

    def test_queue_and_migration(self):
        import sqlite3
        with temp_dir() as d:
            # old 1.0 database without the new columns
            con = sqlite3.connect(f"{d}/lib.db")
            con.execute("CREATE TABLE stories (id INTEGER PRIMARY KEY, site TEXT, sid TEXT, url TEXT, title TEXT, "
                        "author TEXT, author_url TEXT, summary TEXT, fandoms TEXT, rating TEXT, language TEXT, status TEXT, "
                        "words INTEGER, chapters_total INTEGER, chapter_count INTEGER, published TEXT, updated TEXT, tags TEXT, "
                        "added_at REAL, fetched_at REAL, read_state TEXT, favorite INTEGER, progress_chapter INTEGER, "
                        "progress_pos REAL, seen_chapters INTEGER, last_opened REAL, UNIQUE(site, sid))")
            con.commit(); con.close()
            lib = Library(f"{d}/lib.db")
            a = lib.upsert_story(dict(SAMPLE, sid="1"))["id"]
            b = lib.upsert_story(dict(SAMPLE, sid="2", status="complete"))["id"]
            later = time.time() + 2 * 3600
            ids = [i["id"] for i in lib.crawl_queue(now=later)["items"]]
            self.assertEqual(ids, [a])                       # complete ones not due yet
            ids = [i["id"] for i in lib.crawl_queue(now=time.time() + 8 * 86400)["items"]]
            self.assertEqual(sorted(ids), sorted([a, b]))


class KosyncTest(unittest.TestCase):
    """Conversion between KOReader data and Fanshelf positions."""

    def test_partial_md5_samples(self):
        from core import kosync
        import hashlib
        data = bytes(range(256)) * 400            # 102400 bytes
        m = hashlib.md5()
        for off in [0, 1024, 4096, 16384, 65536]:
            m.update(data[off:off + 1024])
        self.assertEqual(kosync.partial_md5(data), m.hexdigest())

    def test_xpointer_roundtrip(self):
        from core import kosync
        html = '<div class="u"><p>Eins zwei drei.</p><p>Vier <em>fünf</em>.</p><hr/><p>' + "lang " * 80 + "</p></div>"
        xp = kosync.to_xpointer(4, 0.5, "Titel", html)
        self.assertEqual(xp, "/body/DocFragment[6]/body/div/p[3]")
        self.assertEqual(kosync.chapter_of(xp, 10), 4)
        pos = kosync.pos_in_chapter(xp, "Titel", html)
        self.assertTrue(0.05 < pos < 0.5)
        self.assertEqual(kosync.to_xpointer(0, 0, "T", html), "/body/DocFragment[2]/body/h2")
        self.assertIsNone(kosync.pos_in_chapter("/body/DocFragment[6]/body/table/tr", "Titel", html))
        self.assertEqual(kosync.chapter_of("/body/DocFragment[1]/body/h1", 5), 0, "Titelseite = Anfang")
        self.assertEqual(kosync.chapter_of("/body/DocFragment[99]/body", 5), 4)
        self.assertEqual(kosync.chapter_of("epubcfi(/6/10!/4/2)", 10), 3)
        self.assertIsNone(kosync.chapter_of("irgendwas", 3))

    def test_percentage(self):
        from core import kosync
        self.assertEqual(kosync.from_percentage(0.5, [100, 100, 200]), (2, 0.0))
        self.assertEqual(kosync.from_percentage(0.25, [100, 100, 200]), (1, 0.0))
        self.assertEqual(kosync.from_percentage(1.0, [100, 100, 200]), (2, 1.0))
        self.assertAlmostEqual(kosync.to_percentage(2, 0.5, [100, 100, 200]), 0.75)


class WishlistCleanupTest(unittest.TestCase):
    def test_entries_already_saved_are_dropped(self):
        """Older entries whose story got into the library another way (crosspost) leave the list when it is read."""
        with temp_dir() as d:
            lib = Library(f"{d}/lib.db")
            sid = lib.upsert_story(dict(SAMPLE, site="ao3", sid="5151", url="https://archiveofourown.org/works/5151"))["id"]
            lib.wishlist_add("https://www.fanfiction.net/s/6161/1/")
            lib.wishlist_add("https://www.fanfiction.net/s/7171/1/")
            with lib.conn:      # linked without the alias call (as before 4.9.5)
                lib.conn.execute("INSERT INTO aliases (site, sid, story_id, url) VALUES ('ffnet', '6161', ?, '')", (sid,))
            self.assertEqual([w["sid"] for w in lib.wishlist()], ["7171"])
            self.assertEqual(lib.conn.execute("SELECT COUNT(*) FROM wishlist").fetchone()[0], 1)


class LibraryUnitTest(unittest.TestCase):
    """Library behaviour without the HTTP server: settings cache, backups without the lock."""

    def test_update_check(self):
        """core/updates.py against a fake GitHub: latest release, extension version from its manifest, 404, errors."""
        import base64
        import http.server
        from core import updates
        answers = {}

        class Fake(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                code, body = answers.get(self.path, (404, {"message": "Not Found"}))
                data = json.dumps(body).encode()
                self.send_response(code); self.send_header("Content-Type", "application/json"); self.end_headers()
                self.wfile.write(data)

            def log_message(self, *a):
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        old = os.environ.get("FANSHELF_UPDATE_URL")
        os.environ["FANSHELF_UPDATE_URL"] = f"http://127.0.0.1:{srv.server_address[1]}/repos/x/y"
        try:
            with temp_dir() as d:
                lib = Library(f"{d}/lib.db")
                st = updates.check(lib, "4.7.0")
                self.assertEqual((st["latest"], st["error"]), (None, None), "no release yet")
                manifest = base64.b64encode(json.dumps({"version": "4.9.0"}).encode()).decode()
                answers["/repos/x/y/releases/latest"] = (200, {"tag_name": "v4.10.0", "html_url": "https://example/r", "body": "Neu"})
                answers["/repos/x/y/contents/extension/manifest.json?ref=v4.10.0"] = (200, {"content": manifest})
                updates.check(lib, "4.7.0")
                st = updates.status(lib, "4.7.0", ROOT)
                self.assertEqual((st["latest"], st["newer"], st["ext_latest"], st["url"]), ("4.10.0", True, "4.9.0", "https://example/r"))
                self.assertFalse(updates.status(lib, "4.10.0", ROOT)["newer"])
                self.assertFalse(updates.due(lib), "checked just now")
                answers["/repos/x/y/releases/latest"] = (500, {})
                st = updates.check(lib, "4.7.0")
                self.assertTrue(st["error"])
                self.assertEqual(st["latest"], "4.10.0", "an error keeps the last known version")
                lib.update_settings({"update_check": False})
                self.assertFalse(updates.due(lib))
                lib.close()
            self.assertTrue(updates.newer("4.10.0", "4.9.3"))
            self.assertFalse(updates.newer("x", "4.0.0"))
        finally:
            srv.shutdown()
            if old is None:
                os.environ.pop("FANSHELF_UPDATE_URL", None)
            else:
                os.environ["FANSHELF_UPDATE_URL"] = old

    def test_preview_cleanup(self):
        """Previews nobody opened for 14 days disappear; a story that is only linked (crosspost) removes it too."""
        from core import db_preview
        with temp_dir() as d:
            lib = Library(f"{d}/lib.db")
            lib.put_preview("ao3", "1", {"title": "Old", "chapters": [{"index": 0, "html": "<p>a</p>"}]})
            lib.put_preview("ao3", "2", {"title": "New", "chapters": [{"index": 0, "html": "<p>b</p>"}]})
            with lib.lock, lib.conn:
                lib.conn.execute("UPDATE preview_stories SET accessed_at = accessed_at - ? WHERE sid='1'",
                                 (db_preview.PREVIEW_DAYS * 86400 + 60,))
                self.assertEqual(lib._preview_cleanup(), 1)
            self.assertEqual([p["sid"] for p in lib.list_previews()], ["2"])
            lib.close()

    def test_settings_cache_and_backup(self):
        import threading
        from core import backup
        with temp_dir() as d:
            lib = Library(f"{d}/lib.db")
            first = lib.get_settings()
            first["language"] = "xx"                      # a copy – the cache must not change
            self.assertEqual(lib.get_settings()["language"], "de")
            self.assertEqual(lib.update_settings({"language": "en"})["language"], "en")
            self.assertEqual(lib.get_settings()["language"], "en", "cache reset on update")
            with self.assertRaises(ValueError):
                lib.update_settings({"nope": 1})
            sid = lib.upsert_story(dict(site="ao3", sid="1", title="T", chapters=[{"html": "<p>x</p>"}]))["id"]
            self.assertEqual(lib.get_story(sid)["chapters"][0]["title"], "Chapter 1", "default title in the UI language")
            # a backup reads through its own connection – it must not need the library lock
            done = threading.Event()
            with lib.lock:
                t = threading.Thread(target=lambda: (backup.make_backup(lib, 3), done.set()))
                t.start()
                self.assertTrue(done.wait(10), "backup finished while the lock was held")
            t.join()
            self.assertEqual(len(backup.list_backups(lib)), 1)


if __name__ == "__main__":
    unittest.main()


class NetworkModeTest(unittest.TestCase):
    """Network mode (``--host 0.0.0.0``, home server): login, extensions with the token, fetch later, crawler lease."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.port = free_port()
        cls.proc = subprocess.Popen([sys.executable, str(ROOT / "fanshelf.py"), "--port", str(cls.port), "--host", "0.0.0.0",
                                     "--data-dir", cls.tmp.name, "--quiet"], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                    env={**os.environ, "FANSHELF_UPDATE_URL": "", "FANSHELF_PASSWORD": "geheim1234"})
        cls.base = f"http://127.0.0.1:{cls.port}"
        for _ in range(80):
            try:
                urllib.request.urlopen(cls.base + "/api/health"); break
            except OSError:
                time.sleep(0.1)
        cls.token = json.loads((Path(cls.tmp.name) / "config.json").read_text())["token"]

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate(); cls.proc.wait(); cls.tmp.cleanup()

    def req(self, method, path, body=None, token=False, cookie=None, host="192.168.2.42:7341"):
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k):
                return None
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(self.base + path, data=data, method=method)
        r.add_header("Content-Type", "application/json")
        r.add_header("Host", host)
        if token: r.add_header("X-Fanshelf-Token", self.token)
        if cookie: r.add_header("Cookie", cookie)
        try:
            with urllib.request.build_opener(NoRedirect).open(r) as resp:
                return resp.status, resp.read(), resp.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers

    def login(self):
        st, _, hd = self.req("POST", "/api/login", {"password": "geheim1234"})
        self.assertEqual(st, 200)
        return hd["Set-Cookie"].split(";")[0]

    def test_login_required(self):
        st, _, hd = self.req("GET", "/read?id=1")
        self.assertEqual((st, hd["Location"]), (303, "/login?next=%2Fread%3Fid%3D1"), "pages lead to the login")
        st, raw, _ = self.req("GET", "/api/stories")
        self.assertEqual((st, json.loads(raw)["code"]), (401, "login"))
        self.assertEqual(self.req("GET", "/login")[0], 200)
        self.assertEqual(self.req("GET", "/static/app.css")[0], 200, "static files need no login")
        self.assertEqual(self.req("GET", "/manifest.webmanifest")[0], 200)
        st, raw, _ = self.req("POST", "/api/login", {"password": "falsch"})
        self.assertEqual((st, json.loads(raw)["code"]), (403, "wrong_password"))
        cookie = self.login()
        self.assertIn("HttpOnly", self.req("POST", "/api/login", {"password": "geheim1234"})[2]["Set-Cookie"])
        st, raw, _ = self.req("GET", "/", cookie=cookie)
        self.assertEqual(st, 200)
        self.assertIn(b'<meta name="fs-network" content="1">', raw)
        self.assertIn(self.token.encode(), raw, "a logged-in page carries the token for writing")
        self.assertEqual(self.req("GET", "/api/stories", cookie=cookie)[0], 200)
        self.assertEqual(self.req("GET", "/api/stories", token=True)[0], 200, "extensions use the token, no login")
        self.assertEqual(self.req("POST", "/api/logout", {}, token=True, cookie=cookie)[0], 200)
        self.assertEqual(self.req("GET", "/api/stories", cookie=cookie)[0], 401, "logged out")
        self.assertIn('"pbkdf2_sha256$', (Path(self.tmp.name) / "config.json").read_text(), "only the hash is stored")
        self.assertNotIn("geheim1234", (Path(self.tmp.name) / "config.json").read_text())

    def test_password_set_while_running(self):
        """``--set-password`` runs in a second process (docker compose exec): the running server must use it at once."""
        sys.path.insert(0, str(ROOT))
        from core import auth
        cfg_path = Path(self.tmp.name) / "config.json"
        cfg = json.loads(cfg_path.read_text())
        old = cfg["password_hash"]
        try:
            cfg["password_hash"] = auth.hash_password("neues-passwort")
            cfg_path.write_text(json.dumps(cfg))
            self.assertEqual(self.req("POST", "/api/login", {"password": "neues-passwort"})[0], 200)
            self.assertEqual(self.req("POST", "/api/login", {"password": "geheim1234"})[0], 403, "the old one no longer works")
        finally:
            cfg["password_hash"] = old
            cfg_path.write_text(json.dumps(cfg))

    def test_wishlist_devices_lease(self):
        j = lambda *a, **k: json.loads(self.req(*a, token=True, **k)[1])  # noqa: E731
        st, raw, _ = self.req("POST", "/api/wishlist", {"url": "https://www.fanfiction.net/s/4242/1/X"}, token=True)
        self.assertEqual((st, json.loads(raw)), (200, {"site": "ffnet", "sid": "4242", "added": True}))
        self.assertFalse(j("POST", "/api/wishlist", {"url": "https://m.fanfiction.net/s/4242/3/"})["added"], "no duplicates")
        self.assertEqual(self.req("POST", "/api/wishlist", {"url": "https://example.org/x"}, token=True)[0], 400)
        j("POST", "/api/wishlist/ffnet/4242/failed", {"error": "cloudflare"})
        self.assertEqual([(w["sid"], w["tries"], w["last_error"]) for w in j("GET", "/api/wishlist")], [("4242", 1, "cloudflare")])
        story = dict(SAMPLE, site="ffnet", sid="4242", url="https://www.fanfiction.net/s/4242/1/", title="Vorgemerkt")
        sid = j("POST", "/api/stories", story)["id"]
        self.assertEqual(j("GET", "/api/wishlist"), [], "saving removes it from the list")
        self.assertEqual(j("POST", "/api/wishlist", {"url": "https://www.fanfiction.net/s/4242/1/"})["saved_id"], sid)
        # saved from the OTHER site (crosspost): linking removes it – and so does finding it linked later
        j("POST", "/api/wishlist", {"url": "https://www.fanfiction.net/s/4343/1/"})
        j("POST", "/api/wishlist", {"url": "https://archiveofourown.org/works/4444"})
        j("POST", f"/api/stories/{sid}/alias", {"site": "ffnet", "sid": "4343", "url": "https://www.fanfiction.net/s/4343/1/"})
        self.assertEqual([w["sid"] for w in j("GET", "/api/wishlist")], ["4444"], "linked crosspost left the list")
        j("POST", "/api/extension/ping", {"device": {"id": "pc-1", "name": "Firefox · Linux", "version": "4.7.0"}})
        self.assertEqual([(d["id"], d["name"]) for d in j("GET", "/api/devices")["devices"]], [("pc-1", "Firefox · Linux")])
        self.assertTrue(j("GET", "/api/devices")["network"])
        self.assertEqual(j("POST", "/api/crawl/lease", {"device": "pc-1"}), {"ok": True, "holder": "pc-1"})
        self.assertEqual(j("POST", "/api/crawl/lease", {"device": "mac-2"}), {"ok": False, "holder": "pc-1"})
        self.assertTrue(j("POST", "/api/crawl/lease", {"device": "pc-1"})["ok"], "the holder renews")
