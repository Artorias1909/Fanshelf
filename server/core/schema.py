"""Database schema and migrations.

All tables live in one SQLite file (``library.db``). The schema is created or extended at startup with
``apply(conn)`` – idempotent, i.e. it can run any number of times.

Tables
------
stories       One row per story (metadata, reading progress, crawler state).
              ``(site, sid)`` is the *primary source*; further sources are in ``aliases``.
chapters      Chapter text (sanitized XHTML), key ``(story_id, idx)``, idx is 0-based.
aliases       The same story on another site (crosspost AO3 ↔ FF.net).
series        AO3 series: name, total count, parts in series order (JSON).
story_series  Story → series with part number. ``series_id`` is the AO3 ID or, as long as the
              series hasn't been loaded yet, a placeholder ``name:<slug>``.
settings      Key/value (JSON). User settings without prefix, internal state with ``_``.
shelves       Own shelves (name, order).
shelf_stories Shelf ↔ story (a story can be on several shelves).
bookmarks     Reader bookmarks: chapter, scroll position, optional note and quoted text.
kosync_docs   Document hashes of served EPUBs → story (KOReader sync, see ``db_sync.py``).
kosync_progress  Last position per document hash, exactly as the reading device reported it.
dismissed     Suggestions marked "not interested" – never shown again in Discover.
saved_searches  Saved Discover searches (JSON spec, optional regular check by the extension).
search_hits   Works a saved search has found (``seen`` = 0 → shown as new).
sessions      Login sessions of the app in network mode (hash of the cookie value), see ``db_remote.py``.
wishlist      Story links to fetch later ("Vormerken"); an extension downloads them when it is online.
preview_stories   Stories open in the reader but not saved ("read before saving", see ``db_preview.py``):
              metadata (JSON), chapter titles, reading position; removed when saved or after 14 days unopened.
preview_chapters  Their chapters loaded so far (sanitized), key ``(site, sid, idx)``.
story_stats   Public numbers over time (AO3 kudos/hits/comments/bookmarks, FF.net reviews/favs/follows), one row per
              change – see ``db_reception.py``.
reception_comments  Readers' comments (AO3) and reviews (FF.net) of a story, loaded by the extension on request.
reception_analysis  Local LLM evaluation of those comments (state, result JSON) – see ``reception_llm.py``.
chapters_fts  Full-text index of the chapters (FTS5, only if SQLite supports it – see ``db_search.py``).

JSON columns
------------
stories.fandoms   List of normalized fandom names (see ``fandoms.py``).
stories.tags      Object ``{category: [values]}``, e.g. relationships, characters, freeform, genres,
                  series (raw text "Part 2 of …"), fandom_tags (original AO3 tags before normalizing).
series.works      ``[{sid, title, author, part}]``.
"""

SCHEMA = """
CREATE TABLE IF NOT EXISTS stories (
    id               INTEGER PRIMARY KEY,
    site             TEXT NOT NULL,           -- 'ao3' | 'ffnet'
    sid              TEXT NOT NULL,           -- ID on the site
    url              TEXT NOT NULL,
    title            TEXT NOT NULL,
    author           TEXT,
    author_url       TEXT,
    summary          TEXT,                    -- sanitized HTML
    fandoms          TEXT DEFAULT '[]',       -- JSON list
    rating           TEXT,
    language         TEXT,
    status           TEXT,                    -- 'complete' | 'in_progress'
    words            INTEGER DEFAULT 0,
    chapters_total   INTEGER,                 -- expected chapters (NULL = unknown)
    chapter_count    INTEGER DEFAULT 0,       -- actually stored
    published        TEXT,
    updated          TEXT,
    tags             TEXT DEFAULT '{}',       -- JSON {category: [..]}
    added_at         REAL NOT NULL,
    fetched_at       REAL NOT NULL,
    read_state       TEXT DEFAULT 'unread',   -- unread | reading | read | dropped
    favorite         INTEGER DEFAULT 0,
    progress_chapter INTEGER DEFAULT 0,       -- 0-based
    progress_pos     REAL DEFAULT 0,          -- 0..1 scroll position
    seen_chapters    INTEGER DEFAULT 0,       -- chapter count when last opened
    last_opened      REAL,
    UNIQUE(site, sid)
);
CREATE TABLE IF NOT EXISTS aliases (
    site     TEXT NOT NULL,
    sid      TEXT NOT NULL,
    story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    url      TEXT,
    PRIMARY KEY (site, sid)
);
CREATE TABLE IF NOT EXISTS series (
    id         TEXT PRIMARY KEY,
    name       TEXT,
    total      INTEGER,
    complete   INTEGER DEFAULT 0,
    works      TEXT DEFAULT '[]',
    fetched_at REAL
);
CREATE TABLE IF NOT EXISTS story_series (
    story_id  INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    series_id TEXT NOT NULL,
    name      TEXT,
    part      INTEGER,
    PRIMARY KEY (story_id, series_id)
);
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shelves (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    position   INTEGER DEFAULT 0,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS shelf_stories (
    shelf_id INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
    story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    added_at REAL NOT NULL,
    PRIMARY KEY (shelf_id, story_id)
);
CREATE TABLE IF NOT EXISTS bookmarks (
    id         INTEGER PRIMARY KEY,
    story_id   INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    chapter    INTEGER NOT NULL,                -- 0-based
    pos        REAL DEFAULT 0,                  -- scroll position 0..1 in the chapter
    note       TEXT,                            -- own note
    quote      TEXT,                            -- selected text (plain text)
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS kosync_docs (
    hash       TEXT PRIMARY KEY,                -- KOReader document hash (binary or filename)
    story_id   INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,                   -- 'binary' | 'filename'
    chapters   INTEGER NOT NULL,                -- chapter count in this EPUB version
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS kosync_progress (
    document   TEXT PRIMARY KEY,                -- document hash
    progress   TEXT,                            -- XPointer/CFI as reported by the device
    percentage REAL,
    device     TEXT,
    device_id  TEXT,
    timestamp  REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS dismissed (
    site       TEXT NOT NULL,                   -- suggestion marked "not interested" (Discover)
    sid        TEXT NOT NULL,
    title      TEXT,
    author     TEXT,
    created_at REAL NOT NULL,
    PRIMARY KEY (site, sid)
);
CREATE TABLE IF NOT EXISTS saved_searches (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    spec          TEXT NOT NULL,                -- JSON search spec (see taste.py)
    notify        INTEGER DEFAULT 0,            -- the extension checks it regularly and reports new hits
    interval_days INTEGER DEFAULT 7,
    last_run      REAL,                         -- last time results came in (NULL = never)
    created_at    REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS search_hits (
    search_id  INTEGER NOT NULL REFERENCES saved_searches(id) ON DELETE CASCADE,
    site       TEXT NOT NULL,
    sid        TEXT NOT NULL,
    title      TEXT,
    author     TEXT,
    first_seen REAL NOT NULL,
    seen       INTEGER DEFAULT 0,               -- 0 = new for the user (badge), 1 = already shown
    PRIMARY KEY (search_id, site, sid)
);
CREATE TABLE IF NOT EXISTS sessions (
    hash        TEXT PRIMARY KEY,           -- SHA-256 of the cookie value
    created_at  REAL NOT NULL,
    last_seen   REAL NOT NULL,
    agent       TEXT
);
CREATE TABLE IF NOT EXISTS wishlist (
    site        TEXT NOT NULL,
    sid         TEXT NOT NULL,
    url         TEXT NOT NULL,
    title       TEXT,
    source      TEXT,
    added_at    REAL NOT NULL,
    tries       INTEGER DEFAULT 0,
    last_error  TEXT,
    PRIMARY KEY (site, sid)
);
CREATE TABLE IF NOT EXISTS preview_stories (
    site             TEXT NOT NULL,
    sid              TEXT NOT NULL,
    meta             TEXT NOT NULL,             -- JSON: title, author, fandoms, summary, tags …
    titles           TEXT NOT NULL DEFAULT '[]',-- JSON list of chapter titles (as far as known)
    chapter_count    INTEGER DEFAULT 1,
    progress_chapter INTEGER DEFAULT 0,
    progress_pos     REAL DEFAULT 0,
    created_at       REAL NOT NULL,
    accessed_at      REAL NOT NULL,
    PRIMARY KEY (site, sid)
);
CREATE TABLE IF NOT EXISTS preview_chapters (
    site   TEXT NOT NULL,
    sid    TEXT NOT NULL,
    idx    INTEGER NOT NULL,
    title  TEXT,
    html   TEXT NOT NULL,
    words  INTEGER DEFAULT 0,
    PRIMARY KEY (site, sid, idx)
);
CREATE TABLE IF NOT EXISTS story_stats (
    story_id   INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    at         REAL NOT NULL,                   -- when these numbers were read
    site       TEXT NOT NULL,                   -- the site the numbers come from
    chapters   INTEGER,                         -- chapters online at that time
    kudos      INTEGER, hits INTEGER, comments INTEGER, bookmarks INTEGER,   -- AO3
    reviews    INTEGER, favs INTEGER, follows INTEGER,                       -- FF.net
    PRIMARY KEY (story_id, at)
);
CREATE TABLE IF NOT EXISTS reception_comments (
    story_id   INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    site       TEXT NOT NULL,
    cid        TEXT NOT NULL,                   -- AO3 comment ID, FF.net: hash of author/time/text
    parent     TEXT,                            -- AO3: the comment this one answers
    chapter    INTEGER,                         -- 1-based, NULL = unknown / the whole work
    author     TEXT,
    by_author  INTEGER DEFAULT 0,               -- written by the story's author (replies)
    posted     TEXT,
    text       TEXT NOT NULL,                   -- plain text
    fetched_at REAL NOT NULL,
    PRIMARY KEY (story_id, site, cid)
);
CREATE TABLE IF NOT EXISTS reception_analysis (
    story_id     INTEGER PRIMARY KEY REFERENCES stories(id) ON DELETE CASCADE,
    status       TEXT NOT NULL,                 -- requested | queued | running | done | error
    requested_at REAL,
    comments_at  REAL,                          -- when the comments were last loaded
    progress     TEXT,                          -- "3/12" while running
    result       TEXT,                          -- JSON (see reception_llm.analyze)
    model        TEXT,
    used         INTEGER,                       -- comments that went into the evaluation
    total        INTEGER,                       -- comments stored at that time
    base_comments INTEGER,                      -- public comment/review count at that time (for re-evaluation)
    error        TEXT,
    finished_at  REAL
);
CREATE TABLE IF NOT EXISTS chapters (
    story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    idx      INTEGER NOT NULL,
    title    TEXT,
    html     TEXT NOT NULL,
    words    INTEGER DEFAULT 0,
    PRIMARY KEY (story_id, idx)
);
"""

#: Columns added after version 1.0. If they are missing in an older database,
#: they are added at startup with ``ALTER TABLE``.
MIGRATIONS = {
    "last_checked": "REAL",        # last check by the crawler
    "remote_chapters": "INTEGER",  # chapter count online at the last check
    "check_error": "TEXT",         # last crawler error (or NULL)
    "series_checked": "REAL",      # when series info (AO3) was last reported
    "my_rating": "INTEGER",        # own rating 1–5 (NULL = none)
    "my_note": "TEXT",             # own note about the story
    "removed_at": "REAL",          # since when deleted online (crawler got "not found"), otherwise NULL
    "progress_at": "REAL",         # when the reading progress was last set (for syncing between devices)
    "progress_device": "TEXT",     # on which device (e.g. "Fanshelf", "KOReader (Pixel 8)")
    "stats_checked": "REAL",       # when the public numbers (kudos, hits …) were last read
}

#: Indexes for queries that don't go through a primary key.
INDEXES = """
CREATE INDEX IF NOT EXISTS idx_aliases_story       ON aliases(story_id);
CREATE INDEX IF NOT EXISTS idx_story_series_series ON story_series(series_id);
CREATE INDEX IF NOT EXISTS idx_shelf_stories_story ON shelf_stories(story_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_story     ON bookmarks(story_id);
CREATE INDEX IF NOT EXISTS idx_kosync_docs_story   ON kosync_docs(story_id);
CREATE INDEX IF NOT EXISTS idx_reception_status    ON reception_analysis(status);
"""


def apply(conn):
    """Create tables/indexes, add missing columns and set connection options."""
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")   # safe with WAL and much faster than FULL
    conn.executescript(SCHEMA)
    existing = {r[1] for r in conn.execute("PRAGMA table_info(stories)")}
    for col, typ in MIGRATIONS.items():
        if col not in existing:
            conn.execute(f"ALTER TABLE stories ADD COLUMN {col} {typ}")
    conn.executescript(INDEXES)
    conn.commit()
