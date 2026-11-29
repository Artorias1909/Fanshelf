"""Update notice: is there a newer Fanshelf on GitHub?

Once a day (setting ``update_check``, on by default – the library explains it once and offers to switch it off)
the server asks GitHub for the latest **release** of the public repository and reads the extension's version from
that release's ``extension/manifest.json``. Nothing about the library is sent: two plain GET requests to
api.github.com (GitHub sees the IP address, like for any page visit). Releases are made by CI
(.github/workflows/release.yml) when the server version changes, so in-between states on ``main`` are not
announced.

State (``settings`` table, internal): ``_update`` = last result, ``_update_dismissed`` / ``_update_ext_dismissed``
= versions the user clicked away, ``_update_notice`` = the one-time explanation was acknowledged.

``FANSHELF_UPDATE_URL`` replaces the GitHub API address (tests); set to an empty string it switches the check
off completely.
"""
import base64
import json
import os
import threading
import time
import urllib.error
import urllib.request

REPO = "Artorias1909/Fanshelf"
REPO_API = f"https://api.github.com/repos/{REPO}"
CHECK_EVERY = 24 * 3600
TIMEOUT = 10


def api_base():
    """GitHub API address of the repository – or "" (checks switched off by the environment)."""
    return os.environ.get("FANSHELF_UPDATE_URL", REPO_API).rstrip("/")


def parse_version(v):
    """'v4.10.2' → (4, 10, 2); anything unreadable → ()."""
    parts = str(v or "").strip().lstrip("vV").split(".")
    try:
        return tuple(int(p) for p in parts[:3]) if parts and parts[0] else ()
    except ValueError:
        return ()


def newer(latest, current):
    a, b = parse_version(latest), parse_version(current)
    return bool(a and b and a > b)


def _get_json(url, user_agent):
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": user_agent})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.loads(r.read().decode("utf-8"))


def check(lib, current):
    """Ask GitHub now (regardless of the setting) and store the result → the stored state."""
    base = api_base()
    prev = lib.get_state("update", {}) or {}
    state = {"checked_at": time.time(), "error": None, "latest": prev.get("latest"), "url": prev.get("url"),
             "notes": prev.get("notes"), "published": prev.get("published"), "ext_latest": prev.get("ext_latest")}
    if not base:
        state["error"] = "disabled"
        lib.set_state("update", state)
        return state
    ua = f"Fanshelf/{current} (+https://github.com/{REPO})"
    try:
        try:
            rel = _get_json(f"{base}/releases/latest", ua)
        except urllib.error.HTTPError as e:
            e.close()
            if e.code != 404:
                raise
            rel = None                                   # no release yet
        if rel:
            tag = str(rel.get("tag_name") or "")
            state.update(latest=tag.lstrip("vV") or None, url=rel.get("html_url"),
                         notes=str(rel.get("body") or "")[:6000], published=rel.get("published_at"))
            try:
                f = _get_json(f"{base}/contents/extension/manifest.json?ref={urllib.request.quote(tag)}", ua)
                state["ext_latest"] = json.loads(base64.b64decode(f.get("content") or "").decode("utf-8")).get("version")
            except (urllib.error.URLError, ValueError, KeyError, TypeError):
                pass                                     # the server part alone is enough
        else:
            state.update(latest=None, url=None, notes=None, published=None, ext_latest=None)
    except (urllib.error.URLError, OSError, ValueError) as e:
        state["error"] = str(getattr(e, "reason", None) or e)[:200]
    lib.set_state("update", state)
    return state


def status(lib, current, app_dir):
    """Everything the library shows: current/latest versions, whether to show the notices, how to update."""
    cfg = lib.get_settings()
    st = lib.get_state("update", {}) or {}
    latest = st.get("latest")
    git = any((p / ".git").exists() for p in (app_dir, app_dir.parent))
    return {
        "enabled": bool(cfg.get("update_check")) and bool(api_base()),
        "current": current, "latest": latest, "newer": newer(latest, current),
        "url": st.get("url"), "notes": st.get("notes"), "published": st.get("published"),
        "ext_latest": st.get("ext_latest"),
        "checked_at": st.get("checked_at"), "error": st.get("error"),
        "dismissed": lib.get_state("update_dismissed"), "ext_dismissed": lib.get_state("update_ext_dismissed"),
        "notice_ack": bool(lib.get_state("update_notice")),
        "install": "git" if git else "folder",
        "releases": f"https://github.com/{REPO}/releases",
    }


def due(lib):
    """Check now? Setting on, not switched off by the environment, last check a day ago (or never)."""
    if not lib.get_settings().get("update_check") or not api_base():
        return False
    st = lib.get_state("update", {}) or {}
    return time.time() - (st.get("checked_at") or 0) >= CHECK_EVERY


def start_scheduler(lib, current, interval=3600, first_delay=60):
    """Background thread: shortly after the start and then hourly look whether a daily check is due."""
    def loop():
        time.sleep(first_delay)
        while True:
            try:
                if due(lib):
                    check(lib, current)
            except Exception as e:   # an update check must never disturb the server
                print(f"[fanshelf] update check failed: {e!r}", flush=True)
            time.sleep(interval)

    t = threading.Thread(target=loop, name="update-check", daemon=True)
    t.start()
    return t
