#!/usr/bin/env python3
"""Performance measurement for the Fanshelf server.

Creates a synthetic library (default: 2000 stories, 400 authors, series, crossposts)
and measures the most important database operations.

    python3 tools/bench.py              # 2000 stories
    python3 tools/bench.py --stories 500
"""
import argparse
import random
import statistics
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from core.db import Library  # noqa: E402


def timed(fn, repeat=5):
    """Median-Laufzeit in Millisekunden."""
    runs = []
    for _ in range(repeat):
        t0 = time.perf_counter()
        fn()
        runs.append((time.perf_counter() - t0) * 1000)
    return statistics.median(runs)


def build(lib, n):
    """Create a synthetic library with ``n`` stories; returns ms per saved story."""
    rnd = random.Random(42)
    fandoms = ["Harry Potter - J. K. Rowling", "Harry Potter", "Naruto", "Worm", "Percy Jackson and the Olympians"]
    para = "<p>" + "Lorem ipsum dolor sit amet, consectetur adipiscing elit. " * 20 + "</p>"
    t0 = time.perf_counter()
    for i in range(n):
        site = "ao3" if i % 3 else "ffnet"
        series = [{"id": str(9000 + i // 4), "name": f"Serie {i // 4}", "part": i % 4 + 1}] if site == "ao3" and i % 5 == 0 else []
        lib.upsert_story(dict(
            site=site, sid=str(100000 + i), url=f"https://example/{i}", title=f"Story number {i}",
            author=f"Author{i % 400}", author_url="", fandoms=[rnd.choice(fandoms)], status=rnd.choice(["complete", "in_progress"]),
            updated="2025-06-01", summary="<p>Zusammenfassung</p>", tags={"freeform": ["Tag A", "Tag B"]},
            chapters=[{"title": f"K{c}", "html": para} for c in range(3)],
            **({"series": series, "series_info": [{"id": series[0]["id"], "name": series[0]["name"], "total": 4,
                 "works": [{"sid": str(100000 + i - i % 4 + k), "title": "x"} for k in range(4)]}]} if series else {})))
    return (time.perf_counter() - t0) * 1000 / n


def main():
    """Measure and print as a table."""
    ap = argparse.ArgumentParser()
    ap.add_argument("--stories", type=int, default=2000)
    args = ap.parse_args()
    with tempfile.TemporaryDirectory() as d:
        lib = Library(f"{d}/lib.db")
        per_save = build(lib, args.stories)
        for i in range(0, args.stories, 50):   # a few crossposts
            try:
                lib.add_alias(i + 1, "ao3" if i % 3 == 0 else "ffnet", str(500000 + i))
            except ValueError:
                pass
        ids = [s["id"] for s in lib.list_stories()]
        series_story = next(s["id"] for s in lib.list_stories() if s["series"])
        items = [{"site": "ao3", "sid": str(100000 + i)} for i in range(0, 1000, 2)]
        results = {
            "upsert_story (per story, 3 chapters)": per_save,
            "list_stories (load the library)": timed(lib.list_stories),
            "get_story (open the reader, with series)": timed(lambda: lib.get_story(series_story)),
            "get_story (without series)": timed(lambda: lib.get_story(ids[-1])),
            "list_series": timed(lib.list_series),
            "lookup (crosspost matching, no hit)": timed(lambda: lib.lookup("ao3", "1", title="Unknown title", author="X")),
            "lookup_many (500 works, author scan)": timed(lambda: lib.lookup_many(items)),
            "crawl_queue": timed(lib.crawl_queue),
            "upsert_story (update of an existing one)": timed(lambda: lib.upsert_story(dict(site="ffnet", sid="100000", title="T",
                fandoms=["Harry Potter"], chapters=[{"title": "K", "html": "<p>x</p>"}]))),
        }
    width = max(map(len, results))
    print(f"Library: {args.stories} stories")
    for k, v in results.items():
        print(f"  {k.ljust(width)}  {v:8.2f} ms")


if __name__ == "__main__":
    main()
