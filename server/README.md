# Fanshelf

A local fanfiction library for **AO3** and **FanFiction.net**: download with one click right on the story page,
organize, read, and export as EPUB. No cloud service, no dependencies besides Python ≥ 3.9.

**New here? Start with the [User Guide](docs/USER_GUIDE.md)** – it walks through installation and every feature step by step.

## How it works

```
 Firefox/Chrome + Fanshelf extension            your computer
 ┌──────────────────────────────┐   JSON    ┌───────────────────────────────┐
 │ Button on AO3/FF.net         │ ────────► │ fanshelf.py  (127.0.0.1:7341) │
 │ Background crawler           │           │  SQLite · reader · EPUB       │
 │ (your cookies, Cloudflare ok,│ ◄──────── │  decides what is due          │
 │  AO3 login ok)               │   queue   └───────────────────────────────┘
 └──────────────────────────────┘
```

Your browser fetches the chapters, not the server. That is the only way downloads get past Cloudflare
(FanFiction.net), and it means AO3 works that are visible to registered users only work with your login.
The extension lives in `workspace_firefox_addons/Fanshelf`.

## Installation (CachyOS / Arch Linux)

1. Run `./install.sh`. It sets up a systemd user service that runs **directly from this folder** and starts
   when you log in. The server picks up code changes in the folder by itself (it restarts automatically),
   so `install.sh` is only needed once – and again when the service definition changes. It stops old
   Fanshelf processes first and checks at the end that the right version is answering.
   Without the service: `python3 fanshelf.py --open --auto-reload`
2. Install the **Fanshelf extension** in Firefox or Chrome (see its README).
3. Open `http://127.0.0.1:7341/` once. The extension connects automatically; a green dot appears at the top.
4. Open a story on AO3 or FF.net. **📚 Save to Fanshelf** appears in the bottom right.

Detailed instructions, including the extension and troubleshooting: [User Guide](docs/USER_GUIDE.md).


## Installation (Windows 10/11)

1. Install Python 3.9+ ([python.org](https://www.python.org/downloads/), tick “Add python.exe to PATH”, or
   `winget install Python.Python.3.12`).
2. Double-click **`windows\install.bat`**: it adds Fanshelf to your Startup folder (no admin rights, no console
   window), starts it and opens the library. `windows\uninstall.bat` removes the autostart again.
3. Without autostart: `py fanshelf.py --open`.
4. Data: `%LOCALAPPDATA%\Fanshelf`; log without a console: `%LOCALAPPDATA%\Fanshelf\fanshelf.log`.

## Features

- **Button on the story page:** shows whether the story is already saved and whether there are new chapters
  (`Update (+3 ch.)`). Updating keeps your reading progress.
- **Crawler:** looks for new chapters automatically. By default stories in progress are checked hourly,
  completed ones weekly, long-dormant ones at most daily. New chapters are downloaded right away, optionally
  with a desktop notification. Everything is adjustable under **Settings**.
- **Library:** search across title, author, fandom and tags; filters for site, fandom, author, series,
  status, shelf, rating, reading state, favorites and new chapters; several sort orders; crawler status line.
- **Full-text search:** the **In text** switch next to the search box searches every chapter; a click opens
  the reader at the match with the term highlighted.
- **Shelves, ratings, notes:** your own shelves (a story can be on several), 1–5 stars and a note per story –
  with filters and sorting.
- **Three designs:** Classic, **Arcane** (parchment, gold, illuminated initials, rising motes) and
  **Starlight** (night sky, aurora, twinkling stars) – each in light, sepia and dark, effects can be switched off.
- **Reader:** light, sepia and dark themes; font, size, width and line spacing. Progress is saved per story;
  ← → switch chapters. New chapters since your last visit are marked, and **Read from chapter N** jumps there.
  Bookmarks with note and quote (🔖, key B). Images from other servers load only on click (privacy).
- **Author profiles:** clicking an author filters the library to their stories and shows a profile with links
  to AO3/FF.net, numbers (stories, words, status, read, series), their **frequent tags** (fandoms, pairings,
  genre & tags – a click filters by it) and – via the extension – their **online work list**: what you are
  missing and where there are new chapters, each with a preview (rating, warnings, pairings, characters,
  tags, summary) and **Download** / **Download all**. AO3 pseuds are mapped to the account, and the same
  name on AO3 and FF.net becomes one profile. Linkable via `/?author=NAME`.
- **Import** (`/import`): take over your AO3 history and “Marked for Later”, FF.net favorites and follows –
  reading state, favorites, shelves, and download what's missing.
- **Discover** (`/discover`): suggestions from your favorite pairings/tags, your own **AO3 search** (several
  tags at once, kudos, length, language …) or **FF.net** (browse a fandom with FF.net's filters incl. characters
  as a pairing, or keyword search). **Exclusions** apply everywhere: categories (e.g. no slash), pairing rules
  with **main/side pairing**, ratings, warnings, tags, characters, keywords; **not interested** per story;
  **saved searches** that the extension checks regularly and reports new hits.
- **E-readers & phones:** OPDS catalog at `/opds`; in the settings you can enable read access on your home
  network (read-only, password, private networks only, optional HTTPS, port 7342).
- **Reading progress on every device:** built-in KOReader sync server – KOReader, Readest, Koodo Reader and
  Everbound (Android, iOS, e-readers) sync their position, even after reading offline. The reader in the
  phone browser saves progress too; the position you read last wins.
- **Backups:** daily and automatic to `~/.local/share/fanshelf/backups/` (Windows: `%LOCALAPPDATA%\Fanshelf\backups`; the last 7), plus **Back up now**.
  Stories deleted online are marked and stay with you.
- **Statistics** (`/stats`, icon at the top of the library): size, reading time and how much you've read,
  disk space, your favorites (pairing, author, fandom, genre, character – weighted by what you read, rate and
  favorite), reading status, composition, top lists, timeline, records and crawler state.
- **Download queue:** AO3 and FF.net download in parallel (each site one story at a time), with live status in
  every tab; the download icon in
  the library shows the queue. Whole authors (AO3 and FF.net) and AO3 series can be queued at once.
- **No duplicates:** the same story on AO3 and FF.net is recognized (title + author) and linked instead of
  saved twice. The longer version wins.
- **AO3 series:** parts carry a badge (“Part 2/5 · Series name”); a click shows the series overview with all
  parts. There is a **Series & part** sort order, and at the end of a story the reader leads to the next part.
- **Unified fandoms:** AO3 suffixes are stripped (“Harry Potter - J. K. Rowling” → “Harry Potter”,
  “… & Related Fandoms”, “(TV)”, multilingual tags) so AO3 and FF.net land in the same fandom. The original
  tag stays searchable.
- **Language:** English or German for library, reader, EPUB labels and the extension.
- **EPUB export** (EPUB 3 with NCX fallback) with title page and all metadata.

## On a home server

Fanshelf also runs on an always-on machine (`docker/docker-compose.yml`, `--host 0.0.0.0`): open
`http://<server-ip>:7341` on any device, log in with your password, read – on the iPhone also as a home-screen
app with swipe gestures. The extensions on your PC and Mac connect to it (popup → **Connect to a server …**) and
do the downloading and crawling; phones can mark stories to **fetch later**. Setup:
[User Guide 3.5](docs/USER_GUIDE.md#35-on-a-home-server-docker).

## Data & security

- Everything lives in `~/.local/share/fanshelf/` (Windows: `%LOCALAPPDATA%\Fanshelf`): `library.db`, `config.json` (tokens) and `backups/`
  (daily backups). Restore: stop the service (`systemctl --user stop fanshelf`), copy the backup you want to
  `library.db`, start the service.
- The server listens on `127.0.0.1` only (except in network mode on a home server: password login, private
  networks and VPNs only). The optional home-network access is a separate server on port
  7342: read-only, password-protected, private networks only, no write token in its pages, optional HTTPS.
  **Fanshelf does not belong on the internet** – no port forwarding on your router; use a VPN into your home
  network when you are away.
- The data folder belongs to you alone (permissions 700/600). `install.sh` sets up the service with systemd
  hardening (disable with `FANSHELF_HARDEN=0 ./install.sh` if it doesn't start).
- Write API calls require a token that only the extension and Fanshelf's own pages know, so other websites
  cannot touch your library. Plus a Host-header check against DNS rebinding and a strict CSP.
- Downloaded HTML is sanitized on the server with an allow-list (no scripts, event handlers or
  `javascript:` links).
- Change the port: `--port 8000` or `FANSHELF_PORT`. Then open the library once at the new address and
  confirm the new connection in the extension popup.

Full security concept: [`docs/SECURITY.md`](docs/SECURITY.md).

## Limitations

- FF.net: the extension waits about 1.3–1.8 s per chapter to respect rate limits; 120 chapters take about
  3 minutes.
- Cloudflare checks are solved through a background tab and the download then continues. If Cloudflare wants
  a click from you, a notification asks for it (details in the extension README).
- The crawler only runs while your browser is open; missed checks are caught up on the next start.
- m.fanfiction.net is not supported (please use the www version).

## Development

- **User guide:** [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md)
- **Architecture, data flow, full HTTP API and message protocol:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **Security concept and residual risks:** [`docs/SECURITY.md`](docs/SECURITY.md)
- **What a public release would need:** [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md)
- **Changes per version:** [`CHANGELOG.md`](CHANGELOG.md)

```bash
python3 -m unittest discover -s tests   # server, sanitizer, EPUB, security, crawl queue, series, fandoms, search, OPDS, LAN
python3 tools/bench.py --stories 2000   # performance with a synthetic library (temporary folder)
# Parser, crawler, Cloudflare and end-to-end tests incl. library pages: see the extension (npm test)
```

The running service picks up code changes automatically (auto-reload); changes in `web/` apply on the next
page reload.

Code, comments and documentation are in English; the interface is available in English and German.
