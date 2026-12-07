# Fanshelf

**Your own fanfiction library for [Archive of Our Own](https://archiveofourown.org) and
[FanFiction.net](https://www.fanfiction.net) – on your computer, under your control.**

Save a story with one click while you browse, get new chapters automatically, read in a comfortable reader
(on the PC, the phone or an e-reader) and keep everything even if the story disappears online. No account,
no cloud, no subscription, no tracking.

Fanshelf has two parts that work together:

| Part | What it is | Runs on |
|---|---|---|
| [`server/`](server/) | A small program that keeps your library (database, reader, EPUB export, statistics …) and shows it in your browser at `http://127.0.0.1:7341` | Windows 10/11, Linux, macOS – Python 3.9+, nothing else |
| [`extension/`](extension/) | A browser extension: the **Save to Fanshelf** button on AO3/FF.net, the download queue and the crawler that looks for new chapters | Firefox 140 or newer · Chrome 120 or newer (also Edge, Brave, Vivaldi, Opera) |

---

## Contents

1. [Why Fanshelf](#1-why-fanshelf)
2. [All features](#2-all-features)
3. [Requirements](#3-requirements)
4. [Installation – Windows](#4-installation--windows)
5. [Installation – Linux](#5-installation--linux)
6. [Installation – macOS](#6-installation--macos)
7. [Installing the browser extension (Firefox or Chrome)](#7-installing-the-browser-extension-firefox-or-chrome)
8. [First steps](#8-first-steps)
9. [Optional: Fanshelf on a home server](#9-optional-fanshelf-on-a-home-server)
10. [What exactly happens on your computer](#10-what-exactly-happens-on-your-computer)
11. [Updating, moving and uninstalling](#11-updating-moving-and-uninstalling)
12. [Security and privacy](#12-security-and-privacy)
13. [Limitations](#13-limitations)
14. [Documentation, development and tests](#14-documentation-development-and-tests)

---

## 1. Why Fanshelf

- **Your stories stay yours.** Fics get deleted, orphaned or locked to registered users all the time.
  Everything you save is a complete copy on your own disk – including author notes, tags, summary and series
  information. Stories that vanish online are marked *“deleted online – only you have it”* and stay readable.
- **One click instead of copy & paste.** A button right on the story page saves the whole story with all
  chapters. It also tells you whether you already have it and whether there are new chapters.
- **Never miss an update.** A crawler checks your stories in the background and downloads new chapters
  automatically – optionally with a desktop notification.
- **Works where other downloaders fail.** The pages are fetched *by your own browser*, with your cookies.
  That gets through FanFiction.net's Cloudflare protection and gives access to AO3 works that are visible to
  logged-in users only.
- **Read anywhere.** A distraction-free reader with themes, fonts and three designs; EPUB export; an OPDS
  catalog for e-reader apps; reading progress that follows you from the PC to the phone to KOReader – even
  after reading offline.
- **Everything local, nothing to trust.** The server only listens on your own computer, needs no account and
  sends no telemetry. Its only contact with the internet is a daily look at GitHub for a new release (you can
  switch it off). The extension declares *no data collection*.
- **Nothing to install besides Python.** The server uses only Python's standard library – no packages, no
  database server, no Docker. The whole library is one SQLite file you can copy.
- **Light on your system.** The server sleeps until you use it; large libraries stay fast thanks to a
  full-text index, compression and caching.
- **Bilingual.** The whole interface – library, reader, extension, EPUB labels – is available in English and
  German.

## 2. All features

### Saving stories

- **📚 Save to Fanshelf** button on every story page of AO3 and FanFiction.net (bottom right).
  It shows the state at a glance: *Save*, *Saved ✓*, or *Update (+3 ch.)* when new chapters exist.
  Updating keeps your reading progress.
- **Whole authors and series at once:** on an AO3 author page (including single pseuds) or an FF.net author
  page the button becomes **All stories by NAME** – it scans every page of the work list, reports e.g.
  *42 found · 35 new · 2 with new chapters* and queues them. On an AO3 series page: **Download whole series**.
- **Download queue with two lanes:** AO3 and FF.net download *in parallel* (each site strictly one story after
  another, so neither site gets more requests than normal). Live progress with percent and time left in every
  tab; a collapsible queue with remove, retry, cancel and clear. The queue survives a browser restart.
- **No duplicates:** the same story on AO3 and FF.net (crosspost) is recognized by title and author and
  linked instead of stored twice; the longer version wins.
- **Cloudflare handling:** if FF.net shows a Cloudflare check, the extension solves it in a background tab and
  continues. If Cloudflare wants a click from you, a notification asks for it.
- **Polite to the sites:** pauses between chapters (FF.net about 1.3–1.8 s) and a 30-minute pause for a site
  after a rate limit.

### Keeping stories up to date (crawler)

- Checks your library for new chapters while your browser is open. Default schedule: stories in progress
  **hourly**, complete stories **weekly**, stories without an update for a year **at most daily** – all
  adjustable (every 15 minutes … daily; never / daily / weekly / monthly).
- New chapters are downloaded right away (or only reported, if you prefer), with an optional desktop
  notification. **Check now** in the extension popup runs it immediately.
- Status line in the library: *Checked 5 min ago · 40 stories · 2 with new chapters · 3 due*.
- Missed checks (the browser was closed) are caught up on the next start.

### Library

- Cards with title, author, fandoms, rating, status, words, chapters, series, tags and summary.
- **Search** across title, author, fandom and tags – and **full-text search** through every chapter
  (switch *In text*); a click opens the reader at the match with the term highlighted.
- **Filters:** site, fandom, author, series, status, shelf, rating, reading state, favorites, new chapters.
  Several **sort orders**, including *Series & part*.
- **Shelves** (a story can be on several), **1–5 stars**, **favorites**, a **note** per story and a reading
  state (unread / reading / read / dropped).
- **Unified fandoms:** AO3 suffixes are cleaned up (“Harry Potter - J. K. Rowling” → “Harry Potter”,
  “& Related Fandoms”, “(TV)” …) so AO3 and FF.net stories end up in the same fandom; the original tag stays
  searchable.
- **AO3 series:** parts show “Part 2/5 · Series name”; a click opens the series overview; at the end of a
  story the reader leads to the next part.
- **Author profiles:** a click on an author shows their stories, links to AO3/FF.net, numbers, their
  **frequent tags** (fandoms, pairings, genres – clickable as filters) and, through the extension, their
  **online work list**: what you are missing and where there are new chapters, with a preview and
  **Download** / **Download all**. AO3 pseuds belong to one account; the same name on AO3 and FF.net becomes
  one profile.
- **Statistics:** size of the library, words and estimated reading time, how much you have read, disk space,
  your favorite pairings / authors / fandoms / genres / characters (weighted by what you read, rate and
  favorite), status and composition, top lists, a timeline, records and the crawler state.
- **How readers receive a story:** kudos, hits, comments and bookmarks (AO3) or reviews, favs and follows (FF.net)
  are tracked over time; a 👍 badge compares a story's approval with the rest of your library. On request a
  **local language model (Ollama)** reads all comments/reviews and sums up what readers praise and criticise –
  spoiler-free, and nothing leaves your network.
- **Import** your existing lists: AO3 *History* and *Marked for Later*, FF.net *Favorites* and *Follows* –
  with reading state, favorites and shelves, downloading whatever is missing.
- **Discover:** suggestions that leave out everything you already have:
  - **Quick start** from your favorite pairings, tags and fandoms;
  - your own **AO3 search** – several tags that must all occur, “main pairing must be …”, length, minimum kudos,
    language, updated within, crossovers, sort; tag suggestions from your library and from AO3;
  - **FF.net**: browse a fandom with FF.net's own filters (genres in/out, up to four characters *as a pairing*,
    characters out, rating, length, status) or FF.net's keyword search – plus rules Fanshelf checks itself
    (main pairing, keywords in the summary);
  - **saved searches** that the extension checks daily/weekly/monthly and reports new stories.
- **Exclusions (your taste profile)**, applied to every suggestion: no slash/femslash (AO3 categories; on FF.net
  recognized from the summary), **pairing rules with main and side pairing** (*never*, *not as main pairing*,
  *not as side pairing*, `*` for “anyone else”), ratings, warnings, tags, characters, fandoms, keywords,
  languages, minimum length, abandoned works in progress. Click a chip in the results to exclude it on the
  spot, ✕ = *not interested*; hidden works are listed with their reason.
- **EPUB export** (EPUB 3 with NCX fallback for older readers) with a title page and all metadata.

### Reader

- Clean reading view with **light, sepia and dark** themes, choice of font (serif/sans), size, line width and
  line spacing.
- **Chapter view or “Whole story”** – endless scrolling through all chapters with visible chapter dividers;
  switch with one button.
- Reading position saved per story; **← →** switch chapters; chapters that are new since your last visit are
  marked (**Read from chapter N**).
- **Bookmarks** with note and quote (🔖, key **B**).
- **Search the web from the library:** not in your library? Press Enter in the search field and Fanshelf also
  searches AO3 and FF.net – click a title to read it in Fanshelf, **Download** to save it, your exclusions applied; a pasted link
  opens the story directly.
- **Read before saving:** a click on the title of a suggestion, search result or an author's other work opens it straight in the
  reader; chapters load as you go, your place is kept, and **Save to Fanshelf** adds it to the library at that
  place. Opened-but-unsaved stories wait in a **Read, not saved** row for 14 days.
- **Privacy:** images from other servers inside a fic only load when you click them; no referrer is sent.
- **Three designs**, each in light, sepia and dark:
  - **Classic** – calm and plain.
  - **Arcane** – parchment, gold frames with corner flourishes, wax-seal buttons, Cinzel and EB Garamond,
    illuminated initials at each chapter start, ornamental scene breaks, rising golden motes and candle glow.
  - **Starlight** – night sky with a constellation, aurora colors, shimmering card edges, twinkling stars and
    the occasional shooting star (dawn and dusk variants for light and sepia).

  The animations only move small layers (light on the graphics card), are toned down while reading and can
  be switched off; they are off automatically if your system asks for reduced motion.

### Reading on phone, tablet and e-reader (optional)

- Switch on **home network access** in the settings: a second, **read-only** server on port 7342 with a
  password, reachable only from private networks (your Wi-Fi), optionally with **HTTPS**.
- **In the phone's browser** you get the full reader – with swipe and tap gestures. (With Fanshelf on a
  [home server](#9-optional-fanshelf-on-a-home-server) the phone uses the full app instead, as a home-screen app.)
- **OPDS catalog** for KOReader, Moon+ Reader, Readest and others – browse your library and download stories
  as EPUB.
- **Reading progress sync:** Fanshelf contains a KOReader-compatible sync server. KOReader (Android, Kobo,
  PocketBook, jailbroken Kindle), Readest, Koodo Reader and Everbound (also on iOS) report their position –
  even after reading **offline**; the position you read last wins, also against the PC.

### Safety net

- **Daily automatic backups** of the whole database (the newest 7 are kept, adjustable), plus **Back up now**.
  A backup is a complete SQLite file – restoring means copying one file.
- Before an automatic data cleanup after an update, a one-time safety copy is made.

## 3. Requirements

| | Needed |
|---|---|
| Operating system | **Windows 10/11**, **Linux** (with systemd for the autostart; developed on CachyOS/Arch) or **macOS** (manual start) |
| Python | **3.9 or newer** – standard library only, no `pip install` |
| Browser | For the extension: **Firefox 140 or newer** (release, Developer Edition or Nightly) **or Chrome 120 or newer** – also Chromium-based browsers like Edge, Brave, Vivaldi and Opera. Reading the library works in any browser. |
| Disk space | The program is under 1 MB including fonts. Your library grows with what you save – an example library with ~470 stories (including the full-text index) is about 0.5 GB; every kept daily backup needs the same again |
| Optional | `openssl` for HTTPS on the home network (on Windows the one from Git for Windows is found automatically) · Node.js/npm and a free addons.mozilla.org account to sign the extension for permanent installation |

No administrator or root rights are needed anywhere.

## 4. Installation – Windows

**Step by step**

1. **Install Python** from [python.org/downloads](https://www.python.org/downloads/) and tick
   **“Add python.exe to PATH”** on the first installer screen – or, in a terminal:
   `winget install Python.Python.3.12`.
2. **Get Fanshelf:** on this page click **Code → Download ZIP** and unpack it to a permanent place, e.g.
   `C:\Users\<you>\Fanshelf` (or `git clone https://github.com/Artorias1909/Fanshelf.git`).
   Don't leave it in a folder you clean up regularly – the autostart points to this folder.
3. **Double-click `server\windows\install.bat`.**
   - If Windows shows *“Windows protected your PC”* (SmartScreen, because the file came from the internet),
     click **More info → Run anyway**.
   - A console window shows what happens and ends with
     `Fanshelf 4.9.2 is running: http://127.0.0.1:7341/`. Your browser opens the library.
4. **Install the browser extension** (Firefox or Chrome) → [section 7](#7-installing-the-browser-extension-firefox-or-chrome).

**What `install.bat` does, in order** (it runs `install.ps1` with PowerShell and keeps the window open):

1. Looks for Python 3.9+: first the Python launcher `py -3`, then `python` (also the Microsoft Store version).
   If none is found it explains how to install Python and stops – nothing has been changed at that point.
2. Picks `pythonw.exe` next to that Python (the variant without a console window).
3. Stops a Fanshelf that is already running (Python processes whose command line contains `fanshelf.py`),
   so the port is free.
4. Creates the shortcut **`Fanshelf.lnk`** in your personal Startup folder
   (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` – open it with `Win+R` → `shell:startup`).
   Target: `pythonw.exe "<folder>\server\fanshelf.py" --quiet --port 7341 --auto-reload`.
5. Starts Fanshelf right away (hidden).
6. Asks `http://127.0.0.1:7341/api/health` for up to 15 seconds and compares the answer with the version in
   the folder – so you know the *new* version is running, not an old copy.
7. Opens the library in your default browser.

Options (in PowerShell, inside the `server\windows` folder):

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1 -Port 8000        # different port
powershell -ExecutionPolicy Bypass -File install.ps1 -NoAutoReload     # no automatic restart on updates
powershell -ExecutionPolicy Bypass -File install.ps1 -NoOpen           # don't open the browser
```

**Without autostart** – just run it when you need it: open a terminal in the `server` folder and type
`py fanshelf.py --open` (stop it with `Ctrl+C`).

## 5. Installation – Linux

**Step by step**

```bash
git clone https://github.com/Artorias1909/Fanshelf.git
cd Fanshelf/server
./install.sh
```

At the end you see `✓ Fanshelf 4.9.2 is running: http://127.0.0.1:7341/`. Open that address in Firefox or Chrome and
install the extension ([section 7](#7-installing-the-browser-extension-firefox-or-chrome)).

Needed: `python3` (3.9+), `systemd` (user services) and `curl` (for the final check) – all common desktop
distributions have them.

**What `install.sh` does, in order:**

1. Reads the version from `core/__init__.py`.
2. Writes the **systemd user service** `~/.config/systemd/user/fanshelf.service`:
   `ExecStart=/usr/bin/python3 "<folder>/fanshelf.py" --quiet --auto-reload --port 7341`,
   `Restart=always` (back within 2 s after a crash), started with your login (`WantedBy=default.target`).
3. Adds **hardening** to the service (works without root): `NoNewPrivileges`, `UMask=0077`, system-call
   filter `@system-service`, `MemoryDenyWriteExecute`, `RestrictNamespaces`, `RestrictSUIDSGID`,
   `RestrictRealtime`, `LockPersonality`.
4. Stops old instances (`systemctl --user stop fanshelf` and any manually started `fanshelf.py`).
5. Runs `systemctl --user daemon-reload`, `enable` and `restart`.
6. Asks `http://127.0.0.1:7341/api/health` for up to 10 seconds and compares the version; on a mismatch it
   tells you where to look (`systemctl --user status fanshelf`, `journalctl --user -u fanshelf`).
7. Removes the program copy `~/.local/share/fanshelf/app` that very old versions used, if it still exists.
   Your library next to it is not touched.

Options:

```bash
FANSHELF_PORT=8000 ./install.sh     # different port
FANSHELF_HARDEN=0 ./install.sh      # without the systemd hardening (only if the service won't start with it)
```

Useful commands: `systemctl --user status|restart|stop fanshelf`; logs: `journalctl --user -u fanshelf -f`.

**Without the service:** `python3 fanshelf.py --open --auto-reload`.

> The user service starts when you log in. To have it run without a login session (e.g. on a home server),
> enable lingering once: `loginctl enable-linger $USER`.

## 6. Installation – macOS

There is no installer for macOS yet, but the server runs there (its tests run on macOS on every change):

```bash
git clone https://github.com/Artorias1909/Fanshelf.git
cd Fanshelf/server
python3 fanshelf.py --open --auto-reload
```

If `python3 --version` reports something older than 3.9, install Python from
[python.org](https://www.python.org/downloads/macos/) or Homebrew. The library is stored in
`~/.local/share/fanshelf/`. Keep the terminal open while you use Fanshelf.

## 7. Installing the browser extension (Firefox or Chrome)

The same extension runs in **Firefox** and in **Chrome** (and in Edge, Brave, Vivaldi, Opera). It is in neither
browser's store. Use it in one browser – the one you read AO3/FF.net in, because it uses that browser's logins.

### 7a. Firefox

You can load it in one of three ways:

| Way | Effort | Stays installed? |
|---|---|---|
| **Temporarily** – open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → choose `extension/manifest.json` | 1 minute | Until Firefox closes |
| **Signed for you (recommended)** – Mozilla signs it for free as *unlisted* (not published, only you get the file) | ~10 minutes, once | Yes |
| **Unsigned** – Firefox Developer Edition / Nightly with `xpinstall.signatures.required = false` in `about:config` | 5 minutes | Yes |

**Signing it yourself:**

1. Log in at [addons.mozilla.org → API keys](https://addons.mozilla.org/developers/addon/api/key/) and create
   credentials (*JWT issuer* and *JWT secret*). Treat them like passwords.
2. Install [Node.js](https://nodejs.org) (LTS), then in the `extension` folder:
   ```bash
   npm install
   # Linux/macOS:
   export WEB_EXT_API_KEY='your JWT issuer' WEB_EXT_API_SECRET='your JWT secret'
   # Windows PowerShell instead:
   #   $env:WEB_EXT_API_KEY='your JWT issuer'; $env:WEB_EXT_API_SECRET='your JWT secret'
   npm run sign
   ```
3. Drag the file from `web-ext-artifacts/` into a Firefox window and confirm.

AMO accepts each version number only once; raise `version` in `manifest.json` before signing a changed copy.

**What the extension is allowed to do** (its permissions): talk to `archiveofourown.org`, `*.fanfiction.net`
and your own computer (`127.0.0.1` / `localhost`); store its settings and queue (`storage`); wake itself up for
the crawler (`alarms`); show desktop notifications (`notifications`). It runs on AO3/FF.net pages (the button)
and on Fanshelf's own pages (to connect). It reads no other websites and sends nothing anywhere except to your
own Fanshelf.

### 7b. Chrome, Edge, Brave, Vivaldi, Opera

Chrome needs a small build step first (it makes the Chrome version from the same sources):

1. Install [Node.js](https://nodejs.org) (LTS), then in the `extension` folder:
   ```bash
   npm install
   npm run build:chrome
   ```
   This creates the folder `extension/dist/chrome`.
2. Open **`chrome://extensions`** (Edge: `edge://extensions`, Brave: `brave://extensions`, Opera:
   `opera://extensions`), switch on **Developer mode** (top right) and click **Load unpacked**.
3. Choose the folder `extension/dist/chrome`. Pin the Fanshelf icon via the puzzle-piece menu if you like.

It stays installed. After an update of Fanshelf, run `npm run build:chrome` again and click the ↻ reload
button on the Fanshelf card in `chrome://extensions`. `npm run pack:chrome` additionally makes a zip of the build
(for example for the Chrome Web Store, if you ever want to publish it).

Chrome may show a note about extensions in developer mode on start – that is normal for extensions you load
yourself. The permissions are the same as in Firefox (listed above).

**Differences in Chrome** (you don't have to do anything about them): Chrome runs the background part as a
*service worker* that it stops when idle and restarts on demand – Fanshelf keeps it awake while downloads,
checks or searches run, and the crawler alarm wakes it up as usual. In Firefox it is an always-on background page.

## 8. First steps

1. With Fanshelf running, open **`http://127.0.0.1:7341/`** once in the browser with the extension. The extension connects by itself;
   a green dot and **Extension connected** appear below the toolbar.
2. Open any story on AO3 or FF.net and click **📚 Save to Fanshelf** (bottom right).
3. Back in the library, click the story to read it.
4. Optional: **Settings** for the crawler schedule, language, backups and home network access; **Design** in
   the toolbar for Classic / Arcane / Starlight; **Import** to take over your AO3/FF.net lists.

Every function is explained step by step in the **[User Guide](server/docs/USER_GUIDE.md)**.

## 9. Optional: Fanshelf on a home server

Everything above is the normal setup: Fanshelf runs on **your computer** and only that computer can reach it.
That stays the default and needs nothing else.

If you have an always-on machine at home (a mini PC, a NAS with Docker, a Raspberry Pi), Fanshelf can live
there instead – then **all your devices share one library**: open `http://<server-ip>:7341` on the PC, the
MacBook or the iPhone, log in, read.

| | Home server | PC / Mac with the extension | iPhone / tablet |
|---|---|---|---|
| Library, reader, statistics, settings | keeps and serves them | in the browser | in the browser or as a home-screen app |
| Saving, authors/series, import, Discover, web search | – | ✓ (the extension downloads, the server stores) | **Fetch later:** paste a link, the next PC/Mac downloads it |
| Crawler for new chapters | – | ✓ while the browser is open – several computers take turns | – |

The server never contacts AO3 or FF.net itself and needs **no browser** – downloads still happen in your
browser, with your logins and past Cloudflare.

```bash
git clone https://github.com/Artorias1909/Fanshelf.git && cd Fanshelf/server
docker compose -f docker/docker-compose.yml up -d --build
docker compose -f docker/docker-compose.yml exec fanshelf python3 fanshelf.py --set-password
```

Without Docker: `python3 fanshelf.py --host 0.0.0.0` (then `--set-password` once). In this **network mode**
every page needs a login (password stored as a hash, sessions for 180 days, brute-force protection), and the
server only answers devices from private networks and VPNs. Then, on each PC/Mac: extension icon →
**Connect to a server …** → enter the server's address → allow access → log in once. **Fanshelf on this
computer** in the same place switches back to a local installation at any time.

Step by step, incl. moving an existing library, iPhone home screen, bookmarklet and iOS shortcut:
[User Guide 3.5](server/docs/USER_GUIDE.md#35-on-a-home-server-docker).

## 10. What exactly happens on your computer

### 10.1 Everything Fanshelf creates or changes

| What | Windows | Linux | macOS |
|---|---|---|---|
| Program files | the folder you unpacked or cloned – nothing is copied elsewhere | same | same |
| Autostart | `Fanshelf.lnk` in `shell:startup` | `~/.config/systemd/user/fanshelf.service` (plus the link systemd creates on `enable`) | – |
| Data folder | `%LOCALAPPDATA%\Fanshelf` | `~/.local/share/fanshelf` (or `$XDG_DATA_HOME/fanshelf`) | `~/.local/share/fanshelf` |
| Log | `fanshelf.log` in the data folder (rotated at 2 MB) | systemd journal | the terminal |

**Inside the data folder:**

| File | Content |
|---|---|
| `library.db` (+ `library.db-wal`, `library.db-shm` while running) | Your whole library: stories, chapters, reading state, notes, shelves, bookmarks, settings, full-text index – one SQLite database |
| `config.json` | Two random secrets created on the first start: the **write token** (only Fanshelf's pages and the extension know it) and the **home network password** |
| `backups/library-YYYY-MM-DD.db` | Daily complete copies; the newest 7 are kept |
| `tls/cert.pem`, `tls/key.pem` | Only if you switch on HTTPS for the home network: a self-signed certificate |
| `library.db.<name>.bak` | One-time safety copies made before an automatic data cleanup |

On Linux and macOS the data folder is made private (folders `700`, files `600`) at every start.

### 10.2 Processes and ports

| | Windows | Linux / macOS |
|---|---|---|
| Processes | two `pythonw.exe`: a small **supervisor** that watches the program files, and the **server** it starts (Windows cannot restart a process in place). If the supervisor ends, the server ends too | one `python3` process (it restarts itself in place when the code changes) |
| Port **7341** on `127.0.0.1` | always – the library, reachable **only from this computer** | same |
| Port **7342** on all network interfaces | only if you switch on home network access – read-only, password, private networks only | same |

The first time home network access is switched on, Windows asks whether Python may accept connections – allow
**private networks** only. On Linux you may have to open the port in your firewall yourself (see the guide).

### 10.3 What Fanshelf does *not* do

- **No administrator or root rights**, no system services, no drivers, no registry entries, no changes to
  `PATH`.
- **No downloads of other software** and no `pip install` – the server uses Python's standard library only.
- **Almost no outgoing connections from the server.** It never contacts AO3, FF.net or anything else; all fetching
  is done by your browser through the extension. The one exception: once a day it asks GitHub's API for the
  latest Fanshelf release (two small GET requests to `api.github.com` – GitHub sees your IP address, nothing about
  your library is sent) to show a notice when there is a new version. The library explains this once; switch it
  off under **Settings** → **Privacy** → *Tell me about new versions*. No telemetry, no analytics.
- **Nothing reachable from the internet.** The library listens on `127.0.0.1` only; the optional home network
  access refuses public addresses.

### 10.4 While it runs

- **Idle:** the server sleeps until a request arrives; once an hour it checks whether today's backup exists and
  whether the daily look for a new release is due.
- **When you save or update a story:** your browser loads the chapter pages (just like reading them), the extension
  extracts the text and sends it to `127.0.0.1:7341`, the server cleans the HTML (no scripts) and stores it.
- **Crawler:** every few minutes the extension asks the server which stories are due, checks them on
  AO3/FF.net (at most 40 per run, 4–8 s apart) and downloads new chapters.
- **After an update of the files** (e.g. `git pull`): with auto-reload the server restarts by itself within a
  few seconds; web pages apply on the next reload.

## 11. Updating, moving and uninstalling

**Update**

- Fanshelf tells you in the library when a new version is out (**Settings** → **Privacy** → *Tell me about new
  versions*, on by default; *Check now* checks right away). Every version is a
  [release on GitHub](https://github.com/Artorias1909/Fanshelf/releases) with its changes.
- `git pull` in the Fanshelf folder (or download the new ZIP and copy it over the old folder).
- The running server picks it up within seconds (auto-reload). Run `install.sh` / `install.bat` again only if
  the changelog says so.
- Extension: load or sign the new version as in [section 7](#7-installing-the-browser-extension-firefox-or-chrome).

**Move to another computer** (also between Windows and Linux): stop Fanshelf, copy the whole data folder (see
9.1) into the data folder location on the new computer, install Fanshelf there and start it.

**Restore a backup:** stop Fanshelf, copy `backups/library-YYYY-MM-DD.db` over `library.db`, start it again.

**Uninstall**

| | Windows | Linux |
|---|---|---|
| Stop and remove the autostart | double-click `server\windows\uninstall.bat` | `systemctl --user disable --now fanshelf`, then `rm ~/.config/systemd/user/fanshelf.service && systemctl --user daemon-reload` |
| Remove the program | delete the Fanshelf folder | delete the Fanshelf folder |
| Remove your library (**cannot be undone**) | delete `%LOCALAPPDATA%\Fanshelf` | `rm -r ~/.local/share/fanshelf` |
| Extension | Firefox → Add-ons → Fanshelf → Remove · Chrome → `chrome://extensions` → Fanshelf → Remove | same |

The uninstall script never deletes your library.

## 12. Security and privacy

- **Local only:** the library server binds to `127.0.0.1`; a Host-header check blocks DNS-rebinding tricks;
  no CORS, so other websites can neither read nor change anything.
- **On a home server** (network mode, only if you start it that way): login with a password for every page,
  private networks and VPNs only, the extension pairs only with the address you entered. Never forward port
  7341 on your router either.
- **Write token:** every change (save, delete, settings) needs a random token that only Fanshelf's pages and
  the extension know. A different server or token is never accepted silently – you confirm it in the popup.
- **Safe content:** HTML from fics is cleaned with an allow-list (no scripts, event handlers, `javascript:`
  links); a strict Content Security Policy is the second line of defense.
- **Home network access** (off by default): separate server, read-only, password (96 random bits), private
  networks only, optional HTTPS with a fingerprint to compare. **Never forward it to the internet** – use a VPN
  (WireGuard, Tailscale) to read on the go.
- **Your logins stay in your browser.** The extension uses your existing AO3/FF.net session like a normal page visit
  and never passes cookies or passwords on.
- Full threat model and residual risks: [server/docs/SECURITY.md](server/docs/SECURITY.md).

## 13. Limitations

- The **crawler and downloads need your browser (Firefox or Chrome) to be open** – the server alone cannot fetch anything, by design.
- **FF.net is slow by necessity:** about 1.3–1.8 s per chapter to respect its rate limits – 120 chapters take
  about 3 minutes.
- `m.fanfiction.net` is not supported – use the `www` version.
- Chrome: the extension is loaded in developer mode (not from the Chrome Web Store); Safari is not supported.
- macOS has no installer or autostart yet; the data folder there follows the Linux layout.

## 14. Documentation, development and tests

| Document | For |
|---|---|
| [User Guide](server/docs/USER_GUIDE.md) | Every function step by step, troubleshooting |
| [Server README](server/README.md) · [Extension README](extension/README.md) | Short overviews of each part |
| [Architecture](server/docs/ARCHITECTURE.md) | Data flow, HTTP API, message protocol, internals |
| [Security](server/docs/SECURITY.md) | Threat model and residual risks |
| [Changelog](server/CHANGELOG.md) | What changed in each version |

**Tests**

```bash
cd server && python3 -m unittest discover -s tests     # Windows: py -m unittest discover -s tests
cd extension && npm install && npm test                # parsers (jsdom + linkedom), crawler, Cloudflare, end-to-end, Chrome build
```

Every push runs all tests on **Linux and Windows** with Python 3.9, 3.10 and 3.13 and on **macOS** with 3.13 (GitHub
Actions; macOS doesn't hold back a release when GitHub has no runner free), plus a real
run of the Windows installer: autostart shortcut, automatic restart after a code change and uninstall. The Chrome
build is made and tested on every push as well (a service worker without a DOM, as in Chrome); the zip is kept as a
build artifact.

Code, comments and documentation are in English; the interface is in English and German.
