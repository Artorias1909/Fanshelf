"""Reception: public numbers, readers' comments and their evaluation (with a fake LLM instead of Ollama).
Run:  python3 -m unittest discover -s tests
"""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))
from core import reception_llm  # noqa: E402
from core.db_reception import bucket, percentile, raw_metrics  # noqa: E402
from test_server import Library, temp_dir  # noqa: E402


def story(sid, chapters=3, site="ao3", stats=None, author_url="https://archiveofourown.org/users/Autorin/pseuds/Autorin"):
    p = {"site": site, "sid": str(sid), "url": f"https://x/{sid}", "title": f"Story {sid}", "author": "Autorin",
         "author_url": author_url, "fandoms": ["Harry Potter - J. K. Rowling"], "status": "complete",
         "chapters_total": chapters, "chapters": [{"title": f"K{i}", "html": f"<p>Text {i}</p>"} for i in range(chapters)], "series": []}
    if stats is not None:
        p["stats"] = stats
    return p


class Helpers(unittest.TestCase):
    def test_bucket_percentile_metrics(self):
        self.assertEqual([bucket(1), bucket(3), bucket(15), bucket(16), bucket(200)], ["1", "2–5", "6–15", "16–40", "41+"])
        self.assertIsNone(percentile(5, [1, 2, 3]))              # too few to compare
        self.assertEqual(percentile(5, [1, 2, 3, 4, 5]), 100)
        self.assertEqual(percentile(1, [1, 2, 3, 4, 5]), 0)
        m = raw_metrics("ao3", {"chapters": 10, "kudos": 500, "hits": 10000, "comments": 120, "bookmarks": 100})
        self.assertEqual(m, {"popularity": 500, "approval": 5.0, "engagement": 12.0, "keep": 0.2})
        f = raw_metrics("ffnet", {"chapters": 4, "reviews": 40, "favs": 300, "follows": 100})
        self.assertEqual((f["popularity"], f["approval"], f["engagement"]), (400, 75.0, 10.0))


class Stats(unittest.TestCase):
    def test_history_metrics_and_crawler(self):
        with temp_dir() as d:
            lib = Library(Path(d) / "library.db")
            ids = []
            for i in range(6):
                ids.append(lib.upsert_story(story(100 + i, 3, stats={"kudos": 10 * (i + 1), "hits": 1000,
                                                                       "comments": i, "bookmarks": i}))["id"])
            # unchanged numbers → no new row; changed ones → a second row
            lib.mark_checked(ids[0], 3, stats={"kudos": 10, "hits": 1000, "comments": 0, "bookmarks": 0})
            self.assertEqual(len(lib.stats_history(ids[0])), 1)
            lib.mark_checked(ids[0], 3, stats={"kudos": 80, "hits": 1200, "comments": 2, "bookmarks": 1})
            hist = lib.stats_history(ids[0])
            self.assertEqual([h["kudos"] for h in hist], [10, 80])
            # an error says nothing about the numbers
            lib.mark_checked(ids[0], None, error="cloudflare", stats={"kudos": 1})
            self.assertEqual(len(lib.stats_history(ids[0])), 2)

            m = lib.reception_metrics()
            self.assertEqual(m[ids[0]]["figures"]["approval"], round(100 * 80 / 1200, 3))
            self.assertEqual(m[ids[0]]["pct"]["approval"], 100)            # 6.67 % beats the others (1–6 %)
            self.assertEqual(m[ids[0]]["compared"], "group")
            self.assertEqual(m[ids[1]]["pct"]["approval"], 0)
            listed = {s["id"]: s for s in lib.list_stories()}
            self.assertEqual(listed[ids[5]]["reception"]["stats"]["kudos"], 60)
            # story without numbers: none in the list, and the crawler leaves it alone (just saved)
            other = lib.upsert_story(story(999, 2))["id"]
            self.assertIsNone(listed.get(other))
            due = {x["id"] for x in lib.crawl_queue(limit=100)["items"]}
            self.assertNotIn(other, due)
            # numbers never read (saved before 4.10) → due once; older than reception_stats_days → due again
            lib.conn.execute("UPDATE stories SET stats_checked=NULL WHERE id=?", (other,))
            lib.conn.execute("UPDATE stories SET stats_checked=stats_checked - 40*86400 WHERE id=?", (ids[2],))
            due = {x["id"] for x in lib.crawl_queue(limit=100)["items"]}
            self.assertIn(other, due)
            self.assertIn(ids[2], due)
            lib.update_settings({"reception_stats_days": 0, "crawl_complete_days": 0})
            due = {x["id"] for x in lib.crawl_queue(limit=100)["items"]}
            self.assertIn(other, due)              # never read: always once
            self.assertNotIn(ids[2], due)

    def test_ffnet_numbers(self):
        with temp_dir() as d:
            lib = Library(Path(d) / "library.db")
            sid = lib.upsert_story(story(5, 4, site="ffnet", stats={"reviews": 40, "favs": 300, "follows": 100, "kudos": 9},
                                         author_url="https://www.fanfiction.net/u/77/Name"))["id"]
            h = lib.stats_history(sid)[0]
            self.assertEqual((h["reviews"], h["favs"], h["follows"]), (40, 300, 100))
            self.assertNotIn("kudos", h)         # AO3 numbers are not taken from an FF.net payload


def fake_chat(calls):
    def chat(prompt):
        calls.append(prompt)
        if "You combine" in prompt:
            return json.dumps({"summary": "Kommt sehr gut an.", "pros": [{"point": "Charaktere", "share": "many"}, "Humor"],
                               "cons": [{"point": "Tempo am Ende", "share": "few"}], "themes": ["Slow Burn"],
                               "audience": "Für Fans von langsamen Romanzen.", "mood": 1.5})
        return "Hier: ```json\n" + json.dumps({"pros": ["Charaktere", "Charaktere", "Humor"], "cons": ["Tempo am Ende"],
                                                "themes": ["Slow Burn"], "mood": 2}) + "\n```"
    return chat


class FakeOllama(unittest.TestCase):
    """ollama_chat / ollama_models / the worker against a small HTTP server that answers like Ollama."""

    def test_http_and_worker(self):
        import http.server
        import threading
        import time
        seen = []

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _json(self, obj):
                body = json.dumps(obj).encode()
                self.send_response(200); self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

            def do_GET(self):
                self._json({"models": [{"name": "qwen2.5:7b", "size": 4_700_000_000}]})

            def do_POST(self):
                req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                seen.append(req)
                prompt = req["messages"][0]["content"]
                content = fake_chat([])(prompt)
                self._json({"message": {"role": "assistant", "content": content}, "done": True})

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            self.assertEqual(reception_llm.ollama_models(url)[0]["name"], "qwen2.5:7b")
            with self.assertRaises(reception_llm.LLMError):
                reception_llm.ollama_models("http://127.0.0.1:1")
            with temp_dir() as d:
                lib = Library(Path(d) / "library.db")
                sid = lib.upsert_story(story(3, 2))["id"]
                lib.request_reception(sid)
                lib.store_comments(sid, "ao3", [{"cid": "1", "chapter": 1, "author": "a", "text": "Wonderful story with great characters"}])
                reception_llm.start_worker(lib, idle=0.2)
                time.sleep(0.5)
                self.assertEqual(lib.reception_state(sid)["status"], "queued", "no LLM set → stays queued")
                lib.update_settings({"llm_url": url, "llm_model": "qwen2.5:7b"})
                lib._reception_wake()
                for _ in range(50):
                    if lib.reception_state(sid)["status"] == "done":
                        break
                    time.sleep(0.1)
                state = lib.reception_state(sid)
                self.assertEqual(state["status"], "done", state.get("error"))
                self.assertEqual(state["model"], "qwen2.5:7b")
                self.assertEqual((seen[0]["model"], seen[0]["format"], seen[0]["stream"]), ("qwen2.5:7b", "json", False))
                self.assertIn("written in Deutsch", seen[0]["messages"][0]["content"])
        finally:
            srv.shutdown()


class Comments(unittest.TestCase):
    def test_flow_request_store_evaluate(self):
        with temp_dir() as d:
            lib = Library(Path(d) / "library.db")
            sid = lib.upsert_story(story(1, 3, stats={"kudos": 10, "hits": 100, "comments": 5, "bookmarks": 1}))["id"]
            self.assertEqual(lib.reception_queue(), [])
            st = lib.request_reception(sid)
            self.assertEqual(st["status"], "requested")
            self.assertEqual([x["id"] for x in lib.reception_queue()], [sid])
            comments = [{"cid": "11", "chapter": 1, "author": "Leserin", "user": "leserin", "text": "I love how the characters grow, the dialogue is great."},
                        {"cid": "12", "parent": "11", "chapter": 1, "author": "Autorin", "user": "autorin", "text": "Thank you so much for reading!"},
                        {"cid": "13", "chapter": 2, "author": "Gast", "text": "Update soon!!!"},
                        {"cid": "14", "chapter": 3, "author": "X", "text": "The ending felt a bit rushed to me, honestly."},
                        {"cid": "15", "chapter": 3, "author": "Y", "text": "   "}]
            res = lib.store_comments(sid, "ao3", comments)
            self.assertEqual((res["added"], res["total"], res["status"]), (4, 4, "queued"))
            self.assertEqual(lib.store_comments(sid, "ao3", comments)["added"], 0)      # known ones are kept
            summ = lib.comment_summary(sid)
            self.assertEqual((summ["count"], summ["by_author"]), (4, 1))
            self.assertEqual(lib.reception_queue(), [])

            self.assertEqual(lib.next_analysis_job(), sid)
            calls = []
            reception_llm.run_job(lib, sid, chat_factory=lambda cfg: fake_chat(calls))
            state = lib.reception_state(sid)
            self.assertEqual(state["status"], "done", state.get("error"))
            r = state["result"]
            self.assertEqual(r["used"], 2)                         # author reply and "Update soon" left out
            self.assertEqual((r["by_author"], r["short"]), (1, 1))
            self.assertEqual(r["pros"][0], {"point": "Charaktere", "share": "many"})
            self.assertEqual(r["pros"][1], {"point": "Humor", "share": "some"})
            self.assertEqual(r["mood"], 2.0)
            self.assertEqual(len(calls), 2)                        # one batch + the merge
            self.assertIn("[1] I love how", calls[0])
            self.assertNotIn("Thank you so much", calls[0])
            self.assertEqual(state["base_comments"], 5)

            # many new comments later → evaluated again by itself
            lib.mark_checked(sid, 3, stats={"kudos": 20, "hits": 200, "comments": 40, "bookmarks": 1})
            lib.conn.execute("UPDATE reception_analysis SET finished_at = finished_at - 8*86400")
            self.assertEqual([x["id"] for x in lib.reception_queue()], [sid])
            # failure while loading → error, can be asked again
            self.assertTrue(lib.reception_failed(sid, "cloudflare"))
            self.assertEqual(lib.reception_state(sid)["status"], "error")
            self.assertEqual(lib.reanalyze(sid)["status"], "queued")
            self.assertTrue(lib.delete_comments(sid))
            self.assertIsNone(lib.reanalyze(sid))

    def test_errors_and_many_batches(self):
        with temp_dir() as d:
            lib = Library(Path(d) / "library.db")
            sid = lib.upsert_story(story(2, 30))["id"]
            lib.request_reception(sid)
            lib.store_comments(sid, "ao3", [{"cid": str(i), "chapter": 1 + i % 30, "author": f"r{i}",
                                             "text": f"Comment number {i} " + "really good words here " * 20} for i in range(300)])
            lib.update_settings({"llm_max_comments": 200})
            calls = []
            self.assertEqual(lib.next_analysis_job(), sid)
            reception_llm.run_job(lib, sid, chat_factory=lambda cfg: fake_chat(calls))
            r = lib.reception_state(sid)["result"]
            self.assertEqual(r["used"], 200)
            self.assertGreater(r["parts"], reception_llm.REDUCE_GROUP)     # → two merge rounds
            self.assertEqual(len(calls), r["parts"] + -(-r["parts"] // reception_llm.REDUCE_GROUP) + 1)
            # the model answers nonsense → error stored, the worker goes on
            lib.reanalyze(sid)
            lib.next_analysis_job()
            reception_llm.run_job(lib, sid, chat_factory=lambda cfg: (lambda p: "no json here"))
            st = lib.reception_state(sid)
            self.assertEqual(st["status"], "error")
            self.assertIn("JSON", st["error"])
            # interrupted by a restart → queued again
            lib.reanalyze(sid); lib.next_analysis_job()
            lib.reset_running_analyses()
            self.assertEqual(lib.reception_state(sid)["status"], "queued")

    def test_settings_validation(self):
        with temp_dir() as d:
            lib = Library(Path(d) / "library.db")
            lib.update_settings({"llm_url": "http://192.168.2.42:11434", "llm_model": "qwen2.5:7b"})
            for bad in ({"llm_url": "ftp://x"}, {"llm_url": "http://a b"}, {"llm_model": "a\nb"}, {"llm_max_comments": 5}):
                with self.assertRaises(ValueError):
                    lib.update_settings(bad)


if __name__ == "__main__":
    unittest.main()
