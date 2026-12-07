# Fanshelf – Architecture

This document describes how Fanshelf is built, how the parts talk to each other and where to find what.
For installation and usage see the [User Guide](USER_GUIDE.md), `README.md` (server) and the extension's README.

## Overview

```
┌────────────── Firefox / Chrome ─────────────────┐          ┌──────── fanshelf.py + core/ ────────┐
│                                                  │          │  http://127.0.0.1:7341              │
│  AO3 / FF.net tab          Library tab           │          │                                     │
│  ┌──────────────┐          ┌──────────────────┐  │          │  HTTP router (ROUTES, @route)       │
│  │ content.js   │          │ library.html/js  │  │  JSON +  │    │                                │
│  │ button-ui.js │          │ reader.html/js   │◄─┼──token──►│  Library (core/db.py)               │
│  └──────┬───────┘          └────────┬─────────┘  │          │    ├ db_series   ├ db_crawl         │
│         │ runtime messages          │ postMessage│          │    └ db_maintenance                 │
│         │                  ┌────────┴─────────┐  │          │  match · fandoms · sanitize · epub  │
│         │                  │ pair.js          │  │          │                                     │
│         ▼                  └────────┬─────────┘  │          │  SQLite: library.db (WAL)           │
│  ┌──────────────────────────────────┴─────────┐  │          └─────────────────────────────────────┘
│  │ background.js  (page / service worker)     │──┼── fetch + token ──►
│  │  ├ lib/queue.js    download queue          │  │
│  │  ├ lib/crawler.js  check for new chapters  │  │
│  │  ├ lib/cfrecover.js  Cloudflare restart    │  │
│  │  └ lib/parsers.js  read AO3/FF.net         │  │
│  └────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────┘
```

**Core idea:** pages from AO3 and FanFiction.net are always loaded by the browser, never by the server. Only then
do cookies (AO3 login) and FF.net's Cloudflare clearance apply. The server stores, sanitizes, decides what
the crawler should check, and serves the interface. It has no dependencies besides the Python standard
library.

## Folders

| Path | Contents |
|---|---|
| `workspace_python/Fanshelf/fanshelf.py` | Startup only (command line, wiring the parts together) |
| `…/core/http_api.py` | HTTP interface: route table (`@route`), `Handler` with every endpoint, pages, static files, gzip |
| `…/core/lan_server.py` | Home network access: `LanHandler` (read-only, password, KOReader sync), `LanManager` |
| `…/core/runtime.py` | Data folder, config/tokens, `Server`, Windows output, auto-reload and Windows supervisor |
| `…/core/updates.py` | Daily look for a new release on GitHub |
| `…/core/db_preview.py` | Read before saving: previews (mixin) |
| `…/core/db_discover.py` / `taste.py` | Discover: taste profile, saved searches / the pure filter and URL logic |
| `…/core/db.py` | `Library`: stories, chapters, matching, linking, saving |
| `…/core/db_series.py` | AO3 series (mixin) |
| `…/core/db_crawl.py` | Due dates and check results for the crawler (mixin) |
| `…/core/db_maintenance.py` | Backups and cleanups at startup (mixin) |
| `…/core/schema.py` | Tables, migrations, indexes |
| `…/core/settings.py` | Defaults and validation rules for settings |
| `…/core/match.py` | Crosspost detection AO3 ↔ FF.net |
| `…/core/fandoms.py` | Unify fandom names |
| `…/core/sanitize.py` | Allow-list HTML sanitizer → XHTML |
| `…/core/epub.py` | EPUB 3 export |
| `…/core/db_stats.py` | Disk usage and words read for the statistics page (mixin) |
| `…/core/db_user.py` | Shelves, bookmarks, applying imports (mixin) |
| `…/core/db_search.py` | Full-text search: FTS5 index, background build, LIKE fallback (mixin) |
| `…/core/backup.py` | Daily backups with rotation |
| `…/core/opds.py` | OPDS catalog for e-readers |
| `…/core/security.py` | File permissions, private networks, TLS certificate |
| `…/core/kosync.py` | KOReader sync helpers: document hash, XPointer/CFI/percentage ↔ chapter + position |
| `…/core/db_sync.py` | Reading progress from devices, conflict handling (mixin) |
| `…/docs/USER_GUIDE.md` | Step-by-step user guide |
| `…/docs/SECURITY.md` | Security concept: attackers, protections, residual risks |
| `…/docs/DISTRIBUTION.md` | What a public release would need |
| `…/core/errors.py` | `NotFound` → HTTP 404 |
| `…/web/` | Interface (HTML/CSS/JS, no build step) |
| `…/tests/` | Python tests (`unittest`) and `test_authors.js` |
| `…/tools/bench.py` | Performance measurement with a synthetic library |
| `workspace_firefox_addons/Fanshelf/background.js` | Background script: server connection, messages, tabs |
| `…/lib/queue.js` | Download queue |
| `…/lib/crawler.js` | Crawler |
| `…/lib/cfrecover.js` | Cloudflare recovery (background tab, asking the user) |
| `…/lib/parsers.js` | Parsers and downloaders for AO3 and FF.net |
| `…/lib/button-ui.js` | Floating button (Shadow DOM) |
| `…/lib/i18n.js` | Extension strings (de/en) |
| `…/content.js` | Widget on AO3/FF.net (story, author and series pages) |
| `…/pair.js` | Auto-pairing and bridge to the library |
| `…/popup/` | Extension popup |
| `…/tests/` | Parser, crawler and end-to-end tests (jsdom + real server) |

## Server

### Requests

Every request goes through `Handler._dispatch`:

1. **Host check:** only `127.0.0.1:<port>`, `localhost:<port>` and `[::1]:<port>` are allowed. This protects
   against DNS rebinding. Anything else gets 403. *Network mode* (below) replaces this check.
2. **Find the route** in `ROUTES` (filled by `@route(method, pattern)`). Groups in the pattern are passed as
   arguments, digits as `int`.
3. **Token:** for everything except GET, `X-Fanshelf-Token` must match (constant-time comparison), otherwise 401.
4. **Map errors:** `ValueError`/`TypeError` → 400, `NotFound` → 404, anything else → 500 (logged; details are
   not sent to the client). Errors a user can run into carry a stable code (`InputError`/`NotFound` with
   `code`, e.g. `shelf_exists`, `chapter_not_found`, `search_too_short`); the response is
   `{"error": "…", "code": "…"}` and `FS.api` shows the translated text `err.<code>` from `i18n.js`.

Responses carry `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`
and `Cross-Origin-Resource-Policy: same-origin` by default. Text responses over 4 KB (JSON, HTML, JS, CSS, OPDS)
are gzip-compressed when the client sends `Accept-Encoding: gzip` (`Vary: Accept-Encoding`) – this mostly helps
phones and e-readers on Wi-Fi, where `/api/stories` is the largest transfer. HTML pages get a strict CSP (`script-src 'self'`).
Static files have an ETag (modification time + size): the browser asks and gets 304 if nothing changed.

### Network mode (home server: `core/auth.py`, `core/db_remote.py`)

Started with `--host 0.0.0.0` (or `FANSHELF_HOST`; anything but loopback counts) the server is meant for a home
server. `Handler.network` is set, and `_guard` changes:

- only clients from private networks, loopback, link-local and 100.64.0.0/10 (Tailscale) – everything else 403;
- the Host header is not checked (the address is the server's IP or name);
- public without login: `/login`, `/api/login`, `/api/health`, `/manifest.webmanifest`, `/static/*`;
- everything else needs a session cookie (`fanshelf_session`: HttpOnly, SameSite=Lax, 180 days, `Secure` behind
  an HTTPS proxy sending `X-Forwarded-Proto: https`) **or** the token (extensions). Pages without login → 303 to
  `/login?next=…`, API → 401 `{code: "login"}` (`FS.api` redirects).

The password is stored as `pbkdf2_sha256$240000$salt$hash` in `config.json` (`password_hash`), set with
`--set-password` (asks twice) or `FANSHELF_PASSWORD` (hashed at startup). Changing it ends all sessions. Sessions
live in the table `sessions` (only the SHA-256 of the cookie value). `LoginGuard`: 8 failed attempts per address in
10 minutes → 429. Pages carry `<meta name="fs-network">` (`FS.network`), so `web/remote.js` shows the devices and
**Log out** in the settings and the wishlist row.

The extension knows the server address (`remote` in its storage, set from the popup's **Connect to a server …**,
`popup/connect.js`): it asks for the optional host permission for exactly that origin, registers `pair.js` for it
(`contentScripts.register` / `scripting.registerContentScripts`) and pairs automatically there – pairing from any
other non-local origin is refused.

- **Devices:** each extension sends `{device: {id, name, version}}` with its ping (`device_seen`, kept in
  `state`); `GET /api/devices`, `DELETE /api/devices/<id>`.
- **Wishlist („Fetch later“)** for devices without the extension: table `wishlist` (site, sid, url, title, source,
  added_at, tries, last_error). `POST /api/wishlist {url, title?}` (AO3 works and FF.net stories only; already
  saved → `{saved_id}`), `GET`, `DELETE /api/wishlist/<site>/<sid>`, `POST …/failed {error}`. The extension takes
  the list on every alarm tick (`processWishlist`, fewer than 5 tries) into its queue; `upsert_story` removes the
  entry when the story is saved. `/add?url=…` (bookmarklet, iOS shortcut) adds and confirms.
- **Crawler lease:** `POST /api/crawl/lease {device}` → `{ok}` – one device at a time for 15 minutes
  (renewed by the holder), so several browsers don't check the same stories. Manual checks ignore it.

### Database

One SQLite file (`library.db`) with WAL journal, `synchronous=NORMAL` and foreign keys. There is one shared
connection, protected by a `threading.Lock`.

**Settings cache:** `get_settings()` is called on almost every request (language, LAN checks …). The result is
kept in memory and reset by `update_settings()`; callers get a copy.

**Convention:** public methods of `Library` take the lock themselves. Methods starting with `_` expect the
caller to hold it already. That way `upsert_story` can run several steps in one transaction.

Tables and JSON columns are described in `core/schema.py`. In short:

| Table | Purpose |
|---|---|
| `stories` | Metadata, reading progress, crawler state. `(site, sid)` = primary source |
| `chapters` | Chapter texts (sanitized XHTML), `(story_id, idx)` |
| `aliases` | Further sources of the same story (crossposts) |
| `series` / `story_series` | AO3 series and membership with part number |
| `settings` | Settings (JSON); internal state with `_` prefix |
| `shelves` / `shelf_stories` | Your own shelves and membership (a story can be on several) |
| `bookmarks` | Bookmarks: chapter, position, note, quote |
| `chapters_fts` | Full-text index (FTS5, *contentless*, row ID = the chapter's `rowid`) |
| `kosync_docs` | Document hashes of served EPUBs → story, with the chapter count of that EPUB version |
| `kosync_progress` | Last position per document hash, exactly as the device reported it |

User columns in `stories`: `my_rating` (1–5), `my_note`, `removed_at` (since when deleted online),
`progress_at` / `progress_device` (when and where the reading progress was last set).

New columns are added through `MIGRATIONS` in `schema.py` (`ALTER TABLE … ADD COLUMN`, only if missing).

### Maintenance at startup

After the schema, `Library.__init__` runs these idempotent steps (`db_maintenance.py`):

- **Series from tags:** old entries with “Part N of NAME” in their tags are created as a series with the
  placeholder ID `name:<slug>`. The crawler later replaces the placeholder with the real AO3 series.
- **Unify fandoms:** fandom names are reduced to the main name (see below). Before the first change a backup
  `library.db.before-fandom-cleanup.bak` is created. The original tag stays in `tags.fandom_tags` and remains
  searchable.

### Saving (`upsert_story`)

1. **Determine the target** (`_find_target`): same primary source → update; same source as alias → update the
   linked story; `merge_into` given → merge into that story.
2. **The longer version wins:** if the story comes from a *different* source than the stored primary source,
   the chapter count decides. If the new version is shorter, it is only linked as an alias and nothing is
   overwritten (`kept: true`). Otherwise it becomes the primary source (`_switch_primary`) and the old one
   becomes an alias.
3. HTML sanitizing (`sanitize_html`) and fandom unification run *before* the transaction because they are
   expensive. Chapters are replaced completely. Reading progress, favorite and reading state stay; progress
   points at most to the last chapter.
4. AO3 series are stored too if they are in the body.

Returns `{id, created, chapter_count, new_chapters}`, plus `kept, kept_site` where applicable.

### Crosspost detection (`match.py`)

`classify(page, story)` compares a page with a stored story:

- **strong:** titles nearly equal (ratio ≥ 0.9 after normalization) **and** same author → link automatically
- **weak:** titles nearly equal and fandoms overlap, but a different author → the button asks (“Same story”)

Before the expensive `SequenceMatcher.ratio()`, `_similar` checks three cheap upper bounds (length ratio,
`real_quick_ratio`, `quick_ratio`). In large libraries almost all pairs drop out early.

### Fandoms (`fandoms.py`)

`canonical(name)` strips AO3 additions: creator (“ - J. K. Rowling”), “& Related Fandoms”, “All Media Types”,
trailing parentheses (“(TV)”, “(2005)”) and, for multilingual tags (“A | B”), everything except the last name.
If the library already has a spelling, that one is used (`_fandom_spelling`, case-insensitive).

### Crawler due dates (`db_crawl.py`)

The server decides **what** is checked; the extension carries it out.

| Status | Interval |
|---|---|
| in progress | `crawl_interval_min` (default 60 min) |
| in progress, last update older than `crawl_stale_days` (365) | at most daily |
| complete | `crawl_complete_days` (7 days; 0 = never) |
| deleted online | weekly |
| AO3 without series info | once, immediately |
| public numbers never read (saved before 4.10) | once, immediately |
| public numbers older than `reception_stats_days` (30; 0 = off) | due, also for complete stories |

`crawl_queue` returns the due stories, longest unchecked first. Series pages are reloaded at most every
7 days (`SERIES_MAX_AGE`).

### Deleted-online watch

If the crawler reports “not found” (`error: "not_found"`, i.e. 404 or FF.net “Story Not Found”), `mark_checked`
sets `removed_at` (once; the first date stays). Every successful check clears it again; other errors (login
required, unreadable) change nothing. Stories deleted online are checked only weekly. In the library they
carry a red badge and can be filtered.

### Reception (`db_reception.py`, `reception_llm.py`)

How a story is received by its readers – two sources, both loaded by the extension:

- **Public numbers** (AO3: kudos, hits, comments, bookmarks; FF.net: reviews, favs, follows) come with every
  download (`stats` in the story object) and every crawler check (`stats` in `POST …/checked`). `story_stats`
  keeps a row per *change*; `stories.stats_checked` says when they were last read. `reception_metrics` derives
  approval (AO3: kudos per 100 hits; FF.net: favs / (favs + follows)), engagement (comments/reviews per chapter),
  worth keeping (bookmarks per kudos) and reach, each as a percentile **within the library** on the same site.
  Approval is compared only with stories of a similar length (AO3: chapter groups 1 / 2–5 / 6–15 / 16–40 / 41+,
  because AO3 counts a hit per opened chapter; FF.net: complete / in progress); with fewer than 5 stories in the
  group the whole site is used, with fewer than 5 there no percentile at all. `list_stories` carries it as
  `reception`.
- **Comments/reviews** are loaded only on request: `POST /api/stories/<id>/reception` → `reception_analysis`
  `requested`; the extension loads them (reader button with the extension on this device, otherwise the next
  crawler run via `GET /api/reception/queue`) and sends them to `POST …/comments` → `queued` → the worker thread
  (`reception_llm.start_worker`) → `running` → `done` | `error`. Known comments are kept (`INSERT OR IGNORE`,
  AO3 by comment ID, FF.net by a hash of author, time and text); `by_author` marks the author's replies.
  With `reception_refresh` an evaluated story is asked for again when its public comment count has grown by
  ≥ 25 % and ≥ 20 and the last evaluation is older than 7 days.
- **Evaluation** (`reception_llm.analyze`): leave out the author's replies and empty comments (“update soon!”,
  fewer than 4 words), sample evenly down to `llm_max_comments`, batches of ~5000 characters → Ollama
  `/api/chat` with `format: "json"` per batch (`{pros, cons, themes, mood}`), then merge (`{summary,
  pros/cons: [{point, share: many|some|few}], themes, audience, mood}`), in several rounds above 8 batches. The
  prompts ask for spoiler-free points in the interface language. Only the Ollama server in `llm_url` gets the
  comments. Nothing runs while `llm_url`/`llm_model` are empty – the jobs stay `queued`.

### Full-text search (`db_search.py`)

- **FTS5, contentless:** the index stores no text of its own (the database only grows by the index). It is
  maintained in `upsert_story` (old entries out, new in) and `delete_story`. The plain text is produced before
  the transaction (`html_to_text`) because that is expensive.
- **Building for existing libraries:** `start_fts_backfill` runs in the background at startup in batches of
  50 chapters and releases the lock in between. Afterwards `_fts_complete` is set in `settings`.
- **Query:** search text → terms (words, “phrases”) → `"a" AND "b"`; sorted by `rank`. `search` cuts the
  snippet around the match from the chapter text (`{before, match, after}`, plain text).
- **Fallback:** without FTS5 (SQLite < 3.43 or no module) or while the index is being built, `search` uses LIKE
  and then checks that the terms appear in the visible text (not just in the markup).

### Backups (`backup.py`)

A thread checks hourly whether `backups/library-YYYY-MM-DD.db` exists for today and creates it otherwise
(SQLite backup API, first into a `.tmp` file, then renamed). The copy is read through a separate read-only
connection in one step – in WAL mode a consistent snapshot that does not take the library lock, so the server
keeps answering while a large library is backed up. `backup_keep` copies are kept.
`POST /api/backup` backs up immediately. Restore: stop the server, copy the backup to `library.db`, start.

### OPDS and read access on the home network

`core/opds.py` produces Atom feeds (OPDS 1.2): start menu, lists (new, unread, reading, favorites, all),
shelves, fandoms, search (OpenSearch). Every entry links the EPUB file.

The normal server stays on `127.0.0.1`. For e-readers and phones, `LanManager` starts a **second** server on
`0.0.0.0:<lan_port>` with `LanHandler` when `lan_enabled` is set:

- only requests from **private networks** (`security.is_private_client`: RFC 1918, ULA, link-local, loopback;
  not carrier-grade NAT 100.64/10),
- optional **HTTPS** (`lan_https`): certificate via `openssl` in `<data folder>/tls/`, TLS ≥ 1.2; the handshake
  runs in the handler thread (a slow client doesn't block the others),
- only **GET**, only routes from `LAN_SAFE` (pages, reading, EPUB, OPDS, search – nothing that changes data,
  and not `/api/lan`),
- always **HTTP Basic Auth**: any user name, password = `read_token` from `config.json` (its own token,
  separate from the write token),
- pages get **no write token** but `<meta name="fs-readonly">`; the interface then hides everything with
  `.needs-write`, and the reader doesn't save progress.

With `lan_sync` (default on) the home network server additionally accepts **reading progress** – and nothing
else: `POST /api/stories/<id>/progress` from the reader, and the KOReader sync endpoints (next section).

Switching it on and off takes effect immediately (no restart). Without `lan_https` the connection is
unencrypted – meant for your own Wi-Fi. The full security concept is in `SECURITY.md`.

### Reading progress across devices (`kosync.py`, `db_sync.py`)

KOReader's progress-sync protocol (also spoken by Readest, Koodo Reader, Everbound) runs on the home network
server when `lan_sync` is on. Paths work at the root and with a `/kosync` prefix:

| Method | Path | Behavior |
|---|---|---|
| GET | `/healthcheck` | `{state:"OK"}`, no login |
| POST | `/users/create` | always 402 (“use Login”) – the account is fixed |
| GET | `/users/auth` | `{authorized:"OK"}` |
| PUT | `/syncs/progress` | `{document, progress, percentage, device, device_id}` → `{document, timestamp}` |
| GET | `/syncs/progress/<document>` | last position or `{}` |

Login: headers `x-auth-user` (any) and `x-auth-key` = MD5 of the home network password (`read_token`) – that
is what KOReader sends; Basic Auth works too. Wrong key → 401 `{code: 2001}`; sync off → 404.

**Recognizing the book:** `story_epub` builds the EPUB deterministically (zip and `dcterms:modified` timestamps
come from `fetched_at`), so the same version of a story is byte-identical. Every served EPUB is registered in
`kosync_docs` with KOReader's *partial MD5* (1 KiB samples at offsets 0, 1024, 4096, …, 1024·4¹⁰) and the MD5
of its file names (KOReader's “Filename” method), plus the chapter count of that version.

**Converting positions** (spine = title page, then chapters → chapter *i* is `DocFragment[i+2]`):

- device → Fanshelf: chapter from the XPointer's `DocFragment[n]` or from an EPUB-CFI (`/6/2n`); position
  within the chapter by walking the XPointer path through the chapter's element tree (text characters before
  the element / all characters); if the path doesn't fit, from the percentage (weighted by words per chapter).
- Fanshelf → device: XPointer to the innermost block element (paragraph, heading …) where the position falls,
  e.g. `/body/DocFragment[7]/body/div/p[23]`, plus the percentage. Step names follow crengine: `tag[n]` only
  when there are several siblings with that tag.

**Conflicts – last read wins:** every progress change (reader `PATCH`, `…/progress`, device `PUT`) sets
`progress_at` and `progress_device`. `kosync_get` returns the device's own raw report as long as Fanshelf has
nothing newer; otherwise Fanshelf's position, converted. If the device's EPUB has fewer chapters than the story
now, the position is clamped to its end. A device report at the end of a complete story marks it read; an
unread story becomes “reading”.

**Reader:** remembers the position last seen in this browser (`localStorage` `fs-pos-<id>`). If the server's
position differs when opening, it shows “Continued on {device} …” with a jump back; if the last progress came
from another device and there's no local record, it just says where it was last read.

### Discover (`taste.py`, `db_discover.py`)

`taste.py` is pure logic, `db_discover.py` stores (tables `dismissed`, `saved_searches`, `search_hits`; the
taste profile is internal state `_taste`).

- **Taste profile:** categories, ratings, warnings, tags, fandoms, characters, keywords, languages, pairing
  rules `{pair, rule: never|not_main|not_side}`, `main_pairings` (first N count as main), `min_words`,
  `stale_wip_days`, `slash_words`, `apply_to_authors`.
- **Names:** `names_match` – first names equal and last names equal or one an initial (“Harry P.” = “Harry
  Potter”), a single word matches any last name; parentheses ignored. `pairing_matches` ignores the order,
  `*` = anyone else (without `*` the pairing must have exactly these people).
- **Pairings of an item:** `relationships` containing “/” in order (AO3 author order; FF.net bracket groups,
  see `ffnCharacters`). “&” (friendship) is no pairing.
- **`evaluate(item, taste, spec)`** → reasons `[[code, detail]]`: `category` (FF.net: slash words, negation
  “no/non/not/without …” ignored), `rating` (FF.net K/K+ → General, T → Teen, M → Mature), `warning`, `tag`,
  `fandom` (normalized with `fandoms.canonical`), `character`, `keyword`, `language`, `pairing`, `words`,
  `stale`, plus the spec's `not_main`, `no_keyword`, `incomplete`, `kudos`. `dismissed` is added by
  `filter_items`.
- **`plan(spec, taste)`:** AO3 → `/tags/<first tag>/works?work_search[...]` with `other_tag_names`,
  `excluded_tag_names` (= `ao3_exclusions(taste)` + the spec's: only full names, “never” rules without `*`,
  no keywords – a single word would match every tag text on AO3), `crossover`, `complete`, `words_from/to`,
  `kudos_count` (`>N-1`), `language_id`, `date_from`, `query`, `sort_column`. FF.net browse → the fandom URL
  with FF.net's own parameters (`srt t g1 g2 _g1 lan r len s c1–c4 _c1 _c2 v1 _v1 pm _pm`, as FF.net's
  `process_filter()` builds them; `r` from the taste if not set: without M → 103 “K–T”). FF.net search →
  `/search/?ready=1&keywords=…&type=story&match&categoryid&formatid&sort&languageid&censorid&statusid&genreid1&words`.
- **Saved searches:** `filter_items(…, search_id)` records shown works in `search_hits`. The first run is the
  baseline; later first-seen works are `new`. With `context="check"` (crawler) they stay unseen (badge) until
  the page shows them.

### Auto-reload

With `--auto-reload` (that's how the systemd service starts), a thread checks the modification times of
`fanshelf.py` and `core/*.py` every 3 seconds (`core/runtime.py`). If something changed, it releases the port and restarts the
process via `os.execv`. Web files don't need this; they are read fresh on every request.

**Windows** has no real `exec`, so there `--auto-reload` turns the process into a small **supervisor**
(`run_supervisor`): it opens no database and no port, starts the actual server as a child with `--supervised`
and a stdin pipe, watches the code and restarts the child on changes (or 3 s after a crash). The child reads
its stdin in a thread (`exit_with_supervisor`); when the supervisor goes away – closed, killed – the pipe
breaks and the child exits, so no orphaned server keeps the port. `FANSHELF_SUPERVISOR=1` enables the same
mode on Linux/macOS, which is how the tests cover it everywhere.

**Platform details:** `Server` (subclass of `ThreadingHTTPServer`, used for both ports) claims the port with
`SO_EXCLUSIVEADDRUSE` on Windows instead of `SO_REUSEADDR`, which there would let a second process share the
port. `setup_output` sends logs to `<data>/fanshelf.log` when there is no console (`pythonw.exe`) and makes
stdout/stderr escape characters the console can't encode. The data folder is `%LOCALAPPDATA%\Fanshelf` on
Windows (`default_data_dir`); `security.find_openssl` also looks for the openssl of Git for Windows.
Autostart on Windows: `windows/install.ps1` (shortcut in the Startup folder → `pythonw.exe fanshelf.py --quiet
--auto-reload`), `install.bat` wraps it with `-ExecutionPolicy Bypass` for double-clicking.

## HTTP API

All responses are JSON (except pages, static files and EPUB). Errors: `{"error": "…"}`.
**Token** = header `X-Fanshelf-Token` required.

### Pages and files

| Method | Path | Description |
|---|---|---|
| GET | `/` | Library (token and language are inserted) |
| GET | `/read?id=N` | Reader |
| GET | `/stats` | Statistics |
| GET | `/import` | Import your own lists (needs the extension) |
| GET | `/discover` | Discover (needs the extension) |
| GET | `/opds[/…]` | OPDS catalog (see above) |
| GET | `/static/<file>` | CSS/JS/icons with ETag |

### Reading (no token)

| Method | Path | Response |
|---|---|---|
| GET | `/api/health` | `{ok, app:"fanshelf", version, language}` |
| GET | `/api/settings` | all settings |
| GET | `/api/stories` | list of all stories without chapter texts, with `series`, `aliases`, `shelves` (shelf IDs) |
| GET | `/api/stories/<id>` | one story with `chapters: [{index, title}]` and series navigation; 404 |
| GET | `/api/stories/<id>/chapters/<i>` | `{index, title, html}`; 404 |
| GET | `/api/stories/<id>/epub` | EPUB file “Author - Title.epub”; 404 |
| GET | `/api/series` | `[{id, name, total, saved, complete, fetched_at, works:[{sid, title, part, story_id}]}]` |
| GET | `/api/lookup?site=&sid=[&title=&author=&fandom=…]` | saved: `{exists:true, via:"exact"\|"alias", id, site, sid, title, chapter_count, …}`; otherwise `{exists:false, match}` with `match = {type:"strong"\|"weak", id, title, author, site, …}` or `null` (matching only with `title`) |
| GET | `/api/stats` | `{db_bytes, wal_bytes, backup_bytes, backups, text_bytes, chapters, words_read, chapters_read, largest:[{id, title, bytes, chapters}], data_dir}` |
| GET | `/api/search?q=&limit=60` | `{mode:"fts"\|"like", building, terms, results:[{story_id, title, author, chapter, chapter_title, snippet:{before, match, after}}]}`; 400 if the term is too short |
| GET | `/api/shelves` | `[{id, name, count}]` |
| GET | `/api/stories/<id>/bookmarks` | the story's bookmarks `[{id, chapter, pos, note, quote, created_at}]` |
| GET | `/api/bookmarks` | all bookmarks, newest first, with `title` |
| GET | `/api/backups` | `{dir, backups:[{name, date, bytes}]}` |
| GET | `/api/lan` (**token**) | `{enabled, running, port, https, fingerprint, error, user, password, urls, opds, sync, sync_enabled, devices:[{device, last}]}` |
| GET | `/api/crawl/queue?limit=40` | `{total_due, items:[…], series_fetched:{id: ts}, series_max_age}` (limit 1–500) |
| GET | `/api/crawl/status` | `{report, extension_seen, due}` |
| GET | `/api/previews` | open previews (read, not saved) `[{site, sid, title, author, fandoms, words, status, chapter_count, cached, progress_chapter, progress_pos, accessed_at}]`, newest first |
| GET | `/api/previews/<site>/<sid>` | the preview shaped like `/api/stories/<id>` (`preview: true`, `chapters: [{idx, title, words, cached}]`) – or `{saved_id}` once the story is in the library; 404 `preview_missing` |
| GET | `/api/previews/<site>/<sid>/chapters/<i>` | `{index, title, html}`; 404 `chapter_missing` (→ the reader asks the extension) |
| GET | `/api/previews/<site>/<sid>/seed` | `{chapter_count, chapters: [{title, html}]}` – chapters 1… without gaps, never the last one; the queue takes them over when it downloads the story from FF.net |

> Reading endpoints need no token because the server only listens on 127.0.0.1 and the host check rejects
> foreign websites. Without CORS headers, a foreign page cannot read the responses anyway.

### Update notice (`core/updates.py`)

`GET /api/update` → `{enabled, current, latest, newer, url, notes, ext_latest, checked_at, error, dismissed,
ext_dismissed, notice_ack, install: "git"|"folder", releases}`; `POST /api/update/check` (ask GitHub now),
`POST /api/update/dismiss {version, part?: "extension"}`, `POST /api/update/notice {enabled?}`. A background thread
checks once a day while the setting `update_check` is on: `GET api.github.com/repos/Artorias1909/Fanshelf/releases/latest`
and the release's `extension/manifest.json` (contents API). `FANSHELF_UPDATE_URL` replaces the API address (tests;
empty = off). Releases are created by CI (job `release` in `tests.yml`) after all tests passed, once per server
version, with the changelog section as notes and the Chrome zip attached.

### Writing (token required)

Read before saving (see `core/db_preview.py`): `PUT /api/previews/<site>/<sid>` `{title, author, …, chapter_titles, chapter_count, chapters: [{index, title, html}]}`
stores metadata and/or chapters (sanitized) → `{site, sid, chapter_count, cached}`; `POST …/progress` `{chapter, pos}`;
`DELETE /api/previews/<site>/<sid>` forgets one. `POST /api/stories` for the same source takes the preview's
reading position over (for a new story) and removes the preview. Previews unopened for 14 days are removed.

| Method | Path | Body → response |
|---|---|---|
| POST | `/api/stories` | story object from `parsers.js` (`site, sid, url, title, author, fandoms, chapters:[{title, html}], series?, series_info?, merge_into?, …`) → `{id, created, chapter_count, new_chapters[, kept, kept_site]}`; 400 without chapters / with invalid ID |
| PATCH | `/api/stories/<id>` | `{favorite?, read_state?, progress_chapter?, progress_pos?, device?, my_rating? (1–5, 0/null = none), my_note?, opened?}` → `{ok}` |
| DELETE | `/api/stories/<id>` | → `{ok}`; 404 |
| POST | `/api/stories/<id>/alias` | `{site, sid, url}` → `{ok, added}`; 404 |
| POST | `/api/stories/<id>/checked` | `{remote_chapters?, error?, series?, series_info?, stats?}` → `{ok}`; 404 |
| GET | `/api/stories/<id>/reception` | → `{metrics, history, comments: {count, by_author, readers, fetched_at, per_chapter}, analysis, llm}` |
| POST | `/api/stories/<id>/reception` | `{action: "request"\|"reanalyze"}` → evaluation state; 404 `no_comments` for reanalyze without comments |
| DELETE | `/api/stories/<id>/reception` | forget comments and evaluation → `{ok}` |
| POST | `/api/stories/<id>/comments` | `{site, comments: [{cid?, parent?, chapter?, author?, user?, posted?, text}], complete}` → `{added, total, status}`; or `{error}` → `{ok}` |
| GET | `/api/reception/queue` | `?limit=1` → `{items: [{id, site, sid, title, …}], max_pages}` (comments to load) |
| GET | `/api/llm/models` | `?url=` (optional) → `{ok, models: [{name, size}], error?}` – Ollama connection test |
| POST | `/api/lookup/bulk` | `{items:[{site, sid}]}` → `{found:{"site:sid": {id, site, chapter_count, via}}}` (max. 5000) |
| PATCH | `/api/settings` | changed settings → all settings; 400 for unknown key / invalid value |
| POST | `/api/crawl/report` | `{started, finished, checked, updated, errors, paused, version, searches, comments}` → `{ok}` |
| GET | `/api/taste` | → `{taste, choices: {categories, ratings, warnings, slash_words}}` (taste profile, see “Discover”) |
| PUT | `/api/taste` | taste profile (partial is fine, gets completed/validated) → `{taste}` |
| POST | `/api/discover/plan` | `{specs: [spec, …]}` → `{requests: [{url, site, pages, spec}]}`; 400 for an invalid spec |
| POST | `/api/discover/filter` | `{items, spec?, search_id?, context?: discover\|author\|check}` → `{items: [{key, have, hidden: [[code, detail]], new}], counts: {total, shown, hidden, have, new, by_reason}}` |
| GET/POST | `/api/discover/ffn-fandoms` | FF.net fandoms of the library + remembered addresses / remember `{name, url, category_id?}` |
| GET/POST | `/api/dismissed` | “not interested” list / add `{site, sid, title?, author?}` |
| DELETE | `/api/dismissed/<site>/<sid>` | → `{ok}`; 404 |
| GET/POST | `/api/searches` | saved searches `[{id, name, spec, notify, interval_days, last_run, unseen, hits}]` / create `{name, spec, notify?, interval_days?}` |
| PATCH/DELETE | `/api/searches/<id>` | change (a new `spec` resets the hits) / delete |
| GET | `/api/searches/due?limit=1` | searches the crawler should check now, with their `requests` |
| POST | `/api/shelves` | `{name}` → `{id, name}` (same name ignoring case → existing one) |
| PATCH | `/api/shelves/<id>` | `{name}` → `{ok}`; 400 for empty/taken name |
| DELETE | `/api/shelves/<id>` | → `{ok}` (stories stay) |
| POST | `/api/stories/<id>/shelves` | `{shelf_id, member}` → `{ok}` |
| POST | `/api/stories/<id>/bookmarks` | `{chapter, pos?, note?, quote?}` → bookmark; 404 without chapter |
| PATCH | `/api/bookmarks/<id>` | `{note}` → `{ok}` |
| DELETE | `/api/bookmarks/<id>` | → `{ok}` |
| POST | `/api/import/apply` | `{items:[{site, sid, last_visited?}], read_state?, favorite?, shelf?}` → `{matched, changed, missing, shelf_id}` (reading state never downgraded) |
| POST | `/api/stories/<id>/progress` | `{chapter, pos, read?, device?}` → `{ok}` – progress only; also on the home network with `lan_sync` |
| POST | `/api/backup` | → `{name, date, bytes}` |
| POST | `/api/extension/ping` | `{}` → `{ok, version, settings}` (remembers “extension last seen”) |

Missing bodies, bodies over `MAX_BODY` (200 MB) and bodies that aren't a JSON object get 400. Unknown methods
(e.g. PUT) get 501.

### Settings

| Key | Default | Meaning |
|---|---|---|
| `language` | `"de"` | `de` \| `en` – interface, EPUB labels, extension |
| `crawl_enabled` | `true` | crawler on/off |
| `crawl_interval_min` | `60` | interval for stories in progress (minutes) |
| `crawl_complete_days` | `7` | interval for complete stories (days, 0 = never) |
| `crawl_stale_days` | `365` | when a story counts as dormant (then at most daily) |
| `crawl_auto_download` | `true` | download new chapters right away (otherwise only report) |
| `crawl_notify` | `true` | desktop notification |
| `backup_enabled` | `true` | daily backup |
| `backup_keep` | `7` | number of backups kept (1–60) |
| `lan_enabled` | `false` | read access on the home network |
| `lan_port` | `7342` | port for it (1024–65535) |
| `lan_https` | `false` | encrypted home network access (self-signed certificate) |
| `lan_sync` | `true` | home network accepts reading progress (reader + KOReader sync) |
| `reader_remote_images` | `"click"` | images from other servers in the reader: `click` (on click only) \| `allow` |

## Extension

### Components

- **background.js**: the only place holding the server token. In Firefox a persistent background page; in Chrome
  a service worker (see *Firefox and Chrome* below). Runs the queue, the crawler and all
  page fetches, and distributes live state.
- **content.js** + **button-ui.js** on AO3/FF.net: the button. On story pages it reads “Save / Update /
  Saved”, on author and series pages “All stories by … / Download whole series”. On other pages it only
  appears while downloads are running.
- **pair.js** on `127.0.0.1`/`localhost`: recognizes the library (`<meta name="fs-app" content="fanshelf">`),
  hands server URL and token to the background script, and is the bridge to the app. A first connection is
  accepted automatically; a different server or token is held as `pendingPair` until confirmed in the popup.

### Firefox and Chrome

One codebase. Firefox loads the sources directly with `manifest.json` (Manifest V2, persistent background page,
signed via AMO). `scripts/build-chrome.js` builds `dist/chrome` for Chrome/Edge/Brave/Vivaldi/Opera:

- **Manifest V3, generated** from `manifest.json` (same version, scripts and matches): `action`,
  `host_permissions`, PNG icons, `background.service_worker = background-sw.js`.
- **`background-sw.js`** runs `importScripts("vendor/dom.js", <the background scripts from manifest.json>)` –
  classic scripts in one global scope, exactly as on Firefox's background page.
- **`vendor/dom.js`**: linkedom's `DOMParser`, bundled with esbuild into an IIFE that sets `globalThis.DOMParser`.
  `lib/parsers.js` only needs `DOMParser.parseFromString` + `querySelector*`/`textContent`/attributes; the parser
  tests run with both jsdom and linkedom. (Alternative considered: an offscreen document – rejected, because
  every parse would become a message round trip.)
- **`lib/compat.js`** (first script everywhere): `browser = chrome` if missing; `FanshelfMsg.listen/send/sendTab`
  (below); `FanshelfEnv.isServiceWorker`.
- **Service worker lifetime:** Chrome may stop the worker after ~30 s without events and start it again for the
  next event. Therefore: all listeners are registered synchronously at the start; `configReady` (server, token,
  language, crawler state from `storage.local`) is awaited by message, alarm and notification handlers; the
  `crawl` alarm is only created when `alarms.get` finds none (re-creating would postpone it); the queue is
  persisted and resumes in `queue.load()`; while the queue, the crawler or a Discover search is busy, a
  `runtime.getPlatformInfo()` every 20 s keeps the worker alive. In-memory state that may be lost on a restart
  is only convenience (the Cloudflare tab registry, throttling timers).

### Page fetching (`proxyFetch`)

The background script sends `{type:"proxyFetch", url}` to an open tab of the same site (active tab first). The
content script fetches the page with the tab's cookies and returns `{status, body, retryAfter}`. If there is
no matching tab, the background script fetches itself. Content scripts only fetch URLs of their own origin.

### Download queue (`lib/queue.js`)

```
queued ──► running ──► done
   ▲          │   └──► skipped   (already current / crosspost linked)
   │          └──────► error ──── retry ──┐
   └──────────────────────────────────────┘
```

- **One lane per site:** AO3 and FF.net run in parallel (`lane(site)`), within a lane strictly sequential with a
  2–4 s pause between jobs. `position` in the snapshot counts per site; the snapshot also has
  `lanes: {ao3: {queued, running}, ffnet: {…}}`. `onIdle` fires once both lanes are empty.
- **Crossposts across lanes:** right before saving, a lookup with title/author runs; if there is a strong match
  from the other site, the story is sent with `merge_into` (the server keeps the longer version).
- Duplicate jobs (same site + ID, still active) are ignored.
- State is saved to `storage.local` 400 ms after the last change. A job running at shutdown restarts as
  “queued” next time.
- The last 40 finished jobs are kept.
- Before downloading, `skipReason` checks whether the story is already current or exists as a crosspost. A
  crosspost is then only linked.
- Every change goes out throttled (at most every 150 ms, always the latest state) to popup, AO3/FF.net tabs
  and library.
- When the queue runs empty, a summary notification is shown for bulk downloads and crawler updates.
- **Cloudflare:** if a download throws `FetchError("cloudflare")`, the queue calls `recover(site, url)` (see
  below) and restarts the download afterwards, up to 2 times per job. FF.net resumes at the first missing
  chapter with the same `state`. Progress meanwhile:
  `{step: "cloudflare", phase: "auto" | "user", attempt, max, n, total}`.

### Cloudflare recovery (`lib/cfrecover.js`)

Cloudflare is not bypassed. What happens is what you'd do by hand: the page is loaded in a real tab, Firefox
solves the check, and the clearance cookie then applies to all fetches.

1. The blocked URL is opened in **its own background tab** (`active: false`). The user's open tabs are never
   reloaded.
2. Every 2 s it checks: has the tab finished loading, and does the title no longer show a challenge page
   (“Just a moment…”)? Then a real fetch through this tab follows (`proxyFetch`); 200 without challenge = done.
3. After 45 s without success: notification `fs-cf-<tabId>`. A click brings tab and window to the front
   (`focus`). The total wait is up to 45 s + 5 min.
4. The tab is closed unless the user brought it to the front and is looking at it.

Concurrent requests for the same site share one recovery. The crawler calls `recover(…, {interactive: false})`:
no asking, gives up after 45 s.

### Crawler (`lib/crawler.js`)

An alarm every 5 minutes calls `crawler.run()`. Automatic runs wait until the queue is empty; **Check now** in
the popup always runs.

1. `GET /api/crawl/queue?limit=40` – the server returns what is due.
2. Each story is fetched (4–8 s pause in between) and reported via `POST …/checked`, with the public numbers
   (`stats`). For AO3, outdated series pages are loaded along with it.
3. New chapters go into the queue (or are only reported if `crawl_auto_download` is off).
4. On Cloudflare there is first one silent recovery attempt per site and run (see “Cloudflare recovery”
   above); if it works, the story is checked again right away. Otherwise – and on rate limits – the site is
   paused for 30 minutes. The story then doesn't count as checked and is included in the next run. Other
   errors (404, login required …) are recorded on the server (`check_error`, ⚠ on the card).
5. One due saved search (`GET /api/searches/due?limit=1`) is loaded like on the Discover page (non-interactive
   Cloudflare recovery) and handed to `POST /api/discover/filter` with `context: "check"`; new hits → a
   notification `fs-search-<id>-…` that opens `/discover?search=<id>`. Skipped while its site is paused.
6. Reception: one story whose comments were asked for (`GET /api/reception/queue?limit=1`) – `loadComments`
   loads them page by page (AO3: `/comments/show_comments?work_id=…&page=…` with `X-Requested-With`, the light
   JavaScript answer AO3's own script gets; if that fails the work page with `show_comments=true&view_full_work=true`;
   FF.net: `/r/<sid>/0/<page>/`; at most `reception_max_pages`, 2.5–4 s apart) and sends them to `POST …/comments`.
   Rate limit/Cloudflare pause the site; other errors are reported (`{error}`). The reader triggers the same
   directly through the message `comments`.
7. `POST /api/crawl/report` and a notification if needed.

### Messages to the background script

`FanshelfMsg.send({type, …})` → Promise with the reply (`MESSAGES` in `background.js`).

All `runtime.onMessage` listeners are registered through `FanshelfMsg.listen(handler)`: the handler returns a
value, a Promise or `undefined` (= not for me); the listener answers through `sendResponse` and returns `true` –
the only form Chrome understands (returning a Promise works in Firefox only). A thrown error or rejected Promise
becomes `{__fanshelfError: "message"}`, which `FanshelfMsg.send` / `sendTab` throw again on the sender's side.

| type | Sender | Reply |
|---|---|---|
| `pair` | pair.js (only from 127.0.0.1/localhost) | `true`/`false` |
| `status` | content.js, app | `{connected, lang, server, version, serverVersion, serverOld, minServer}` |
| `lookup` | content.js | like `GET /api/lookup` |
| `alias` | content.js (“Same story”) | like `POST …/alias` |
| `bulkLookup` | content.js (author/series page) | like `POST /api/lookup/bulk` |
| `enqueue` | content.js, app | `{added, state}` |
| `queueState` | content.js, app | snapshot `{jobs, queued, running}` |
| `queueRemove` / `queueRetry` | content.js, app | `true` |
| `queueClear` / `queueCancel` | content.js, app | `true` |
| `authorWorks` | app (author profile) | `{items, errors}`; `items` as below; progress via `scanProgress` |
| `importSource` | app (Import) | `{source, user, items}` or `{items: [], error: "login"\|…}`; sources `ao3-history, ao3-later, ffn-favorites, ffn-follows` |
| `discover` also accepts AO3's search pages (`/works/search?…`; the library's web search, `web/online-search.js`: spec `{site: "ao3", mode: "search", query}` + FF.net `{mode: "search", keywords}`) | | |
| `preview` | app (reader) | `{site, sid, index}` → the server's preview state; AO3: the whole work, FF.net: the page of chapter `index` (0-based); one request at a time per site, FF.net ≥ 1.5 s apart; errors as their kind (`login`, `not_found`, `cloudflare`, …) |
| `discover` | app (Discover), crawler | `{requests: [{url, pages}]}` (older form `{urls, pages}`) → `{items (with seeds = request indexes), errors}`; only AO3 tag/search pages, FF.net fandom lists and FF.net's search, 1–5 pages |
| `ffnFandom` | app (Discover) | `{sid}` → `{name, url}` – the fandom page of a saved FF.net story (breadcrumb) |
| `ffnFilters` | app (Discover) | `{url}` → `{url, name, category_id, fields: {srt, t, g1, …: [{value, label}]}, characters, worlds, pairing}` |
| `ao3Autocomplete` | app (Discover) | `{kind: tag\|fandom\|character\|relationship\|freeform, term}` → `["name", …]` (AO3's `/autocomplete/<kind>.json`) |
| `popup` | popup | connection, settings, crawler status, queue |
| `crawlNow` | popup | `true` |
| `pairConfirm` | popup only (no web page tab) | `{accept}` → accept/decline the new connection |

**Work lists** (`authorWorks`, author/series download): an entry is
`{site, sid, title, author, fandoms, chapters, preview}`, and `preview` is
`{rating, categories, warnings, relationships, characters, genres, summary: [paragraphs], words, complete, updated, language}`
plus `kudos, hits` (AO3 lists) or `favs, follows` (FF.net lists).
Everything is plain text. On FF.net, `relationships` come from groups in square brackets
(“[Harry P., Hermione G.] Ron W.”); on AO3 the freeform tags form the `genres`.

### Messages from the background script

| type | to | Content |
|---|---|---|
| `queue` | popup, AO3/FF.net tabs, library | `{state}` (snapshot) |
| `lang` | popup, tabs | `{lang}` – switch language immediately |
| `scanProgress` | requesting library tab | `{key, site, page, pages, found}` |
| `proxyFetch` | one AO3/FF.net tab | `{url}` → `{status, body, retryAfter}` |

### Bridge app ↔ extension (`pair.js` ↔ `web/bridge.js`)

The library has no access to `browser.*`. `bridge.js` (global `Ext`) and `pair.js` talk via
`window.postMessage`:

- Messages are **JSON strings** (not objects). Firefox doesn't reliably pass objects between page and content
  script.
- Both sides check `ev.source === window`, `ev.origin === location.origin` and the `source` field
  (`"fanshelf-app"` or `"fanshelf-ext"`).
- App → extension: `{source:"fanshelf-app", id, msg}`. `pair.js` only forwards commands from the allow-list:
  `queueState, enqueue, queueRemove, queueRetry, queueClear, queueCancel, authorWorks, importSource, discover,
  status, ffnFandom, ffnFilters, ao3Autocomplete`.
- Reply: `{source:"fanshelf-ext", reply:id, res | error}`. `Ext.call` aborts after a timeout (default 15 s,
  author scan 15 min).
- Push: `{source:"fanshelf-ext", push:"queue"|"lang"|"scanProgress"|"ready", data}` → `Ext.on(type, fn)`.

### Version check

The background script knows `MIN_SERVER`. If the server is older, the button shows “Fanshelf server
outdated” with the version and a hint to run `install.sh`. A click checks again.

## Interface (`web/`)

No framework, no build step. Script order in `library.html`:

`i18n.js` → `common.js` (global `FS`) → `authors.js` (global `Authors`) → `bridge.js` (global `Ext`) →
`panel-series.js`, `preview-card.js`, `panel-author.js`, `queue-popover.js` → `library.js` (creates the panels
with a shared context `ctx`). Other pages load only what they need.

- **Look (`early.js`, `designs.css`, `FS.lookPicker`):** three attributes on `<html>` – `data-theme`
  (light/sepia/dark), `data-design` (classic/arcane/starlight) and `data-effects` (on/off), stored in
  `localStorage` (`fs-theme`, `fs-design`, `fs-effects`). `early.js` sets them in `<head>` before the first paint
  (the CSP forbids inline scripts); `common.js` owns them afterwards and fires `fs-look` on changes. `app.css` is
  the classic design and reads design tokens (`--font-ui`, `--font-display`, `--font-prose`, `--font-prose-sans`,
  `--on-accent`); `designs.css` redefines those plus the palette for each design × theme and adds ornaments.
  Effects are a fixed, click-through `<div class="fx">` (16 `<i>` + a streak) at `z-index: -1`, built by
  `common.js` only for non-classic designs with effects on; the animations use transform/opacity only. The
  reader tags the first real paragraph of a chapter `p.opening` for initials. Fonts are in `web/fonts/` (the
  static route allows exactly that one subfolder).
- **i18n.js:** strings (de/en); `t(key, vars)`, `applyI18n(root)`. The server inserts the language into the
  page, so switching language reloads the page.
- **authors.js:** derives authors from the stories. AO3 pseuds are mapped to the account, co-authors counted
  individually, the same name on both sites becomes one profile. Plus numbers and the comparison with online
  work lists (`Authors.compare` → `have/missing/updates`).
- **library.js:** state, filters, cards, settings, loading. The tag filter from the author profile applies only
  while the same author is filtered.
- **panel-author.js:** author profile with numbers, frequent tags (`Authors.topTags`) and the online work list
  as preview cards. The work list is cached per author in `localStorage` (`fs-author-scans`).
- **stats.js** (`/stats`): loads `/api/stories`, `/api/series`, `/api/stats` and `/api/crawl/status` and
  computes everything else itself. Distributions and rankings are horizontal bars in the accent color (one
  series → one color, value always as text), the timeline uses columns; details via tooltip.
  “Favorites” are weighted (`Authors.weight`): base 1, read +2, reading +1, favorite +3, dropped −0.5, own
  rating 5★ +3 … 1★ −3.
  `words_read` is computed by the server: read stories completely, started ones up to the reading position
  (proportionally within the current chapter).
- **reader.js:** two views – one chapter per page, or **whole story** (`prefs.mode = "scroll"`, toggle 📜):
  `section.chap` per chapter with a divider, appended/prepended on demand by `grow()` (when within 1.5 screens of
  either end; on prepend the scroll offset is corrected by the height difference, `overflow-anchor: none`). The
  current chapter and position come from the window's top edge (`scrollPos()`); progress, bookmarks, chapter
  list and URL follow it. Chapters are loaded individually and cached. Progress goes to the server
  700 ms after the last scroll. “Continue where it's new”: `seen_chapters` before opening < `chapter_count` →
  notice, marking in the table of contents and, if you were at the end of what was known, a jump to the first
  new chapter. Bookmarks in the 🔖 panel (key B); selected text is captured as a quote when the panel opens.
  `?ch=N&q=…` highlights search terms (text nodes only) and jumps there.
- **preview-card.js:** preview card of an online work (author profile, Discover); `interactive` renders pairing/character/tag chips as buttons with `data-kind`/`data-value`.
- **panel-author.js** also asks `/api/discover/filter` (`context: "author"`) and folds excluded missing works away.
- **import.js** (`/import`): load list via the extension → match (`/api/lookup/bulk`) → apply
  (`/api/import/apply`) → optionally queue missing ones.
- **discover.js** (`/discover`): tabs quick start / AO3 search / FF.net / saved searches / exclusions. Quick
  start = exact AO3 tags (pairings, freeform tags, fandoms) of your AO3 stories, weighted with `Authors.weight`.
  Every search: specs → `/api/discover/plan` → `Ext.call discover` → `/api/discover/filter` → cards
  (`PreviewCard` with `interactive` chips: click → “always exclude”/pairing rule; ✕ = not interested); hidden
  ones with their reason in a `<details>`. `chipInput` collects tags (library + `ao3Autocomplete`). The FF.net
  tab resolves the fandom address (`ffnFandom`), loads FF.net's filters (`ffnFilters`) and builds the form from
  them. A changed taste re-filters the loaded list without downloading again. Older extensions (< 4.4, no
  `version` in `status`) get `{urls, pages}` and only AO3 searches.
- **Read-only mode:** `FS.readonly` (home network) → `<html class="readonly">`, `.needs-write` hidden.

### Library performance

- Every card is built once and reused (`WeakMap` story → element). Filtering only reorders existing elements.
  A card is rebuilt only when its data changes (`patch`) or the library is reloaded.
- The search text of each story (`_hay`) is computed once when loading.
- The search is debounced (150 ms).
- `.card { content-visibility: auto }`: cards outside the viewport are not rendered (except a card with an open
  shelf menu).
- On queue pushes the author profile is redrawn only when status or positions change, not on every progress
  step.

## Security

Summary – in detail with attackers and residual risks in `SECURITY.md`.

- The server listens only on `127.0.0.1`. Host-header check against DNS rebinding.
- Writes only with token. The token lives in `config.json` (permissions 0600) and only goes into Fanshelf's own
  pages and into the extension's background script (after pairing).
- No CORS headers. Strict CSP on the pages (`script-src 'self'`, no inline scripts).
- Foreign HTML is sanitized on the server via an allow-list: no scripts, styles with `url()` and the like,
  `javascript:` links or event handlers. Only `fs-*` classes remain.
- The interface builds foreign text with `FS.h` (text nodes). `innerHTML` only for HTML sanitized on the server.
- Pairing only from `http://127.0.0.1|localhost`; changing to a different server/token needs confirmation in the
  popup. The bridge passes only allow-listed commands; `discover` only accepts AO3 tag/search addresses,
  `importSource` only the four fixed sources.
- Home network access: separate server, read-only, only approved routes, Basic Auth with its own read token, no
  write token in the pages (see “OPDS and read access on the home network”). With `lan_sync` the only write is
  reading progress.

## Tests

```bash
# Server (Python)
cd workspace_python/Fanshelf
python3 -m unittest discover -s tests          # Windows: py -m unittest discover -s tests

# Extension + interface (Node, needs jsdom: npm install)
cd workspace_firefox_addons/Fanshelf
npm test        # parsers (jsdom + linkedom), crawler, Cloudflare, end-to-end (real server + background.js + tabs +
                # library + reader), Chrome build (service worker without DOM), authors
npm run lint    # web-ext lint
npm run build:chrome   # dist/chrome
```

The end-to-end tests (`tests/harness.js`) start a real Fanshelf server with a temporary data folder, load
`background.js` and any number of “tabs” with `content.js` as well as the library pages in jsdom (scripts are
taken from each page's HTML), and simulate AO3/FF.net with test pages. Its message mock follows Chrome's rules
(answers only through `sendResponse`), so code that would only work in Firefox fails there.
`tests/test_chrome.js` builds `dist/chrome`, checks the generated manifest and runs `background-sw.js` in a
`vm` context with only what a service worker has (no `document`/`window`/`Buffer`, `chrome.*` with Promises):
pairing, error markers, a download parsed with linkedom and a Discover list against a real server. The harness finds the server folder via
`FANSHELF_SERVER` or the path relative to the repo.

## Measuring performance

```bash
python3 tools/bench.py --stories 2000
```

Measured with 2,000 stories, 3.0.0 vs. 2.7.0:

| Server | 2.7.0 | 3.0.0 |
|---|---:|---:|
| Save story (new) | 1.51 ms | 0.24 ms |
| Save story (update) | 2.95 ms | 0.07 ms |
| Read story (no series) | 2.00 ms | 0.03 ms |
| Read story (with series) | 2.03 ms | 0.51 ms |
| Lookup without match (crosspost search) | 12.1 ms | 3.5 ms |
| Bulk lookup (500) | 2.0 ms | 1.6 ms |
| List of all stories | 16.7 ms | 18.1 ms |

| Library in the browser | 2.7.0 | 3.0.0 |
|---|---:|---:|
| Load (2,000 cards) | 1138 ms | 353 ms |
| Type 6 characters into the search | 5986 ms | 396 ms |
| Set author filter | 142 ms | 100 ms |
| Clear filter | 1785 ms | 102 ms |

Since 4.0 (shelves, ratings, more card content) loading takes about 490 ms and typing about 530 ms for 2,000
stories.

