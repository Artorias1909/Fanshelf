# Fanshelf – User Guide

This guide walks you through Fanshelf from installation to everyday use. It describes version **4.10**.
Button and menu names are written in **bold** exactly as they appear when the interface language is
English (you can switch to German at any time, see [Language](#18-language)).

**Contents**

1. [What Fanshelf is](#1-what-fanshelf-is)
2. [Requirements](#2-requirements)
3. [Installing the server](#3-installing-the-server) – incl. [on a home server](#35-on-a-home-server-docker)
4. [Installing the browser extension (Firefox or Chrome)](#4-installing-the-browser-extension-firefox-or-chrome)
5. [Connecting extension and library](#5-connecting-extension-and-library)
6. [Saving stories](#6-saving-stories)
7. [The download queue](#7-the-download-queue)
8. [Whole authors and series](#8-whole-authors-and-series)
9. [Keeping stories up to date: the crawler](#9-keeping-stories-up-to-date-the-crawler)
10. [The library](#10-the-library)
11. [Reading](#11-reading)
12. [Author profiles](#12-author-profiles)
13. [Statistics](#13-statistics) – incl. [how readers receive a story](#131-how-readers-receive-a-story)
14. [Importing your AO3 and FF.net lists](#14-importing-your-ao3-and-ffnet-lists)
15. [Discover: suggestions, searches and exclusions](#15-discover-suggestions-for-you)
16. [Reading on an e-reader or phone](#16-reading-on-an-e-reader-or-phone)
17. [Backups and restoring](#17-backups-and-restoring)
18. [Language](#18-language)
19. [Cloudflare](#19-cloudflare)
20. [Updating Fanshelf](#20-updating-fanshelf)
21. [Troubleshooting](#21-troubleshooting)
22. [Keyboard shortcuts and handy addresses](#22-keyboard-shortcuts-and-handy-addresses)

---

## 1. What Fanshelf is

Fanshelf is your personal, offline fanfiction library for **Archive of Our Own (AO3)** and
**FanFiction.net (FF.net)**. It has two parts that work together:

- **The server** (`fanshelf.py`) runs on your computer. It stores everything in one database, shows the
  library and the reader in your browser at `http://127.0.0.1:7341`, and exports EPUB files. It is only
  reachable from your own computer.
- **The browser extension** (Firefox or Chrome) puts a **📚 Save to Fanshelf** button on AO3 and FF.net and
  does the actual downloading. Because your browser fetches the pages, your AO3 login and FF.net's Cloudflare check work just as
  they do when you browse.

Nothing is sent to any cloud service. Your library lives in `~/.local/share/fanshelf/` (Windows:
`%LOCALAPPDATA%\Fanshelf`).

## 2. Requirements

- **Linux** with systemd (developed on CachyOS/Arch) or **Windows 10/11** (see [3.4](#34-windows)). macOS works by
  starting the server by hand, see [3.3](#33-without-the-service).
- Python 3.9 or newer (`python3 --version`, on Windows `py --version`). No extra packages are needed.
- Firefox 140+ (regular release, Developer Edition or Nightly) **or** Chrome 120+ / a Chromium-based browser
  (Edge, Brave, Vivaldi, Opera). For the Chrome version also Node.js (to build it once).
- For permanent installation of the extension: Node.js/npm and a free addons.mozilla.org (AMO) account.
- Optional: `openssl` (only for HTTPS on the home network; on Windows the one from Git for Windows is found
  automatically).

## 3. Installing the server

### 3.1 Install as a service (recommended)

1. Open a terminal in the server folder, e.g.
   ```bash
   cd /mnt/Programming/workspace_python/Fanshelf
   ./install.sh
   ```
2. The script
   - stops old Fanshelf processes,
   - creates the systemd user service `fanshelf` that runs **directly from this folder** and starts when you
     log in,
   - checks at the end that the right version answers. You should see
     `✓ Fanshelf 4.9.0 is running:  http://127.0.0.1:7341/`.
3. Open `http://127.0.0.1:7341/` in your browser. You see an empty library with three getting-started steps.

The service restarts itself when files in the folder change (auto-reload). You only need to run
`install.sh` again when the service definition changes – or to change the port.

### 3.2 Options for install.sh

| Variable | Effect |
|---|---|
| `FANSHELF_PORT=8000 ./install.sh` | Use a different port (default 7341) |
| `FANSHELF_HARDEN=0 ./install.sh` | Install without the systemd hardening (use this only if the service doesn't start with it) |

Useful service commands:

```bash
systemctl --user status fanshelf     # is it running?
systemctl --user restart fanshelf    # restart
systemctl --user stop fanshelf       # stop
journalctl --user -u fanshelf -e     # log output
```

### 3.3 Without the service

```bash
python3 fanshelf.py --open --auto-reload
```

Options: `--port N` (or `FANSHELF_PORT`), `--data-dir PATH` (or `FANSHELF_DATA`), `--open` (open the library
in the browser), `--quiet` (no request logs), `--auto-reload`, `--host 0.0.0.0` (or `FANSHELF_HOST`: network
mode, see 3.5), `--set-password` (login password for network mode).

### 3.4 Windows

1. Install **Python 3.9 or newer** from [python.org](https://www.python.org/downloads/) – tick
   **“Add python.exe to PATH”** – or in a terminal: `winget install Python.Python.3.12`.
2. Get Fanshelf: `git clone https://github.com/Artorias1909/Fanshelf.git` (or download the ZIP from GitHub and
   unpack it somewhere permanent, e.g. `C:\Users\<you>\Fanshelf`).
3. Double-click **`server\windows\install.bat`**. It
   - finds Python, stops an old Fanshelf,
   - puts a shortcut **Fanshelf** into your Startup folder (`shell:startup`), so it starts when you sign in –
     without a console window and without admin rights,
   - starts it right away, checks the version and opens the library in your browser.
4. Install the browser extension as in [4](#4-installing-the-browser-extension-firefox-or-chrome).

| | Windows |
|---|---|
| Different port | `powershell -ExecutionPolicy Bypass -File server\windows\install.ps1 -Port 8000` |
| No auto-reload | `… install.ps1 -NoAutoReload` |
| Remove the autostart | double-click `server\windows\uninstall.bat` (your library stays) |
| Start by hand (with console) | `py fanshelf.py --open` in the `server` folder |
| Log output | `%LOCALAPPDATA%\Fanshelf\fanshelf.log` (when started without a console) |
| Data | `%LOCALAPPDATA%\Fanshelf` – `library.db`, `config.json`, `backups\` |

Auto-reload works on Windows too: after `git pull` Fanshelf restarts by itself within a few seconds.
The first time the home network access is switched on, Windows asks whether Python may accept connections –
allow it for **private networks** only.

### 3.5 On a home server (Docker)

Fanshelf can live on an always-on machine in your home network. Then you open
`http://<server-ip>:7341` on any device – PC, MacBook, iPhone, tablet – log in, and read. Nothing has to be
installed on the server except Docker; there is **no browser on the server**.

**Who does what**

| | Home server | PC / Mac with the extension | iPhone / tablet |
|---|---|---|---|
| Library, reader, statistics, settings | ✓ (serves them) | ✓ in the browser | ✓ in the browser or as a home-screen app |
| Saving stories, author/series downloads, import, Discover, web search | – | ✓ (the extension downloads, the server stores) | only **Fetch later** (below) |
| Crawler (new chapters) | – | ✓ while the browser is open – one device at a time | – |
| Backups, e-reader access (OPDS, KOReader) | ✓ | | |

AO3 and FF.net are only ever fetched by the extension in your own browser – with your logins and through
Cloudflare checks that only a real browser passes. The server never contacts them.

**Setting it up**

```bash
git clone https://github.com/Artorias1909/Fanshelf.git && cd Fanshelf/server
docker compose -f docker/docker-compose.yml up -d --build
docker compose -f docker/docker-compose.yml exec fanshelf python3 fanshelf.py --set-password
```

The library is stored in `docker/data/` (move an existing `library.db` and `config.json` there before the
first start to take your library along). Instead of `--set-password` you can put `FANSHELF_PASSWORD=…` (at least
8 characters) into the compose file – it is stored as a hash at startup. Changing the password logs out all
browsers.

**Network mode** (`--host 0.0.0.0`, set by the Docker image) changes three things compared with the local
installation: every page and request needs a login (or the extension's token); the server only answers devices
from private networks and VPNs (192.168.x, 10.x, Tailscale's 100.64.x …); and **Settings** gets a
section **Server & devices** with the connected devices and **Log out**. A login lasts 180 days per browser.

**Connecting the extension** (on each PC/Mac): click the Fanshelf icon → **Connect to a server …** → enter
`192.168.2.42` (port 7341 is added for you) → allow access to that address when the browser asks. The
library opens; log in once there and the extension pairs itself. **Fanshelf on this computer** switches back to a
local installation.

**On the iPhone:** open the address in Safari, log in, then **Share → Add to Home Screen** – Fanshelf starts
like an app, without the Safari bars. Reading works fully (see [11](#11-reading) for swiping and tapping).

**Fetch later (iPhone and other devices without the extension).** Paste a story link into the library's search
field and choose **Fetch story … later**, or use the page `/add` (also linked in **Settings → Server & devices**). The story
appears in a **To fetch later** row at the top of the library; the next PC or Mac with the extension that is online
downloads it (within about a minute) and the row empties. Failed attempts show the reason and are retried a few
times. From Safari directly: `/add` explains a bookmarklet and an iOS shortcut (**Share → Fanshelf**).

**The crawler with several computers:** whichever browser checks first takes the turn for 15 minutes; the
others skip in that time, so stories are not checked twice. Checks only run while one of the computers is on
with its browser open.

Never forward port 7341 on your router – for on the go, use a VPN (WireGuard, Tailscale) into your home network.

## 4. Installing the browser extension (Firefox or Chrome)

The extension lives in `/mnt/Programming/workspace_firefox_addons/Fanshelf` (in the repository: `extension/`).
The same code runs in Firefox and in Chrome. Install it in the browser you read AO3/FF.net in – it uses that
browser's logins. For Firefox there are three options (4.1–4.3), for Chrome see 4.4.

### 4.1 Temporarily (to try it out)

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and choose `manifest.json` in the extension folder.

The extension stays until Firefox is closed.

### 4.2 Permanently, signed for you (recommended)

Mozilla signs the extension for free as “unlisted” – it is not published, only you get the file.

1. Log in at https://addons.mozilla.org/developers/addon/api/key/ and create API credentials (a *JWT issuer*
   and a *JWT secret*). Treat them like passwords.
2. In the extension folder:
   ```bash
   cd /mnt/Programming/workspace_firefox_addons/Fanshelf
   npm install
   export WEB_EXT_API_KEY='your JWT issuer'
   export WEB_EXT_API_SECRET='your JWT secret'
   npm run sign
   ```
   Passing the keys as environment variables keeps them out of files. To keep them out of your shell
   history too, start the line with a space (works if your shell ignores such lines) or type them with
   `read -s`.
3. The signed file appears in `web-ext-artifacts/`. Drag it into a Firefox window and confirm the installation.

**Note:** AMO accepts every version number only once. If you change the extension, raise `version` in
`manifest.json` before signing again.

### 4.3 Unsigned (Developer Edition / Nightly only)

In `about:config` set `xpinstall.signatures.required` to `false`, then install the `.xpi` (e.g. from
`npx web-ext build`).

### 4.4 Chrome, Edge, Brave, Vivaldi, Opera

1. Build the Chrome version once (needs [Node.js](https://nodejs.org)):
   ```bash
   cd /mnt/Programming/workspace_firefox_addons/Fanshelf
   npm install
   npm run build:chrome
   ```
   The result is the folder `dist/chrome` inside the extension folder.
2. Open `chrome://extensions` (Edge `edge://extensions`, Brave `brave://extensions`, Opera `opera://extensions`).
3. Switch on **Developer mode** (top right), click **Load unpacked** and choose the folder `dist/chrome`.
4. Optional: pin the Fanshelf icon through the puzzle-piece menu in the toolbar.

The extension stays installed (no signing needed). **After an update** run `npm run build:chrome` again and click
the ↻ button on the Fanshelf card in `chrome://extensions`. Chrome may remind you on start that an extension
runs in developer mode – that is expected.

Everything else works as in Firefox. One technical difference: Chrome stops the extension's background part
when nothing is happening and starts it again when needed (an alarm, a click, a message). Fanshelf keeps it
running while downloads, crawler checks or Discover searches are going on, and continues the queue if Chrome
restarted it.

## 5. Connecting extension and library

1. Make sure the server is running.
2. Open `http://127.0.0.1:7341/` once in the browser with the extension.
3. The extension recognizes the library and connects automatically. Below the toolbar a green dot and
   **Extension connected** appear.
4. Click the Fanshelf icon in the browser toolbar: the popup shows **Connected to 127.0.0.1:7341**.

**If you change the port later**, the extension sees a *different* server. For your safety it does not switch
silently: a notification **Fanshelf: confirm new connection** appears. Open the extension popup and choose
**Connect** (or **Decline** if that wasn't you). A web page cannot answer this question on your behalf.

## 6. Saving stories

1. Open a story on AO3 (`archiveofourown.org/works/…`) or FF.net (`www.fanfiction.net/s/…`).
2. In the bottom right the Fanshelf button appears:

   | Button shows | Meaning |
   |---|---|
   | **📚 Save to Fanshelf** | Not in your library yet |
   | **Saved** | Already saved and up to date (click to download again) |
   | **Update (+3 ch.)** | Saved, but there are 3 new chapters online |
   | **Already saved (FanFiction.net)** | Saved from the other site and recognized as the same story |
   | **Update from AO3 (+N ch.)** | The version on this site is longer than the saved one |
   | **Fanshelf server outdated** | The server is older than the extension – run `./install.sh` (Windows: `install.bat`) |

3. Click it. The button shows **Queued · position N**, then the progress (**Chapter 4 of 20**, percent,
   **about 1 min left**), and finally **Done!**.

You can close the tab, keep browsing or start more downloads – everything runs in the background.

**Updating keeps your reading progress**, favorite flag, shelves, rating and notes.

### Crossposts (same story on AO3 and FF.net)

- **Same title, same author:** recognized automatically and linked – no duplicate.
- **This site has more chapters:** the button offers to update from this site; the longer version becomes the
  main one and the other stays linked.
- **Same title and fandom, but a different author:** the button asks: **Same story** links it,
  **Save separately anyway** creates a new entry.

In the library, linked stories show a small badge such as **+ FF.net**.

### AO3 works for registered users only

Log in to AO3 in your browser first. Otherwise the download fails with *This work is for registered users only –
please log in to AO3.*

## 7. The download queue

Downloads run in **two lanes, one per site**: an AO3 story and an FF.net story download at the same time, but
each site only ever gets one story at a time – this keeps the request rate polite towards AO3 and FF.net. So a
long FF.net download no longer makes your AO3 downloads wait. **Queued · position N** counts per site.

**On AO3/FF.net pages:** below the button there is a collapsible queue list:

- running job with progress bar,
- waiting jobs (✕ removes one),
- finished jobs (↗ opens the story in Fanshelf),
- failed jobs (↻ tries again),
- **Cancel waiting** and **Clear finished** at the bottom.

**In the library:** the download icon in the toolbar (**Download queue**) shows the same list; a small badge
counts the active jobs.

The queue survives a browser restart and continues afterwards. When a bulk download is finished, a
notification sums it up (*saved · skipped · errors*).

## 8. Whole authors and series

### An author's stories

1. Open the author's page – AO3: `archiveofourown.org/users/NAME` (also a single pseud),
   FF.net: `www.fanfiction.net/u/…`.
2. Click **All stories by NAME**. The extension scans all pages of the work list
   (*Looking for stories … page 2/5*).
3. You get a summary, e.g. **42 found · 35 new · 2 with new chapters · 5 up to date**.
4. Click **Queue 37** to download everything that is new or has new chapters.

On FF.net only the author's own stories are included, not their favorites.

### An AO3 series

Open the series page (`archiveofourown.org/series/…`) and click **Download whole series**.

When you save a single AO3 work that belongs to a series, the series information is stored automatically
(part number, total, name).

## 9. Keeping stories up to date: the crawler

The crawler checks your saved stories for new chapters in the background – as long as your browser is open.

**Default schedule**

| Story | Checked |
|---|---|
| In progress | hourly |
| In progress, but no update for a year | at most daily |
| Complete | weekly |
| Deleted online | weekly |

**Change it:** library → **Settings** → **Crawler (look for new chapters)**:

- **Look for new chapters automatically** – on/off
- **Check stories in progress** – every 15 min … daily
- **Check complete stories** – never / daily / weekly / monthly
- **No update for (then at most daily)** – 6 months / 1 year / 2 years
- **Download new chapters right away** – otherwise you are only notified and the card shows **N online**
- **Desktop notification for new chapters**

Click **Save**.

**Check right away:** Fanshelf icon in the browser toolbar → **Check now**.

**Status line:** below the library toolbar you see e.g. *Checked 5 min ago · 40 stories · 2 with new
chapters · 3 due*. If AO3 or FF.net was rate-limited or blocked by Cloudflare, it says *paused: FanFiction.net*
– the crawler tries again after 30 minutes.

**Stories deleted online** get a red **🗑 deleted online – only you have it** badge. Your copy stays.

## 10. The library

Open `http://127.0.0.1:7341/`.

### 10.1 Toolbar

| Element | What it does |
|---|---|
| **Fanshelf** logo | Removes every filter and the search (the sort order stays) and goes to the top – from the other pages it opens the library that way. The small dot next to it: green = extension connected, red = not connected (hover for the crawler state; when it's red, a line below the filters says so) |
| Search box | Searches title, author, fandom and tags as you type |
| **In text** | Switches to full-text search in all chapters (see 10.4) |
| Download icon | **Download queue** |
| Compass icon | **Discover** (section 15) |
| Chart icon | **Statistics** (section 13) |
| Palette icon | **Design** (Classic / Arcane / Starlight), theme (light / sepia / dark) and effects, see 10.6 |
| Gear icon | **Settings**: crawler, backup, home network, privacy, language, import |

### 10.2 Filters and sorting

Click **Filter** to open the filter panel (it stays open or closed as you left it). Every filter you set appears
as a chip next to the button – *Naruto ✕*, *favorites only ✕* – and the button shows how many are on; ✕ on a chip
removes just that one, **Reset all filters** in the panel removes them all (the logo also clears the search). If
nothing is left to show, the list says so with **Show everything**.

The panel has: **All sites**, **All fandoms**, **All authors**, **All series** (or
**Only parts of series**), **Any status** (Complete / In progress / Deleted online), **All shelves** (or
**No shelf**), **Any rating** (★★★★★, 4+, 3+, **Unrated**), **Any reading state** (Unread / Reading / Read /
Dropped), **favorites only**, **only with new chapters**.

Sorting stays next to the Filter button: **Recently added**, **Recently read**, **Recently updated**, **Title A–Z**, **Author A–Z**,
**Length**, **Series & part**, **My rating**.

The counter shows e.g. *120 of 165 stories · 9,800,000 words*.

### 10.3 A story card

Each card shows title, author, fandom, rating, tags, summary (click to expand), chapters, words and status.
On the card you can:

- **Read** / **Continue (ch. 7)** – open the reader,
- download as EPUB,
- **Original ↗** – open the story on AO3/FF.net,
- set the **Reading state**,
- mark as **Favorite** (heart),
- rate it with 1–5 stars (click the same star again to remove the rating),
- write **My note** – something you want to remember about the story,
- put it on **Shelves** (several at once are possible),
- **Delete** it (asks first).

Clicking the author name opens the [author profile](#12-author-profiles); clicking a series badge
(**Part 2/5 · Series name**) shows the series overview with all parts, including missing ones linked to AO3.

### 10.4 Full-text search

1. Tick **In text** next to the search box.
2. Type your term. Several words must all appear; use “quotes” for an exact phrase.
3. The result shows the hits with a short snippet (*12 matches in 4 stories*). A click opens the reader at
   that chapter with the term highlighted.

After the first start on an existing library, the search index is built in the background. Meanwhile you see
*search index is being built (…), simple search meanwhile* – results still work, just slower.

### 10.4a Not in your library? Search the web

The search field also looks on **AO3 and FF.net** – when you want it to. While you type, only your library is
filtered; below the filters a line offers **Search “…” on AO3 and FF.net too**. Press **Enter** (or click the
line) and Fanshelf asks both sites at once: AO3's search (title, author, tags, summary) and FF.net's (title,
summary). The stories you don't have yet appear above your own:

- the best of each site first, mixed; **More results** loads the next page of each site;
- click a **title** to read it in Fanshelf without saving (see 11.1); **Download** saves it;
- what you already have is left out (it's in your library below), what your exclusions hide is folded away
  under *N hidden by your exclusions*; ✕ closes the results.

Paste a **link** to a story (AO3 or FF.net) or type `ao3:12345` / `ffn:12345` and press Enter – it opens right
away in the reader. FF.net's search can't search by author; for an author's stories use their profile. Needs
the extension.

### 10.5 Shelves

Shelves are your own collections (“To read on holiday”, “Comfort reads” …).

- **Create / rename / delete:** shelf filter → **Manage shelves …** → enter a name in **New shelf …** →
  **Create**. Deleting a shelf never deletes stories.
- **Put a story on a shelf:** **Shelves** on the card → tick the shelves.

### 10.6 Designs

**Design** in the toolbar (also on the statistics page) opens a small panel with three designs. Each one has
all three themes – **Light**, **Sepia** and **Dark** – so you get nine looks in total:

| Design | Character |
|---|---|
| **Classic** | The calm, plain look Fanshelf always had. |
| **Arcane** | Magical and medieval: parchment with a paper grain, gold double frames with corner flourishes, wax‑seal buttons, Cinzel headings and EB Garamond text. In the reader every chapter opens with an illuminated initial, scene breaks and chapter dividers become ornaments. Effects: golden motes (dark: embers) drifting upwards and a softly breathing candle glow. Light = parchment, Sepia = aged vellum, Dark = night library. |
| **Starlight** | Night sky: a starry background with a small constellation, aurora colors, cards with a shimmering gradient edge, rounded buttons and the Outfit font. Effects: drifting aurora, twinkling stars and a shooting star now and then. Light = dawn, Sepia = dusk (both with soft floating lights instead of stars), Dark = midnight. |

- **Animated effects** can be switched off with the checkbox in the same panel (or **Aa** → **Effects** in
  the reader). They are switched off automatically if your system asks for reduced motion. In the reader they
  are toned down so they don't distract from the text.
- Design, theme and effects are stored **in this browser** (like the reader settings), so your phone can use a
  different look than your PC. They apply to every page right away, without a flash of the old design.
- The effects only move small layers (no repainting of the page), so they are light on the graphics card.
- The fonts are bundled with Fanshelf (SIL Open Font License, see `web/fonts/OFL.txt`); nothing is loaded from
  the internet.

## 11. Reading

Open a story with **Read** on its card.

Above chapter 1 you see the title, author, summary and one line of key facts (fandom, rating, length, status);
**Details ▾** folds out everything else – source link, language, dates, pairings, tags, characters. Whether
Details is open is remembered.

- **Navigation:** **← Previous** / **Next →** at the bottom, the chapter list at the top, or the ← → arrow
  keys. **← Library** takes you back.
- **On a phone or tablet:** swipe sideways over the text for the next (←) or previous (→) chapter; a tap on the
  right or left edge of the screen turns one screen page down or up. **Aa** → **Swipe & tap** → **Off** switches
  both off.
- **Whole story (endless scroll):** the 📜 button in the top bar (or **Aa** → **View** → **Whole story**)
  shows all chapters one below the other, separated by a divider with *Chapter N of M* and the chapter title.
  Further chapters load as you scroll, in both directions, without moving the text you are reading. The chapter
  list, the progress bar (now for the whole story), bookmarks and your saved position follow along. Click 📜
  again (**Back to chapter view**) to return to one chapter per page – at the same place. Your choice is
  remembered in this browser.
- **Display (“Aa”):** design (Classic / Arcane / Starlight, see 10.6), effects on/off, theme (Light / Sepia / Dark), font, size, width (Narrow / Normal / Wide / Extra wide – about three times Normal, for big screens) and line
  spacing (Tight / Normal / Loose). The settings are remembered.
- **Progress** is saved automatically while you scroll. When you reach the end of the last chapter, the story
  is marked as read.
- **New chapters:** if chapters were added since your last visit, a banner says *3 new chapters since your
  last visit* with **Read from chapter N**; the chapters are marked **new** in the table of contents. If you
  had finished everything before, the reader continues with the new chapters automatically.
- **Series:** at the end of a part you get **Continue with part N: Title →** (or a link to AO3 if that part
  isn't saved).
- **Bookmarks:** press **B** or open the 🔖 panel. Optionally select a passage first – it is saved as a quote.
  Add a note and click **🔖 Bookmark here**. Bookmarks can be edited and deleted in the same panel.
- **Images** from other servers are not loaded automatically (so the image host can't see when you read).
  Click **🖼 Load image from {host}** to show one. To always load them: **Settings** → **Privacy** →
  **always load**.

### 11.1 Reading without saving

Not sure yet whether a story is for you? Read it in Fanshelf first and save it only if you like it.

- Click the **title** of a suggestion in **Discover**, of a web search result or of a work under **Available
  online** in an author's profile. It opens the story in a new tab in Fanshelf's reader – with your design, font and dark mode.
- A notice at the top says **Not saved yet**. Chapters are loaded from the site when you get to them (the
  extension does it with your login, like a normal visit): AO3 sends the whole work at once, FF.net one chapter
  at a time – the next one is fetched in advance while you read. Everything else in the reader works the same,
  except bookmarks.
- **Save to Fanshelf** (top right) adds the story to your library through the normal download queue and then
  switches to the saved story **at the place where you are**. FF.net chapters you already read are not loaded
  again.
- In the library, **Read, not saved** above your stories lists what you opened this way: **Continue**,
  **Save to Fanshelf** or ✕ to forget it. Stories nobody opened for 14 days disappear by themselves.
- Needs the extension (version 4.6.0 or newer). On the home network (phone, e-reader) only saved stories can be
  read.

## 12. Author profiles

Click an author's name on a card (or open `http://127.0.0.1:7341/?author=NAME`). Above the filtered list you
see the profile:

- links to the author's AO3/FF.net pages (**also as:** lists pseuds and the name on the other site),
- numbers: **Stories**, **Words**, **Status**, **Read**, **Series**, **Last update**,
- **Frequent tags** – the author's top **Fandoms**, **Pairings** and **Genre & tags**. Clicking a tag filters
  the author's stories by it; click again (or **✕ Clear tag filter**) to remove it.
- **Available online:** click **Load work list**. The extension reads the author's complete work list and
  shows *42 works online · 30 in your library · 10 missing · 2 with new chapters*. Every missing work appears
  as a preview card with rating, warnings, pairings, characters, tags, summary, words and status, plus a
  **Download** button. **Download all N** and **Update N** queue them in one go. **Reload** refreshes the list.

**✕ Clear filter** closes the profile.

## 13. Statistics

Click the chart icon in the library (or open `/stats`). You find:

- **Overview** – stories, chapters, words (compared with the whole Harry Potter series), total reading time,
  words read, time already read, disk space, average length, authors, fandoms, series, favorites, average
  rating, shelves and bookmarks.
- **Your favorites** – favorite pairing, author, fandom, genre/tag and character. These are weighted: reading,
  favoriting and good ratings count more than merely saving.
- **Reading** – reading status, unread pile, recently opened, started but untouched for 30 days, new chapters
  waiting.
- **Composition** – source, status, rating, length.
- **Most frequent** – pairings, authors, fandoms, tags, characters.
- **Over time** – saved per month, published per year.
- **Records** – longest stories, longest unread, oldest stories, best rated, deleted online.
- **Storage & crawler** – database size, backups, data folder, largest stories, last crawler run.

Hover over a bar to see details.

### 13.1 How readers receive a story

Every card shows a **👍** badge, e.g. **👍 Top 12 %**: how well the story does compared with the other stories
of the same site *in your library*. The numbers come from AO3 (kudos, hits, comments, bookmarks) and FF.net
(reviews, favs, follows); the extension reads them with every download and crawler check, and once a month
for complete stories (**Settings → Reception & evaluation**). Sort by them with **Reception (approval)**.

- **Approval** – AO3: kudos per 100 hits. AO3 counts a hit for every chapter opened, so long stories have fewer
  kudos per hit by nature; they are only compared with stories of a similar length. FF.net shows no views:
  there it is the share of favourites among favs + follows.
- **Engagement** – comments or reviews per chapter. **Worth rereading** – bookmarks per 100 kudos (AO3).
  **Reach** – kudos, or favs + follows.

In the reader, **How readers receive it** (under the details) shows all of it and **What readers say**: click
**Load and evaluate comments**. The extension loads all comments (AO3) or reviews (FF.net) – right away if it
runs on this computer, otherwise on the next crawler run of a PC or Mac with the extension (so it works from the
phone too). Then a **local language model** sums up what readers praise and criticise (●●● many, ●●○ some,
●○○ few), what they talk about and for whom the story is. The author's replies and comments like “update
soon!” are left out.

**Setting up the language model:** the evaluation uses an [Ollama](https://ollama.com) server – for example the
one AnythingLLM uses on your home server. In **Settings → Reception & evaluation** enter its address
(e.g. `http://192.168.2.42:11434`), click **Test connection** and pick a model. The comments go only to that
server. Ollama must accept connections from Fanshelf: if both run on the same machine and Fanshelf runs in
Docker, start Ollama with `OLLAMA_HOST=0.0.0.0` and use the server's address (not `localhost`).
Without a graphics card an evaluation takes a few minutes to half an hour; 3–4B models (e.g. `qwen2.5:3b`) are
faster, 7–8B models (`qwen2.5:7b`, `llama3.1:8b`) more thorough. **Comments per evaluation** limits the work.

Keep in mind: unhappy readers usually stop reading instead of commenting, so criticism is under-represented;
and the model is told to stay spoiler-free, which can't be guaranteed.

## 14. Importing your AO3 and FF.net lists

Bring your existing reading history into Fanshelf: **Settings** → **More** → **Import from AO3/FF.net …**
(or open `/import`).

1. Log in to AO3 and/or FF.net in your browser. For the AO3 history, history must be enabled in your AO3
   preferences.
2. Choose a card:

   | Card | Default effect |
   |---|---|
   | **AO3 history** | Takes over “last opened”; optionally sets a reading status |
   | **AO3: Marked for later** | Puts the stories on the shelf **Later (AO3)** |
   | **FF.net favorites** | Marks the stories as favorite |
   | **FF.net follows** | Puts the stories on the shelf **Follows (FF.net)** |

3. Click **Load list**. You see e.g. *250 found · 180 in your library · 70 missing*.
4. Adjust the options: **Set reading status** (or **don't change**), **mark as favorite**, **Into shelf**, and
   **queue missing ones (70)**.
5. Click **Apply**.

The reading state is **never downgraded** – a story you marked as *Read* stays *Read*.

## 15. Discover: suggestions for you

Open the compass icon in the library (or `/discover`). The page has five tabs. Whatever you already have is
always left out, and your **exclusions** (15.5) apply to every list.

### 15.1 Quick start

1. Under **Starting points** Fanshelf lists your favorite **Pairings**, **Tags** and **Fandoms** from your AO3
   stories, weighted by what you read, favorite and rate. Pick up to four.
2. Set **complete only**, **at least words**, **sorted by** and **Pages per starting point**.
3. Click **Find suggestions**. Stories found via several starting points come first (**found via:** …).

### 15.2 AO3 search

Build your own AO3 search:

| Field | Meaning |
|---|---|
| **Tags (all must occur)** | Type a pairing, character, fandom or tag and press Enter. The first one picks the AO3 page, all others must occur as well (e.g. *Harry Potter/Hermione Granger* + *Time Travel*). While you type, suggestions come from your library and – with extension 4.4 – from AO3 itself. |
| **also exclude** | Tags that should not occur in *this* search (in addition to your exclusions). |
| **main pairing must be** | Only stories where this is the *main* pairing (the pairing the author lists first). Side pairing → hidden. |
| Status, Crossovers, words from/to, at least kudos, Language, updated within, sorted by, pages | AO3's own filters. |
| **Search term** | AO3's “search within results” (title, summary, tags). |

**Search** shows the results; **Save search …** stores it (15.4).

### 15.3 FF.net

FF.net has no tags, so there are two ways:

- **Browse a fandom:** pick the fandom (FF.net fandoms of your library are listed; **Other …** takes the
  address of any FF.net fandom page). Fanshelf loads FF.net's own filters for it: sort, time range, genre,
  2nd genre, **without genre**, language, rating, length, status, **up to four characters** (tick **as a
  pairing** so they must be paired), **without characters** (optionally a whole pairing) and world.
- **Keyword search:** FF.net's search in title and/or summary, optionally limited to the chosen fandom, with
  crossover, status, rating, length, language and sort.

Under **Fanshelf also checks** you add rules FF.net can't do itself: **main pairing must be** (FF.net lists
pairings in square brackets – the first bracket counts as main), **at least one of these words** and **none of
these words** in title/summary, a word range and **complete only**.

### 15.4 Saved searches

**Save search …** under the AO3 or FF.net search asks for a name and offers **Check regularly and report new
hits**. In the tab **Saved searches** you can run, edit (load into the form; **Save changes** or **Save as a
new search**) and delete them, and choose how often they are checked (daily / weekly / monthly).

With **report** on, the extension checks one due search per crawler run (while your browser is open). New stories
since the last check give a notification **Fanshelf: new suggestions (N)** – a click opens the search; new hits
are marked **NEW** and the tab shows how many are new. The very first run only sets the starting point.

### 15.5 Exclusions (your taste profile)

Everything here applies to all suggestions – on AO3 it is built into the search address (so each page brings
more fitting stories), on FF.net Fanshelf checks it itself. Changes are saved immediately.

| Section | What it does |
|---|---|
| **Categories** | AO3 categories, e.g. **M/M (slash)** or **F/F (femslash)**. FF.net has no categories – with the tick below, words like “slash”, “yaoi”, “M/M” in an FF.net summary count, while “no slash” doesn't. |
| **Pairing rules** | e.g. *Ginny Weasley/Harry Potter* → **never show**; *Ron Weasley/Hermione Granger* → **not as main pairing** (fine as a side pairing); *Harry Potter/Hermione Granger* → **not as side pairing** (only if it's the main pairing). Order doesn't matter, AO3 and FF.net names match (“Harry P.” = “Harry Potter”), `*` means anyone else (*Draco Malfoy/\** = every pairing with Draco). **Counts as main pairing:** the first, or the first 2–3 pairings. |
| **Ratings**, **Warnings** | e.g. Explicit, Major Character Death. FF.net's M counts as Mature, K/K+ as General. |
| **Tags**, **Characters**, **Fandoms** | Exact tags (AO3 tags, FF.net genres); characters also inside pairings; fandom names are matched loosely (“Naruto” = “Naruto (Anime & Manga)”). |
| **Keywords** | Whole words in title, summary and tags (“no mpreg” doesn't count). |
| **Only these languages** | Empty = all. |
| **More** | **at least words**; **hide works in progress without an update for** 6 months / 1 / 2 years; **Also hide in authors' “Available online”**. |
| **Not interested** | Stories you dismissed with ✕ – **Show again** brings one back. |

**Right from the results:** click a pairing, tag or character chip on a card → **never show** / **not as main
pairing** / **not as side pairing** (pairings) or **Always exclude …** (tags, characters). **✕** on a card means
*not interested*. Hidden stories are listed under **N hidden (…) – show**, each with the reason.

The author profile's **Available online** list folds excluded works away under **N hidden (exclusions) –
show** (switch this off under **More**).

> The FF.net search, AO3 tag suggestions and the background check of saved searches need the Fanshelf
> extension **4.4.0** or newer; with an older one the page says so, AO3 searches still work.

## 16. Reading on an e-reader or phone

Fanshelf can make your library **readable** on your home network – for KOReader, Moon+ Reader or a phone
browser.

### 16.1 Switch it on

1. **Settings** → **Reading on your home network (e-reader, phone)**.
2. Tick **Enable read access on the home network (read-only, with password)**. Optionally change the
   **Port** (default 7342) and tick **encrypted (HTTPS, self-signed certificate)**.
3. Click **Save**. The settings now show the addresses (**In the browser**, OPDS), **User** and **Password**.

What the home network access can and cannot do:

- read only – nothing can be changed, deleted or downloaded from AO3; the one exception is your **reading
  progress** while **Sync reading progress** is ticked (see 16.5),
- always password-protected,
- answers only devices on private networks (your Wi-Fi), never the internet.

### 16.2 Firewall

If your devices can't connect, allow the port in your firewall – **only** for your home network:

```bash
# ufw
sudo ufw allow from 192.168.0.0/16 to any port 7342 proto tcp
# firewalld
sudo firewall-cmd --zone=home --add-port=7342/tcp --permanent && sudo firewall-cmd --reload
```

Adjust `192.168.0.0/16` to your network if needed.

On **Windows** the firewall asks the first time the access is switched on – choose **Private networks** only.
If you clicked it away, add the rule in an administrator PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Fanshelf (home network)" -Direction Inbound -Protocol TCP -LocalPort 7342 -Profile Private -Action Allow
```

### 16.3 Add the catalog to your e-reader

- **KOReader:** Search (magnifier) → **OPDS catalog** → **+** → enter the OPDS address from the settings,
  user and password.
- **Moon+ Reader:** **Net Library** → **Add** → OPDS address, user, password.
- **Phone browser:** open the **In the browser** address and log in with user and password.

The catalog offers lists (new, unread, reading, favorites, all), your shelves, fandoms and a search; each
entry downloads as EPUB.

### 16.4 HTTPS

The certificate is made with `openssl`. On Windows Fanshelf uses the copy that comes with
[Git for Windows](https://git-scm.com/download/win); without it, switching on HTTPS shows “openssl not found”.

With HTTPS on, the browser warns about the certificate the first time. Compare the fingerprint shown under
**Certificate (SHA-256)** in the settings and accept it. Some e-reader apps refuse self-signed certificates –
then leave HTTPS off and use the access only in your own Wi-Fi.

**Never open this port to the internet** (no port forwarding on the router). On the go, use a VPN into your
home network (WireGuard, Tailscale).

### 16.5 Syncing reading progress between PC, phone and e-reader

With **Sync reading progress (reader on the home network, KOReader, Readest …)** ticked (it is on by default),
Fanshelf keeps one reading position per story, no matter where you read:

- **Phone browser at home:** the reader saves your position just like on the PC.
- **Reading apps, also offline:** KOReader and apps that speak KOReader's sync protocol report their position
  to Fanshelf. You can leave the house, keep reading without any connection, and the app reports the new
  position once it reaches Fanshelf again (on your Wi-Fi or via VPN).

**Which app on which device**

| Device | App |
|---|---|
| Android | KOReader (built in), or Readest / Koodo Reader |
| iPhone / iPad | Readest, Koodo Reader or Everbound (KOReader itself is not available for iOS) |
| Kobo, PocketBook, Kindle (jailbroken) | KOReader |

**Set it up in KOReader (once)**

1. Add the OPDS catalog (16.3) and download the stories you want to take along **from that catalog**. Only
   books downloaded from Fanshelf are recognized – a copy from elsewhere has a different fingerprint.
2. Open a book, then **Tools** (wrench) → **Progress sync** → **Custom sync server** and enter the address
   shown under **Sync server for reading apps** → **Server** in Fanshelf's settings, e.g.
   `http://192.168.178.20:7342`.
3. In the same menu choose **Register / Login** and then **Login** (not **Register**) with **User** and
   **Password** from Fanshelf's settings.
4. Optionally enable automatic sync in the same menu, so KOReader reports while you turn pages and asks
   for the latest position when you open a book.

**Other apps (Readest, Koodo Reader, Everbound):** look for **KOReader Sync** in the app's sync settings and
enter the same server, user and password. Download the books through the app's OPDS feature (same OPDS
address).

**How conflicts are handled:** the position reported last wins. If you read on another device in between,
the reader on the PC tells you when you open the story – e.g. *Continued on KOReader 2 h ago – you are at
chapter 12 now.* – and offers **Back to chapter 9 (where you were here)**. In the other direction, your
reading app gets Fanshelf's position when it asks (KOReader then asks whether to jump there, depending on its
settings).

**Good to know**

- The chapter is always exact; the place within a chapter is matched to the paragraph.
- Reaching the end of a complete story on the device marks it as **Read** in Fanshelf.
- When a story gets new chapters, download it again from the catalog to read them on the device. The
  position syncs with both the old and the new file.
- The settings show which devices reported last (**Last reported: …**).
- Don't want any of this? Untick **Sync reading progress** – then the home network access is strictly
  read-only again.

## 17. Backups and restoring

**Automatic:** every day a copy `library-YYYY-MM-DD.db` is written to `~/.local/share/fanshelf/backups/`
(Windows: `%LOCALAPPDATA%\Fanshelf\backups\`).
The last 7 are kept.

**Settings** → **Backup**:

- **Back up automatically every day** – on/off
- **Backups to keep** – 1 to 60
- **Back up now** – immediately; the line below shows *Last backup: … · N kept*

**Restore a backup:**

```bash
systemctl --user stop fanshelf
cd ~/.local/share/fanshelf
cp library.db library.db.before-restore          # keep the current state, just in case
cp backups/library-2026-11-27.db library.db      # the backup you want
rm -f library.db-wal library.db-shm             # remove leftovers of the old database
systemctl --user start fanshelf
```

**Moving to a new computer:** copy the whole folder `~/.local/share/fanshelf/` (Windows:
`%LOCALAPPDATA%\Fanshelf`) with Fanshelf stopped. It works across systems, e.g. from Linux to Windows.
Then open the library once so the extension connects – confirm the new connection in the popup if asked.

### 17.1 New versions

Once a day Fanshelf asks GitHub whether a new version has been released. If so, a notice in the library says
*Fanshelf 4.8.0 is out (you have 4.7.0)* with **What's new** and how to update – `git pull` in the Fanshelf folder
if you installed it with git (the server restarts by itself), otherwise download the new version and replace the
program files; your library stays where it is. **Later** hides the notice until the next version. A new version of
the extension is announced the same way (sign it again for Firefox, `npm run build:chrome` + ↻ for Chrome).

Only the list of versions is fetched – GitHub sees your IP address like with any page visit; nothing about your
library is sent. The first time, the library explains this with **Got it** / **Switch off**. Later: **Settings** →
**Privacy** → *Tell me about new versions* (on/off) and **Check now**.

## 18. Language

**Settings** → **Language** → English or Deutsch → **Save**. The library reloads; the button on AO3/FF.net,
the popup, notifications and EPUB labels switch as well.

## 19. Cloudflare

FF.net (and sometimes AO3) occasionally shows a Cloudflare check (“Just a moment…”). Fanshelf never bypasses
it; it does what you would do by hand:

1. The blocked page is opened in **a separate background tab**. Your own tabs are never reloaded.
2. Usually the browser passes the check on its own within seconds, and the download continues – FF.net from the
   first missing chapter, so nothing is fetched twice. The button shows *Cloudflare check – reloading the page
   (attempt 1/2) …*.
3. If Cloudflare wants a click, a notification **Fanshelf: FanFiction.net needs a confirmation** appears after
   about 45 seconds. Click it, confirm the check in the tab that comes to the front, and the download continues
   by itself (it waits up to 5 minutes).
4. The helper tab closes afterwards unless you are looking at it.

Each download gets up to two such restarts. The crawler tries once silently and otherwise pauses the site for
30 minutes.

If it keeps failing: open FF.net in a normal tab, pass the check by hand, then click ↻ on the failed job.

## 20. Updating Fanshelf

- **Server:** replace or edit the files in the server folder. The service notices the change and restarts by
  itself within a few seconds. Run `./install.sh` again only if the release notes say so.
- **Extension:** temporary installation → **Reload** in `about:debugging`. Signed installation → raise the
  version in `manifest.json`, run `npm run sign` again and install the new `.xpi`.
- If the button says **Fanshelf server outdated**, the server is older than the extension: run `./install.sh` (Windows: `install.bat`)
  in the server folder, then click the button to check again.

See `CHANGELOG.md` for what changed in each version.

## 21. Troubleshooting

| Problem | Solution |
|---|---|
| The library doesn't open | `systemctl --user status fanshelf`. If it isn't running: `journalctl --user -u fanshelf -e` for the reason. If it fails because of hardening: `FANSHELF_HARDEN=0 ./install.sh`. **Windows:** run `install.bat` again – it says whether Fanshelf answers; the reason is in `%LOCALAPPDATA%\Fanshelf\fanshelf.log`, or start `py fanshelf.py` in the `server` folder to see it directly. |
| No button on AO3/FF.net | The button only appears while the server is running and the extension is connected. Open the library once, check the popup. On FF.net use `www.fanfiction.net` – `m.fanfiction.net` isn't supported. |
| **Extension not connected** in the library | Reload the library page. Check that the extension is installed and enabled. If the popup asks to confirm a new connection, choose **Connect**. |
| **Fanshelf server outdated** | Run `./install.sh` in the server folder (it stops old processes, e.g. a leftover manual start). |
| *This work is for registered users only* | Log in to AO3 in your browser and retry (↻). |
| *Cloudflare check could not be solved* | Open the site in a normal tab, pass the check, retry (↻). See section 19. |
| *Too many requests* | AO3/FF.net is rate-limiting. Wait a while; the crawler pauses by itself for 30 minutes. |
| Import says *Not logged in* | Log in to the site in your browser and click **Load list** again. AO3 history: enable it in your AO3 preferences. |
| Crawler doesn't run | It only runs while your browser is open. Check **Settings** → **Look for new chapters automatically**. **Check now** in the popup forces a run. |
| Chrome: no button / old behavior after an update | Run `npm run build:chrome` in the extension folder and click ↻ on the Fanshelf card in `chrome://extensions`. Under **Details → Site access** it must be allowed on AO3, FF.net and 127.0.0.1 (the default). |
| E-reader can't connect | Is read access enabled (address shown in settings)? Same Wi-Fi? Firewall port open (16.2)? With HTTPS: does the app accept self-signed certificates? Try without HTTPS. |
| KOReader: *Unauthorized* / login fails | Use **Login**, not **Register**. User and password exactly as shown in the settings; **Sync reading progress** must be ticked. |
| Reading position doesn't sync | Was the book downloaded from Fanshelf's OPDS catalog? Only those are recognized. Is the device on your Wi-Fi (or VPN)? With HTTPS on, some apps refuse the self-signed certificate – try without HTTPS. |
| Full-text search finds nothing yet | The index is still being built after the first start – wait a few minutes. |
| Port 7341 is taken by something else | `FANSHELF_PORT=7351 ./install.sh` (Windows: `install.ps1 -Port 7351`), open the library at the new address and confirm the new connection in the extension popup. |
| A story was deleted online | Nothing to do – your copy stays and is marked **deleted online**. |
| Something broke after an update | Restore yesterday's backup (section 17) and report the problem with server and extension version. |

Where to find logs:

- Server: `journalctl --user -u fanshelf -e` (Windows: `%LOCALAPPDATA%\Fanshelf\fanshelf.log`)
- Extension: `about:debugging` → Fanshelf → **Inspect** → Console

## 22. Keyboard shortcuts and handy addresses

| Where | Key | Action |
|---|---|---|
| Reader | ← / → | Previous / next chapter (in **Whole story**: jump to it) |
| Reader | B | Open bookmarks panel |

| Address | Page |
|---|---|
| `http://127.0.0.1:7341/` | Library |
| `http://127.0.0.1:7341/?author=NAME` | Library filtered to an author with profile |
| `http://127.0.0.1:7341/read?id=N` | Reader for story N |
| `http://127.0.0.1:7341/stats` | Statistics |
| `http://127.0.0.1:7341/import` | Import |
| `http://127.0.0.1:7341/discover` | Discover |
| `http://127.0.0.1:7341/opds` | OPDS catalog |

**Your data:** `~/.local/share/fanshelf/` (Windows: `%LOCALAPPDATA%\Fanshelf`) – `library.db` (library), `config.json` (connection tokens – keep
private), `backups/`, `tls/` (only with HTTPS).

More background: [Security](SECURITY.md) · [Architecture](ARCHITECTURE.md) · [Changelog](../CHANGELOG.md)
