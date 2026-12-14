# Changelog

Server (`workspace_python/Fanshelf`) and extension (`workspace_firefox_addons/Fanshelf`) have their own version
numbers; where possible they are kept in step (server 4.9.5, extension 4.7.2).

## 4.9.5 (server) / 4.7.2 (extension) – Delete whole filters, one fandom of an author, stop/exclude/empty the queue

- **Only one fandom of an author:** on AO3 and FF.net author pages a **Fandom** choice appears under the button
  after the scan when the author writes in several fandoms (“Harry Potter (12)”, “Naruto (3)” …) – only those
  stories are queued. AO3 name variants (“Harry Potter - J. K. Rowling”, “Harry Potter (Movies)”) count as one;
  crossovers count for each of their fandoms. The choice is remembered for the next author.

- **Delete all filtered stories at once:** as soon as a filter or search narrows the library (an author, a fandom,
  a pairing, a shelf …), **🗑 Delete all N** appears next to the count. The dialog shows what goes (with a
  warning about favorites and 4–5-star stories); from 20 stories on you type the number to confirm. With a fandom
  filter it can also hide the fandom in Discover from now on. Never offered for the unfiltered library.

- **Stop a running download** (■) – in the queue on AO3/FF.net and in Fanshelf. Before, only waiting ones could
  be removed.
- **Exclude a story** (⊘): stops and removes it, and it is never queued again – neither by a click nor by the
  crawler – until you allow it again under **Excluded** in Fanshelf's queue (survives Firefox restarts).
- **Empty queue:** stops every running download and discards everything waiting.
- **Fixed: links from “To fetch later” loaded again and again** although the story was already saved from the
  other site (AO3 ↔ FF.net). Linking a crosspost now takes the link off the list, the list drops entries that are
  in the library anyway, and the extension removes skipped, stopped, excluded or emptied ones too.
- **No more endless loops:** a download without any progress for 5 minutes is given up ("stuck"), and the
  crawler stops re-queueing a story that failed 3 times in a row (a manual click still tries again).

## 4.9.4 (server) – Pairings

- **Filter by pairing:** a new **Pairings** select in the library filters lists every pairing with how many stories
  have it, the most frequent first. The filter shows as a chip, and the address (`/?pair=…`) can be bookmarked.
- **Pairings on the cards:** every card lists its pairings as links (♥ Harry Potter/Hermione Granger); a click filters
  the library by it. They no longer repeat in the grey tag line.
- **FF.net and AO3 together:** FF.net's short names are expanded to the full AO3 names of the library
  (“Harry P./Hermione G.” → “Harry Potter/Hermione Granger”, also “N. Tonks”, “Natasha Romanov (Marvel)”); if
  several full names fit, the one that clearly dominates wins. With your library the top pairing went from 120 to
  198 stories.
- **Statistics:** the pairings link to the library filter, and **Show all … pairings** folds out the complete list.

## 4.9.3 (server)

- **Dates on every card:** when the story was first posted and when it was last updated on AO3/FF.net, with how long
  ago – in days, from one year on in years and months (“Letztes Update 21.09.2026 (vor 75 Tagen)”, “vor 2 Jahren und
  3 Monaten”). Finished stories say when they were finished instead (“beendet am 20.05.2022 …”). The reader's
  details show the same.
- **Two new sort orders:** *Last update (per site)* and *Published (newest first)*. The old “Recently updated” sort
  (time of the download) is now called *Recently downloaded*.
- **Statistics:** ongoing stories grouped by the age of their last update, and the five that have been quiet the
  longest; the oldest stories show their age.

## 4.9.2 (server)

- **Reader: Extra wide** as a fourth width (**Aa → Width**) – up to three times Normal, for big screens.

## 4.9.1 (server) / 4.7.1 (extension)

- **A password set with `--set-password` works at once:** the running server reads it from `config.json` on each
  login instead of only at startup (with Docker, `docker compose exec … --set-password` runs in a second process).
- **Connecting to a server works in Firefox:** the access is now asked for the address without the port
  (`http://192.168.2.42/*`) – Firefox ignored the permission with port, so the check failed with
  “No Fanshelf answers at this address” (*CORS Missing Allow Origin*).

## 4.9.0 (server) / 4.7.0 (extension) – Home server, phones

- **Network mode for a home server:** `--host 0.0.0.0` (or `FANSHELF_HOST`) – open `http://<server-ip>:7341` on
  any device and log in (password via `--set-password` or `FANSHELF_PASSWORD`, stored as a PBKDF2 hash; sessions
  for 180 days; 8 failed attempts per 10 minutes → blocked). Only private networks and VPNs (incl. Tailscale)
  are answered. Docker files in `docker/`. No browser is needed on the server.
- **Extension: Connect to a server …** in the popup – enter the address, allow access, the extension pairs with
  that server only. **Fanshelf on this computer** goes back. The crawler takes turns between several computers
  (one at a time for 15 minutes); **Settings → Server & devices** lists the connected browsers.
- **Fetch later:** from a phone (or anywhere without the extension) paste a story link into the search or use
  `/add` (bookmarklet, iOS shortcut); the next PC/Mac with the extension downloads it. A **To fetch later** row
  in the library shows what is waiting and why something failed. A preview that can't load offers it too.
- **Phones:** home-screen app (web manifest, icons, safe areas for notch and home bar); popovers and the reader's
  **Aa** panel fit the screen; chapter footer with big buttons. **Reader gestures:** swipe sideways for the
  next/previous chapter, tap the screen edge to turn a page (**Aa → Swipe & tap**).

## 4.8.0 (server) – Tidier library, refactoring

- **Library filters fold away:** a **Filter** button (with the number of active filters) opens the panel with all
  selects; active filters show as chips next to it (✕ removes one), “Reset all filters” in the panel, the panel
  remembers open/closed. Sorting and the counter stay in the row. When nothing matches, the list says so with
  “Show everything” (and, with search text, that Enter also searches AO3/FF.net).
- **Leaner top bar:** Design and Settings are icons; the extension state is a small dot next to the logo
  (hover: crawler state) – the status line only appears when the extension is not connected. On phones the search
  gets its own row and the bar no longer overflows.
- **Reader:** above chapter 1 only title, author, summary and one line of key facts; the full table under
  **Details** (remembered).
- **Refactoring:** `fanshelf.py` only starts things now – `core/http_api.py` (routes, `Handler`),
  `core/lan_server.py` (home network), `core/runtime.py` (config, server class, auto-reload/supervisor).
  Shared web helpers in `bridge.js`: `Ext.whenReady`, `Ext.version`, `Ext.atLeast`, `Ext.item`, `Ext.storyRef`;
  `PreviewCard.downloadButton` – each was written 2–4 times before.
- An extension too old to report its version (< 4.4) now gets the update notice too.

## 4.7.0 (server) / 4.6.0 (extension) – Search online, read before saving

- **The library's search also searches the web:** type as usual (only the library is filtered); Enter or the
  offered line “Search … on AO3 and FF.net too” asks both sites at once (AO3's search box: title, author, tags,
  summary; FF.net's keyword search). The stories you don't have yet appear above your own – interleaved by each
  site's ranking, exclusions folded away, “More results” – a click on the title reads it in Fanshelf, Download saves it. A pasted story link
  or `ao3:123` / `ffn:123` opens it in the reader. Nothing is sent while typing. Spec
  `{site: "ao3", mode: "search", query}`; the extension accepts `/works/search` (`web/online-search.js`).
- **Notice about new versions:** once a day the server asks GitHub for the latest release (setting
  `update_check`, on by default; the library explains it once with “Got it” / “Switch off”). A newer version shows
  a notice with “What's new” and how to update (`git pull` or download), per version dismissable; a newer
  extension is announced too. Settings → Privacy: on/off and “Check now”. CI creates a GitHub release for every
  new server version after all tests passed (notes from this changelog, Chrome zip attached).
- **Read before saving:** the title of a suggestion in Discover, of a web search result and of an author's work
  under “Available online” opens the story in Fanshelf's reader (new tab) without saving it – no longer the page
  on AO3/FF.net. Chapters are loaded when needed (AO3: the whole work at once, FF.net
  chapter by chapter, the next one in advance) and kept temporarily on the server.
- **Save to Fanshelf** in the reader: normal download through the queue, then the reader continues in the saved
  story at the same place. FF.net chapters already read are taken over instead of being loaded again.
- Library row **Read, not saved**: continue, save or forget; previews nobody opened for 14 days are removed.
- Server: tables `preview_stories`/`preview_chapters`, `/api/previews…`, `core/db_preview.py`; `upsert_story`
  takes the preview's reading position over. Extension: message `preview`, queue option `seed`.
- Preview cards: header as a flex row (room for the read link).
- Tests: preview API and clean-up, AO3 free-text search spec (Python); end-to-end flow for FF.net and AO3
  (reader, library row, saving) and for the web search from the library.
- Discover: the status line no longer shows a stray “null”.
- A click on the **Fanshelf logo** removes every filter and the search in the library (the sort order stays); on
  the other pages the logo opens the library that way (`/?reset=1`).

## 4.6.1 (server) / 4.5.0 (extension) – Chrome

- **The extension now also runs in Chrome** – and in Edge, Brave, Vivaldi and Opera – from the same code as the
  Firefox version. `npm run build:chrome` makes `dist/chrome` (Manifest V3), loaded via `chrome://extensions` →
  *Developer mode* → *Load unpacked*; `npm run pack:chrome` also writes a zip. Firefox is unchanged (Manifest V2,
  signed as before).
- In Chrome the background part is a service worker: it parses pages with a bundled DOMParser (linkedom),
  loads its configuration on every start, keeps itself awake while downloads, crawler checks or Discover searches
  run, and continues the queue after Chrome restarted it. The crawler alarm survives restarts without being
  postponed.
- `lib/compat.js`: `browser` → `chrome` fallback and messaging that works in both browsers (answers through
  `sendResponse`; errors reach the sender as real errors). PNG icons for Chrome, rendered from `icon.svg`.
- Interface texts and documentation no longer say “Firefox only” (README, User Guide section 4.4, architecture).
- Tests: parser tests also run with linkedom; the e2e message mock now follows Chrome's rules; new
  `test_chrome.js` builds the Chrome version and runs its service worker without a DOM against a real server;
  CI builds the Chrome zip and keeps it as an artifact.

## 4.6.0 (server) / 4.4.0 (extension) – Discover your way

- **Exclusions (taste profile)** that apply to every suggestion list: AO3 categories (e.g. M/M = no slash;
  on FF.net recognized by words like “slash”/“yaoi” in the summary, “no slash” doesn't count), ratings,
  warnings, tags, characters, fandoms, keywords, languages, minimum length, abandoned works in progress.
- **Pairing rules with main and side pairing:** *never*, *not as main pairing* or *not as side pairing*; order
  doesn't matter, AO3 and FF.net names match (“Harry P.” = “Harry Potter”), `*` = anyone else. Main pairing =
  the first listed (or the first 2–3).
- On AO3 the exclusions go straight into the search address (AO3's “Other tags to exclude”), so every page
  brings more fitting works; everything is checked again by Fanshelf.
- **AO3 search:** several tags that must all occur, extra exclusions, “main pairing must be”, status,
  crossovers, words from/to, minimum kudos, language, updated within, sort, up to 5 pages, search term;
  suggestions from the library and AO3's autocomplete.
- **FF.net:** browse a fandom with FF.net's own filters (genres in/out, up to four characters, *as a pairing*,
  characters/pairing out, rating, length, status, world, time range) or FF.net's keyword search; plus rules
  Fanshelf checks itself (main pairing from the [brackets], keywords, length, complete only).
- **Saved searches:** name, run, edit, delete; optionally checked by the crawler (daily/weekly/monthly) with a
  notification for new stories; new hits marked **NEW**.
- **Right from the results:** click a pairing/tag/character chip to exclude it (pairings: never/main/side), ✕ =
  *not interested*; hidden works with their reason under “N hidden”.
- The author profile's “Available online” folds excluded works away (can be switched off).
- Preview cards show AO3 categories and kudos / FF.net favs.
- Extension: FF.net fandom and search lists (`parseFfnList`, `collectFfnList`), FF.net filter form
  (`parseFfnFilters`), story fandom (`ffnStoryFandom`), AO3 autocomplete, `discover` with `requests` and up to
  5 pages (also FF.net), Cloudflare recovery for Discover, saved-search checks in the crawler; `status` reports
  the extension version.
- Tests: taste logic (names, main/side pairings, exclusions, URLs), Discover API, FF.net parsers, crawler check
  of saved searches, end-to-end Discover flow; the e2e helper `until` now awaits async checks.

## 4.5.0 – Windows

- **Runs on Windows 10/11.** `windows\install.bat` puts Fanshelf into the Startup folder (no admin rights,
  started with `pythonw.exe`, so no console window), starts it, checks the version and opens the library;
  `windows\uninstall.bat` removes the autostart. The library is kept in `%LOCALAPPDATA%\Fanshelf`.
- **Auto-reload on Windows:** a small supervisor process watches the code and restarts the server in a child
  process (Windows has no `exec`). If the supervisor is closed or killed, the child stops by itself, so no
  orphaned server keeps the port.
- **No console needed:** without stdout/stderr (pythonw) the log goes to `fanshelf.log` in the data folder
  (rotated at 2 MB). Characters a console can't show are escaped instead of breaking the request.
- The port is claimed exclusively on Windows (no second Fanshelf can silently share it).
- HTTPS for the home network finds the `openssl` that comes with Git for Windows; clearer message if missing.
- The home network addresses are found without waiting on a slow host-name lookup (macOS/mDNS could make
  the settings hang for seconds); they are cached for a minute.
- Starting the server no longer does a reverse DNS lookup of its own address (could delay the start by
  seconds on macOS).
- Tests run on Linux, Windows and macOS (GitHub Actions), including a real run of `install.ps1`. The
  extension's `npm test` no longer needs a Unix shell (`tests/run_all.js`; `FANSHELF_PYTHON` picks the Python
  command).

## 4.4.0 – Designs

- **Three designs to choose from:** *Classic* (as before), *Arcane* (magical / medieval) and *Starlight* (night
  sky). Each has a light, sepia and dark theme. Pick them under **Design** in the library or statistics toolbar
  or in the reader's **Aa** menu.
- **Arcane:** parchment grain, gold double frames with corner flourishes, wax-seal buttons, Cinzel / EB
  Garamond, illuminated initials at the start of each chapter, ornamental scene breaks and chapter dividers,
  rising golden motes / embers and a candle glow.
- **Starlight:** star field with a constellation, aurora gradients, gradient-edged cards, pill buttons, Outfit,
  glowing initials; drifting aurora, twinkling stars and shooting stars (dawn and dusk: floating lights).
- **Effects** run on the compositor (transform / opacity only), are calmer in the reader, can be switched off
  and respect "reduce motion".
- Design, theme and effects are applied before the first paint (`early.js`), so pages no longer flash the light
  theme while loading.
- Fonts are bundled (`web/fonts/`, SIL OFL 1.1); the server serves `/static/fonts/*.woff2`.
- app.css uses design tokens (`--font-ui`, `--font-display`, `--font-prose`, `--on-accent`) that `designs.css`
  overrides.

## 4.3.0 – Cleanup: English code, optimizations

### Code
- **All code is English now:** comments, docstrings, error messages, log output, test messages and the few
  German identifiers (server, interface, extension, tests, `install.sh`). The interface itself stays
  English/German as before.
- **Error codes instead of server texts in the interface:** errors you can run into (shelf name taken, chapter
  not found, search term too short …) carry a code; the interface shows its own translated message, so it
  stays in your interface language.
- Smaller cleanups: shared validation helpers for settings, precompiled regular expressions, one
  `FS.api` path for saving reading progress (now with `keepalive`), a `_param` helper for query parameters.

### Faster
- **Backups no longer block the server:** the daily backup reads through its own connection (consistent WAL
  snapshot) instead of holding the library lock for the whole copy.
- **Settings are cached** in memory instead of being read from the database on almost every request.
- **gzip for large responses:** the library list, pages and scripts are compressed when the browser accepts
  it – mainly for phones and e-readers on the home network.
- **Lighter progress animation in the extension:** the moving stripes are shifted as a layer instead of being
  repainted every frame.

### Other
- Default chapter titles of stories without titles follow the interface language ("Chapter 3" / "Kapitel 3").
- The extension's test script finds the server tests via `FANSHELF_SERVER` (falls back to the usual path).
- The safety copy before the one-time fandom cleanup is now named `*.before-fandom-cleanup.bak`.
- `install.sh` output is English.
- New tests: gzip, error codes, settings cache, backup while the lock is held, plain-text extraction.
- Server and extension 4.3.0 (re-sign the extension).

## 4.2.0 – Sync reading progress across devices, parallel downloads, endless scroll

- **Reader: “Whole story” view.** The 📜 button (or **Aa** → **View**) switches between one chapter per page and
  the whole story as one long page with visible chapter dividers (*Chapter N of M* + title). Chapters load while
  scrolling in both directions; the reading position stays put. Progress, bookmarks, chapter list and address
  follow the chapter you are in; switching views keeps your place. Remembered per browser.

- **AO3 and FF.net download in parallel:** the queue has one lane per site. A slow FF.net download (1.3–1.8 s
  per chapter, Cloudflare) no longer holds up AO3. Within a site it stays one story at a time, so no site gets
  more requests than before. Positions count per site; the header shows e.g. *2 running · 5 waiting*.
- If the same story is saved from both sites at the same time, the second save is linked to the first (longer
  version wins) instead of creating a duplicate.
- Extension 4.2.0 (re-sign needed).

- **KOReader sync server built in:** Fanshelf's home network server speaks KOReader's progress-sync
  protocol. KOReader (Android, e-readers) and apps like Readest, Koodo Reader and Everbound (also iOS) report
  their position; reading **offline** works too – the position is reported once the device is back on your
  network. Login with the home network user and password (`x-auth-key` = MD5, as KOReader sends it).
- **Positions are converted both ways:** KOReader's XPointer (exact chapter, paragraph), EPUB-CFI (chapter) or
  the percentage → Fanshelf chapter + position, and back as XPointer + percentage.
- **Last read wins:** every progress update stores when and on which device. The reader shows
  *Continued on {device} … – you are at chapter N now* with **Back to chapter M (where you were here)**.
- **Phone browser saves progress:** the reader on the home network may now save the reading position (only
  that – everything else stays read-only).
- Reaching the end of a complete story on a device marks it as read.
- **Stable EPUB files:** the same version of a story now produces a byte-identical EPUB (fixed timestamps),
  so devices recognize it. Fanshelf remembers the fingerprints of every EPUB it serves.
- New setting **Sync reading progress** (`lan_sync`, on by default) with server address and last reported
  devices in the settings.
- New: `core/kosync.py`, `core/db_sync.py`, tables `kosync_docs` / `kosync_progress`, columns
  `progress_at` / `progress_device`, route `POST /api/stories/<id>/progress`.
- User guide: new section 16.5.

## Documentation update (no code changes)

- All documentation translated to English: both READMEs, this changelog, `docs/ARCHITECTURE.md`,
  `docs/SECURITY.md`, `docs/DISTRIBUTION.md`.
- New: **[`docs/USER_GUIDE.md`](docs/USER_GUIDE.md)** – a detailed user guide from installation to
  troubleshooting.

## 4.1.0 – Security

- **Home network: private networks only.** The read access (port 7342) only answers requests from private
  networks (192.168.x, 10.x, 172.16–31.x, fd00::/8, link-local). Public addresses and carrier-grade NAT get
  403 – e.g. on café Wi-Fi.
- **Optional HTTPS on the home network:** self-signed certificate (ECDSA, via `openssl`, 10 years), TLS ≥ 1.2.
  The fingerprint is shown in the settings for comparison.
- **File permissions:** the data folder belongs to you alone (700), and so does every file in it (600:
  database, backups, key). New files are created private (`umask 077`).
- **Remote images only on click:** the reader loads images from other servers only after a click, so image
  hosts can't see when you read. Change it under Settings → Privacy.
- **Extension: confirmation for a new server.** The first connection happens automatically; switching to a
  different server or token requires confirmation in the popup. A web page cannot confirm on your behalf.
- **Hardened service:** `install.sh` sets systemd options (`NoNewPrivileges`, system-call filter,
  `MemoryDenyWriteExecute`, `UMask=0077` …). Disable with `FANSHELF_HARDEN=0 ./install.sh`.
- `Cross-Origin-Resource-Policy: same-origin` on all responses.
- New: `docs/SECURITY.md` (what protects against what, residual risks) and `docs/DISTRIBUTION.md` (path to a
  public release). Test data without real names.

## 4.0.0 – Reading, organizing, importing, discovering

### Reading and progress
- **Continue where it's new:** the reader detects chapters added since your last visit, marks them in the
  table of contents and offers to jump there. If you had reached the end of what was there, it continues
  automatically.
- **Bookmarks with note and quote:** 🔖 panel in the reader (key B). Selected text is saved as a quote.
- **Import your own lists** (`/import`): AO3 history (reading state and “last opened”), AO3 “Marked for
  Later” (shelf), FF.net favorites (favorite), FF.net follows (shelf). Missing stories can be queued right
  away; the reading state is never downgraded.

### Organizing
- **Your own shelves:** a story can be on several shelves. Filter, management dialog and a shelf menu on every
  card.
- **Your own rating (1–5 ★) and note** per story, with filter and sorting. The rating feeds into “favorites”
  and suggestions. The favorite button is now a heart.
- **Full-text search** in all chapters (**In text** switch) via SQLite FTS5, with a snippet around the match.
  A click opens the reader at that spot. For existing libraries the index is built in the background on the
  first start.

### Reading on the go
- **OPDS catalog** (`/opds`) for KOReader, Moon+ Reader and co.: lists, shelves, fandoms, search, EPUB download.
- **Read access on the home network** (settings): a separate server on port 7342, read-only, password-protected.
  The normal server stays reachable from this computer only.

### Safety and maintenance
- **Automatic backups:** daily `backups/library-YYYY-MM-DD.db`, the last 7 are kept (adjustable), plus
  **Back up now**.
- **Deleted-online watch:** stories deleted online get a badge (“only you have it”) and a filter; the crawler
  checks them only weekly.

### Discover
- **Suggestions that match your taste** (`/discover`): starting points from your favorite pairings, tags and
  fandoms; AO3 tag pages with filters (complete, minimum length, sort order). Stories you already have are
  left out; every card shows a preview.

### Statistics
- New: average own rating, shelves · bookmarks, “only with you”, best rated, deleted online.

### Technical
- New server modules `db_user.py`, `db_search.py`, `backup.py`, `opds.py`; new pages `import`, `discover`;
  `preview-card.js` shared by the author profile and Discover.
- Router: optional groups in URL patterns are passed correctly.
- `FS.api` always sends the token (needed for `/api/lan`).
- The test harness loads a page's scripts straight from its HTML.

## 3.3.0 – Cloudflare: recover automatically and continue

- **No more aborts on Cloudflare (FF.net, also AO3):** when a download hits a Cloudflare check, the extension
  opens the page in its own background tab. Firefox solves the check there as on a normal visit, then the
  download continues. Cloudflare is not bypassed; open tabs are not reloaded, so your reading position stays.
- **Resume instead of restart:** FF.net downloads continue at the first missing chapter. With 120 chapters and
  a check at chapter 80, only 41 chapters are fetched instead of 120.
- **If Cloudflare wants a click:** after 45 seconds without an automatic solution a notification appears.
  Clicking it brings the tab to the front; after you confirm, everything continues on its own (waits up to
  5 minutes). Button, queue and library show the state.
- Up to 2 recoveries per job; if one fails, the job ends as before with “Error – retry”.
- **Crawler:** one silent attempt per run and site, without asking. If it fails, the site is paused for
  30 minutes as before.
- New: `lib/cfrecover.js` and `tests/test_cloudflare.js` (5 scenarios).

## 3.2.0 – Statistics page

- **New page `/stats`** (icon at the top of the library):
  - **Overview:** stories, chapters, words (compared with the whole Harry Potter series), total reading time
    and time already read (250 words/min), exact words read, disk space, average and median length, authors,
    fandoms, series, favorites, crossposts.
  - **Your favorites:** pairing, author, fandom, genre/tag and character – weighted by what you read and
    favorite instead of just counted. FF.net short names (“Harry P.”) are matched to the full AO3 name when
    unambiguous.
  - **Reading:** reading status, unread pile with reading time, recently opened, started and untouched for
    30 days, new chapters waiting.
  - **Composition:** source, status, rating (AO3 and FF.net unified), length.
  - **Most frequent:** pairings, authors, fandoms, genre & tags, characters.
  - **Over time:** saved per month, published per year.
  - **Records:** longest stories, longest unread, oldest stories.
  - **Storage & crawler:** database size, share of chapter text, backups, data folder, largest stories,
    crawler state.
- New endpoint `GET /api/stats` (server module `core/db_stats.py`).
- `FS.ratingLevel`: ratings from both sites on one scale (also used in the author profile).

## 3.1.0 – Author profile: frequent tags and preview

### Interface
- **Frequent tags** in the author profile: fandoms, pairings and genre & tags, each with the number of works.
  Counted are the saved stories and – once the work list is loaded – the missing ones too. Pairings are
  unified (“A/B” = “B/A”). On FF.net only groups in square brackets count as a pairing. Genres: FF.net genres
  or AO3 freeform tags.
- **Tag filter:** clicking a tag shows only the author's stories with that tag, in the library and in the
  online list. A second click removes the filter.
- **Preview of works not downloaded yet:** rating (colored), AO3 warnings, pairings, characters,
  genre & tags, summary (expandable), words, status, last update and language.

### Extension
- AO3 and FF.net work lists additionally deliver `preview` with this information per work, as plain text only
  (scripts in summaries are discarded). Work lists from older versions keep working, just without preview.

## 3.0.0 – Cleanup, documentation, performance

No new features. Database, API and usage stay compatible; an existing `library.db` keeps working unchanged.

### Server
- **`core/db.py` split up:** schema/migrations (`schema.py`), settings (`settings.py`), error classes
  (`errors.py`), maintenance at startup (`db_maintenance.py`), series (`db_series.py`) and crawler
  (`db_crawl.py`). `Library` is composed of these parts.
- **Router:** endpoints register with `@route(method, pattern)` instead of long `if` chains. Errors are mapped
  uniformly: 400 for invalid input, 404 for unknown stories, 500 only for real errors (logged).
- **Faster:** saving a story is 6–40× faster, opening a story up to 60×, crosspost lookup 3× (numbers in
  `docs/ARCHITECTURE.md`). Made possible by indexes, series data only for the affected story, fandom spellings
  in memory and a quick check before the expensive title comparison.
- **Static files with ETag:** the browser reloads CSS/JS only when they change.
- **More robust:** broken JSON, lists instead of objects, invalid progress values → 400 instead of 500.
  `…/checked` for a deleted story → 404 instead of a foreign-key error.
- `tools/bench.py`: performance measurement with a synthetic library.

### Interface
- **Library much faster** for large collections (2,000 stories): typing in the search takes 0.4 s instead of
  6 s, loading 0.35 s instead of 1.1 s, clearing a filter 0.1 s instead of 1.8 s. Cards are reused instead of
  rebuilt, the search is debounced, and the browser doesn't render invisible cards.
- `library.js` split into `panel-series.js`, `panel-author.js` and `queue-popover.js`.

### Extension
- Crawler moved into its own file `lib/crawler.js`.
- Messages in the background script as a `MESSAGES` table instead of a `switch`. The unused `save` message is
  gone (saving only happens through the queue).
- `ui.reset()` instead of the detour via `ui.idle("save", "", "", "")`.

### Documentation
- New: `docs/ARCHITECTURE.md` with structure, data flow, data model, full HTTP API, message protocol, queue,
  crawler, security, tests and measurements.
- Docstrings/JSDoc on all modules and functions.

## Up to 2.7 – feature set

Earlier versions added these features one after another:

- **Foundation:** local server with SQLite, reader (themes, fonts, progress), EPUB export, Firefox extension
  with a button on AO3 and FF.net, automatic pairing.
- **Crawler:** checks saved stories for new chapters – stories in progress hourly, completed weekly, dormant at
  most daily; desktop notifications. Fetching goes through open tabs, which is why it works with Cloudflare.
- **English/German** for library, reader, EPUB and extension. The button switches language immediately.
- **Animation and progress display** on the button (chapter, percent, time left).
- **Crosspost detection** AO3 ↔ FF.net: no duplicates, the longer version wins, “Same story” for uncertain
  matches.
- **AO3 series:** badges, series overview, “Series & part” sort order, next part in the reader. Existing
  stories get series info through the crawler (from 2.3).
- **Download queue:** downloads run one after another with live status in all tabs and a collapsible
  overview. Plus author downloads (AO3 and FF.net) and whole AO3 series.
- **Author profiles** in the library with numbers and online work list (“Download all”). The queue is also
  visible in the library.
- **Server service with auto-reload** (`install.sh`). The extension detects an outdated server.
- **Unified fandoms** (2.7): “Harry Potter - J. K. Rowling” → “Harry Potter” on save and at startup, with a
  database backup before the first conversion.
