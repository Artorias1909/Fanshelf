"""User settings: defaults and validation rules.

They are stored in the ``settings`` table (JSON values). ``validate`` rejects unknown keys and
invalid values so the API cannot store arbitrary data.
"""

DEFAULTS = {
    "language": "de",              # interface language: de | en
    "crawl_enabled": True,         # the crawler looks for new chapters automatically
    "crawl_interval_min": 60,      # stories in progress: check interval in minutes
    "crawl_complete_days": 7,      # complete stories: check interval in days (0 = never)
    "crawl_stale_days": 365,       # no update for this many days → check at most daily
    "crawl_auto_download": True,   # download new chapters right away (otherwise only report them)
    "crawl_notify": True,          # desktop notification for new chapters
    "backup_enabled": True,        # daily database backup (folder backups/ in the data folder)
    "backup_keep": 7,              # number of daily backups to keep, older ones are deleted
    "lan_enabled": False,          # read access on the home network (OPDS + reader, read-only, with password)
    "lan_port": 7342,              # port for it (the normal port stays reachable from this computer only)
    "lan_https": False,            # encrypt the home network access (self-signed certificate, see core/security.py)
    "lan_sync": True,              # accept reading progress on the home network: browser reader + KOReader sync
    "reader_remote_images": "click",  # images from other servers in the reader: "click" (on click only) | "allow"
    "update_check": True,          # once a day ask GitHub whether there is a newer release (see core/updates.py)
    # reception: how a story is received by readers (see core/db_reception.py, core/reception_llm.py)
    "reception_stats_days": 30,    # re-read kudos/hits/… of stories the crawler doesn't check otherwise (0 = never)
    "reception_max_pages": 40,     # comment pages loaded per story (AO3: 20 threads each, FF.net: 15 reviews)
    "reception_refresh": True,     # evaluate again by itself once many new comments have come in
    "llm_url": "",                 # Ollama address, e.g. http://192.168.2.42:11434 ("" = no evaluation)
    "llm_model": "",               # Ollama model, e.g. qwen2.5:7b
    "llm_max_comments": 400,       # at most this many comments go into one evaluation (CPU time!)
}


def _bool(v):
    return isinstance(v, bool)


def _int(lo, hi):
    """Integer (not bool) within [lo, hi]."""
    return lambda v: isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi


def _url(v):
    """Empty or an http(s) address without spaces (the Ollama server)."""
    return isinstance(v, str) and len(v) <= 200 and (v == "" or (v.startswith(("http://", "https://")) and " " not in v))


def _text(maxlen):
    """Short text without line breaks."""
    return lambda v: isinstance(v, str) and len(v) <= maxlen and "\n" not in v


def _choice(*options):
    return lambda v: v in options


RULES = {
    "language": _choice("de", "en"),
    "crawl_enabled": _bool,
    "crawl_interval_min": _int(15, 1440),
    "crawl_complete_days": _int(0, 365),
    "crawl_stale_days": _int(30, 3650),
    "crawl_auto_download": _bool,
    "crawl_notify": _bool,
    "backup_enabled": _bool,
    "backup_keep": _int(1, 60),
    "lan_enabled": _bool,
    "lan_port": _int(1024, 65535),
    "lan_https": _bool,
    "lan_sync": _bool,
    "reader_remote_images": _choice("click", "allow"),
    "update_check": _bool,
    "reception_stats_days": _int(0, 365),
    "reception_max_pages": _int(1, 200),
    "reception_refresh": _bool,
    "llm_url": _url,
    "llm_model": _text(120),
    "llm_max_comments": _int(50, 3000),
}
assert RULES.keys() == DEFAULTS.keys(), "every setting needs a default and a rule"


def validate(changes):
    """Raise ``ValueError`` listing all invalid keys if anything doesn't fit."""
    bad = [k for k, v in changes.items() if k not in RULES or not RULES[k](v)]
    if bad:
        raise ValueError("invalid setting: " + ", ".join(sorted(bad)))
