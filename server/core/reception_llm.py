"""Evaluating readers' comments with a local LLM (Ollama).

Nothing leaves your network: the comments are sent only to the Ollama server set in the settings (``llm_url``,
e.g. the one AnythingLLM uses on the home server). AnythingLLM itself is not used – its retrieval (RAG) only hands
a few matching text pieces to the model, but an overall picture needs *all* comments.

How it works (map-reduce, one evaluation at a time in a background thread):

1. **Select** – the author's own replies, empty "Update soon!!!" comments and very short ones don't go to the
   model (they are only counted). If more than ``llm_max_comments`` remain, an even sample across all chapters.
2. **Map** – the comments in batches of ~5000 characters → per batch ``{pros, cons, themes, mood}``.
3. **Reduce** – the batch results → one verdict (spoiler-free, in the interface language): summary, what readers
   praise and criticise (with "many/some/few"), themes, for whom, mood. With many batches in several rounds.

On a CPU-only home server this takes minutes (a 7B model: roughly a minute per batch); the reader shows the
progress. ``analyze`` takes the model call as a parameter, so tests run without Ollama.
"""
import json
import re
import sqlite3
import threading
import time
import urllib.error
import urllib.request

BATCH_CHARS = 5000           # comment text per model call (with the prompt ~2000 tokens)
MAX_COMMENT_CHARS = 900      # longer comments are cut (the beginning says most)
REDUCE_GROUP = 8             # batch results merged per reduce call
TIMEOUT = 900                # seconds per model call (CPU!)
NUM_CTX = 8192

#: comments that say nothing about the story
NOISE = re.compile(r"^\W*(?:(?:please\s+)?(?:update|more|next chapter|continue|write more)\b.{0,40}|"
                   r"(?:can'?t wait|cannot wait)\b.{0,40}|(?:bitte\s+)?(?:weiter|mehr)\b.{0,20}|"
                   r"(?:first|erste[r]?)\W*)$", re.I)

LANG_NAME = {"de": "Deutsch", "en": "English"}

MAP_PROMPT = """You evaluate reader comments on a fanfiction story.
Story: "{title}" ({fandoms}). Tags: {tags}.

Comments (chapter in brackets):
{comments}

Answer ONLY with JSON in exactly this form, written in {lang}:
{{"pros": ["..."], "cons": ["..."], "themes": ["..."], "mood": 0}}

Rules:
- "pros": what readers praise about the story (writing, characters, pacing, humour, emotions, plot …). At most 6.
- "cons": what readers criticise or find weak – also careful criticism ("I'm not a fan of …", "a bit rushed",
  confusion, grammar, out of character). Begging for updates is NOT criticism. At most 6, may be empty.
- "themes": what readers talk about most (at most 5).
- "mood": overall reaction from -2 (very negative) to 2 (enthusiastic).
- Short points, at most 12 words each, no quotes.
- NO spoilers: don't name plot events, twists, deaths or endings – describe them generally ("the twist in the
  middle part").
"""

REDUCE_PROMPT = """You combine evaluations of reader comments on the fanfiction "{title}" ({fandoms}).
{n} comments were evaluated in {parts} parts. The parts:
{parts_json}

Answer ONLY with JSON in exactly this form, written in {lang}:
{{"summary": "...", "pros": [{{"point": "...", "share": "many"}}], "cons": [{{"point": "...", "share": "few"}}],
  "themes": ["..."], "audience": "...", "mood": 0}}

Rules:
- "summary": 2–3 sentences on how the story is received overall.
- "pros"/"cons": merge points that mean the same; "share" = "many", "some" or "few" depending on how many parts
  mention it; most frequent first; at most 6 each. "cons" may be empty if readers criticise nothing.
- "themes": at most 5. "audience": one sentence – who will probably enjoy it.
- "mood": -2 (very negative) to 2 (enthusiastic).
- NO spoilers (no plot events, twists, deaths, endings).
"""


class LLMError(Exception):
    pass


# ---------------------------------------------------------------------- Ollama
def ollama_chat(url, model, prompt, timeout=TIMEOUT):
    """One request to Ollama's /api/chat with JSON output → the answer text."""
    body = json.dumps({"model": model, "messages": [{"role": "user", "content": prompt}], "stream": False,
                       "format": "json", "options": {"temperature": 0.2, "num_ctx": NUM_CTX}}).encode()
    req = urllib.request.Request(url.rstrip("/") + "/api/chat", data=body, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:200]
        raise LLMError(f"Ollama HTTP {e.code}: {detail}") from e
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise LLMError(f"Ollama not reachable: {e}") from e
    return ((data.get("message") or {}).get("content") or "").strip()


def ollama_models(url, timeout=10):
    """Models installed on the Ollama server → ``[{name, size}]`` (raises ``LLMError``)."""
    try:
        with urllib.request.urlopen(url.rstrip("/") + "/api/tags", timeout=timeout) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise LLMError(f"Ollama not reachable: {e}") from e
    return [{"name": m.get("name"), "size": m.get("size")} for m in data.get("models") or [] if m.get("name")]


# ---------------------------------------------------------------------- helpers
def parse_json(text):
    """The model's answer → dict (also when it wrapped the JSON in text or a code block)."""
    try:
        d = json.loads(text)
        if isinstance(d, dict):
            return d
    except ValueError:
        pass
    m = re.search(r"\{.*\}", text or "", re.S)
    if m:
        try:
            d = json.loads(m.group(0))
            if isinstance(d, dict):
                return d
        except ValueError:
            pass
    raise LLMError("the model did not answer with JSON")


def _strings(v, limit, maxlen=160):
    out = []
    for x in v if isinstance(v, list) else []:
        if isinstance(x, dict):
            x = x.get("point") or x.get("text") or ""
        x = " ".join(str(x).split()).strip(" -•")
        if x and x.lower() not in (o.lower() for o in out):
            out.append(x[:maxlen])
    return out[:limit]


def _points(v, limit):
    """Reduce result points → ``[{point, share}]``."""
    out = []
    for x in v if isinstance(v, list) else []:
        if isinstance(x, dict):
            point, share = x.get("point") or x.get("text") or "", str(x.get("share") or "some").lower()
        else:
            point, share = x, "some"
        point = " ".join(str(point).split()).strip(" -•")
        if point:
            out.append({"point": point[:160], "share": share if share in ("many", "some", "few") else "some"})
    return out[:limit]


def _mood(v):
    try:
        return max(-2.0, min(2.0, float(v)))
    except (TypeError, ValueError):
        return None


def select(comments, max_comments):
    """→ (selected comments, counts). See module docstring, step 1."""
    counts = {"total": len(comments), "by_author": 0, "short": 0}
    useful = []
    for c in comments:
        if c.get("by_author"):
            counts["by_author"] += 1
            continue
        text = " ".join((c.get("text") or "").split())
        if len(text.split()) < 4 or NOISE.match(text):
            counts["short"] += 1
            continue
        useful.append(c)
    if len(useful) > max_comments:                  # even sample across the story (comments are in reading order)
        step = len(useful) / max_comments
        useful = [useful[int(i * step)] for i in range(max_comments)]
    counts["used"] = len(useful)
    return useful, counts


def batches(comments):
    """Comments → lists of lines of at most BATCH_CHARS characters."""
    out, cur, size = [], [], 0
    for c in comments:
        text = " ".join((c.get("text") or "").split())
        if len(text) > MAX_COMMENT_CHARS:
            text = text[:MAX_COMMENT_CHARS].rsplit(" ", 1)[0] + " …"
        line = (f"- [{c['chapter']}] " if c.get("chapter") else "- ") + text
        if cur and size + len(line) > BATCH_CHARS:
            out.append(cur)
            cur, size = [], 0
        cur.append(line)
        size += len(line) + 1
    if cur:
        out.append(cur)
    return out


def _context(story):
    tags = story.get("tags") or {}
    words = [*(tags.get("relationships") or [])[:3], *(tags.get("freeform") or tags.get("genres") or [])[:6]]
    return {"title": story.get("title") or "?", "fandoms": ", ".join(story.get("fandoms") or []) or "?",
            "tags": ", ".join(words) or "-"}


# ---------------------------------------------------------------------- evaluation
def analyze(data, chat, lang="de", max_comments=400, progress=lambda done, total: None):
    """Evaluate comments. ``data`` = ``Library.comments_for_analysis``; ``chat(prompt) → text``.

    Returns ``{summary, pros, cons, themes, audience, mood, used, total, short, by_author, parts, seconds}``."""
    started = time.time()
    language = LANG_NAME.get(lang, "Deutsch")
    ctx = _context(data["story"])
    chosen, counts = select(data["comments"], max_comments)
    if not chosen:
        raise LLMError("no_useful_comments")
    groups = batches(chosen)
    steps = len(groups) + max(1, -(-len(groups) // REDUCE_GROUP)) + (1 if len(groups) > REDUCE_GROUP else 0)
    done = 0
    parts = []
    for g in groups:
        progress(done, steps)
        d = parse_json(chat(MAP_PROMPT.format(comments="\n".join(g), lang=language, **ctx)))
        parts.append({"comments": len(g), "pros": _strings(d.get("pros"), 6), "cons": _strings(d.get("cons"), 6),
                      "themes": _strings(d.get("themes"), 5), "mood": _mood(d.get("mood"))})
        done += 1

    moods = [(p["mood"], p["comments"]) for p in parts if p["mood"] is not None]
    mood = round(sum(m * n for m, n in moods) / sum(n for _, n in moods), 2) if moods else None

    def reduce(items):
        nonlocal done
        progress(done, steps)
        compact = [{k: p[k] for k in ("comments", "pros", "cons", "themes", "mood")} for p in items]
        d = parse_json(chat(REDUCE_PROMPT.format(title=ctx["title"], fandoms=ctx["fandoms"], lang=language,
                                                 n=sum(p["comments"] for p in items), parts=len(items),
                                                 parts_json=json.dumps(compact, ensure_ascii=False))))
        done += 1
        return d

    # several rounds if there are many parts: merge groups first, then merge the merged ones
    level = parts
    while True:
        if len(level) <= REDUCE_GROUP:
            final = reduce(level)
            break
        merged = []
        for i in range(0, len(level), REDUCE_GROUP):
            chunk = level[i:i + REDUCE_GROUP]
            d = reduce(chunk)
            merged.append({"comments": sum(p["comments"] for p in chunk),
                           "pros": [x["point"] for x in _points(d.get("pros"), 6)],
                           "cons": [x["point"] for x in _points(d.get("cons"), 6)],
                           "themes": _strings(d.get("themes"), 5), "mood": _mood(d.get("mood"))})
        level = merged
    progress(steps, steps)
    return {
        "summary": " ".join(str(final.get("summary") or "").split())[:1200],
        "pros": _points(final.get("pros"), 6), "cons": _points(final.get("cons"), 6),
        "themes": _strings(final.get("themes"), 5),
        "audience": " ".join(str(final.get("audience") or "").split())[:400],
        "mood": mood if mood is not None else _mood(final.get("mood")),
        "used": counts["used"], "total": counts["total"], "short": counts["short"], "by_author": counts["by_author"],
        "parts": len(parts), "lang": lang, "seconds": round(time.time() - started),
    }


# ---------------------------------------------------------------------- worker
def run_job(lib, story_id, chat_factory=None):
    """Evaluate one story and store the result (errors too)."""
    cfg = lib.get_settings()
    model = cfg.get("llm_model")
    data = lib.comments_for_analysis(story_id)
    if data is None:
        return
    chat = (chat_factory or (lambda c: (lambda prompt: ollama_chat(c["llm_url"], c["llm_model"], prompt))))(cfg)
    try:
        result = analyze(data, chat, lang=cfg.get("language", "de"), max_comments=cfg.get("llm_max_comments", 400),
                         progress=lambda d, t: lib.analysis_progress(story_id, d, t))
    except LLMError as e:
        lib.finish_analysis(story_id, error=str(e))
        return
    except Exception as e:  # noqa: BLE001 – a broken evaluation must not stop the worker
        lib.finish_analysis(story_id, error=f"{type(e).__name__}: {e}")
        return
    lib.finish_analysis(story_id, result=result, model=model)


def start_worker(lib, idle=60):
    """Background thread: evaluates queued stories one after another while an LLM is set up."""
    lib.reception_event = threading.Event()
    lib.reset_running_analyses()

    def once():
        cfg = lib.get_settings()
        if not (cfg.get("llm_url") and cfg.get("llm_model")):
            return                              # stays queued until an LLM is set up
        while True:
            story_id = lib.next_analysis_job()
            if story_id is None:
                return
            run_job(lib, story_id)

    def loop():
        while True:
            lib.reception_event.wait(idle)
            lib.reception_event.clear()
            try:
                once()
            except sqlite3.ProgrammingError:     # database closed (tests, shutdown)
                return
            except Exception as e:  # noqa: BLE001 – keep the worker alive
                print(f"reception: evaluation failed: {e}", flush=True)

    threading.Thread(target=loop, daemon=True, name="reception-llm").start()
    lib.reception_event.set()
