# Fanshelf – browser extension (Firefox and Chrome)

Companion to the Fanshelf server (`workspace_python/Fanshelf`). The extension does two things:

1. **Download button** on story pages of AO3 and FanFiction.net (bottom right). It only appears while the
   server is running.
2. **Crawler** in the background: every 5 minutes it asks the server which stories are due and checks them for
   new chapters. New chapters are downloaded right away (can be turned off), optionally with a desktop
   notification.

It runs in **Firefox** (Manifest V2, `manifest.json`) and in **Chrome** and Chromium-based browsers – Edge, Brave,
Vivaldi, Opera – (Manifest V3, built from the same sources into `dist/chrome`, see [Chrome](#chrome)).

Requests go through your browser, i.e. with your cookies and your Cloudflare clearance. That is why this also works
on FanFiction.net.

Step-by-step instructions for everything below: the [User Guide](../../workspace_python/Fanshelf/docs/USER_GUIDE.md)
in the server folder.

## Download queue

All downloads run centrally in the extension in **two lanes: one for AO3, one for FF.net**. Both lanes run at
the same time, so a slow FF.net download (pauses between chapters, Cloudflare) no longer holds up AO3. Within a
site it stays **strictly one after another** – no site gets more requests than before. You can click **Save to
Fanshelf** in as many tabs as you like:

- The button shows live “Queued · position 2” (the position counts per site), then progress with percent and time left, then “Done!”. This
  works in every tab, even if the download was started from another one.
- Below the button there is a **collapsible queue**: what is running (with progress bar), what is waiting
  (✕ to remove), what is done (↗ open), errors (↻ try again), plus **Cancel waiting** and **Clear finished**.
  On other AO3/FF.net pages the widget appears while downloads are running.
- The queue survives a browser restart and continues afterwards.
- Pages are fetched through an open AO3 or FF.net tab (same cookies and Cloudflare clearance as when
  browsing). If none is open, the extension fetches directly.
- The crawler also queues the updates it finds and pauses while the queue is working.
- If the same story is being saved from both sites at the same time (crosspost), the second one is linked to
  the first instead of creating a duplicate; the longer version wins.

## Author and series downloads

- **AO3 author page** (`/users/NAME`, also individual pseuds): the button **All stories by NAME** scans all
  pages of the work list and then shows e.g. “42 found · 35 new · 2 with new chapters · 5 up to date”.
  A second click (**Queue 37**) queues them.
- **FF.net author page** (`/u/…`): only the author's own stories, not their favorites.
- **AO3 series page** (`/series/…`): **Download whole series**.
- Crossposts you already have from the other site are recognized during download, linked and skipped. A
  summary notification appears at the end.

## Connection to the library

`pair.js` runs on the Fanshelf library page and acts as a bridge (via `window.postMessage`, same origin only
and only a fixed list of commands). Through it, the library shows the queue live, loads authors' online work
lists (AO3: all pages of `/users/NAME/works`, FF.net: `/u/ID`), imports your lists and finds suggestions.

## Crossposts (AO3 ↔ FanFiction.net)

Before you save, the button compares the story with your library, including the other site:

- **Same title and same author:** the story is linked automatically as the same one and the button shows
  “Already saved (FanFiction.net)”. No duplicate is created.
- **More chapters on this site:** “Update from AO3 (+N ch.)” takes over the longer version. Your reading
  progress is kept and the other site stays linked.
- **Shorter version:** it is only linked; the stored longer version stays.
- **Same title and fandom, different author:** the button asks. **Same story** links it, **Save separately
  anyway** creates a separate story.

Linked sites show up in the library as a small badge (e.g. “+ FF.net”). The crawler checks the primary source.

An old Fanshelf userscript (Violentmonkey), if still installed, is hidden on the page. Better uninstall it anyway.

## AO3 series

When you save an AO3 work that is part of a series, the button also loads the series page (all parts in the
right order, total count, status). The crawler does this once for older stories and refreshes series info at
most once a week.

## What is checked when?

The server decides; adjustable in the library under **Settings**:

| Story | Default |
|---|---|
| In progress | hourly |
| In progress, but no update for over a year | at most daily |
| Complete | weekly (or never) |
| Deleted online | weekly (in case it comes back) |

Per run the crawler checks at most 40 stories, with 4–8 s between them. On a rate limit (429) or a Cloudflare
check that cannot be solved, the affected site is paused for 30 minutes; the story stays due and is checked
again afterwards. Works deleted online get a red “deleted online – only you have it” badge.

The crawler only runs while the browser is open.

## Import and Discover

The library also uses the extension for two pages:

- **Import** (`/import`): reads your AO3 history, “Marked for Later”, your FF.net favorites and follows – with
  your login in the browser. You need to be logged in to AO3 or FF.net; for the AO3 history, it must be
  enabled in your AO3 preferences.
- **Discover** (`/discover`): loads AO3 tag and search pages, FF.net fandom lists and FF.net's keyword search (only these
  addresses are accepted, 1–5 pages), FF.net's filter choices for a fandom and AO3's tag autocomplete. Saved
  searches with “report” are checked by the crawler – one per run – and new stories give a notification.

## Read before saving

The reader can open a story that isn't saved (`/read?site=…&sid=…`). It asks the extension (`preview`) for the
chapters it needs: AO3 the whole work in one request, FF.net one chapter page at a time (at least 1.5 s apart,
the next one in advance). They are stored temporarily on the server (`/api/previews…`). When the story is then
saved, the queue takes the FF.net chapters already loaded from there (`seed`) instead of loading them again.

## Connection and security

The first connection to the library happens automatically. If the extension later wants to connect to a
**different** Fanshelf server (different port, new token), a notification appears and you confirm or decline
in the popup (**Connect** / **Decline**). This way a foreign program pretending to be Fanshelf on localhost
cannot silently take over the connection. A web page cannot confirm this on your behalf.

## Cloudflare

FanFiction.net (sometimes AO3 too) occasionally puts a Cloudflare check in between. The extension does not
bypass it – it automatically does what you would do by hand:

1. It opens the blocked page in **its own background tab**. Your open tabs are never reloaded.
2. The browser usually solves the check there by itself. Then the download continues – on FF.net from the first
   missing chapter.
3. If Cloudflare wants a click from you, a notification appears after about 45 seconds. Clicking it brings
   the tab to the front; after you confirm, everything continues on its own (it waits up to 5 minutes).
4. The tab closes again afterwards, unless you are looking at it.

There are up to two such restarts per download. The crawler tries once per run silently, without asking you,
and otherwise pauses for 30 minutes as before.

## Installation

### Firefox

**To try it out** (until Firefox restarts):
`about:debugging#/runtime/this-firefox` → *Load Temporary Add-on…* → choose `manifest.json`.

**Permanently** (signed, for you only, free):
1. Create API credentials at https://addons.mozilla.org/developers/addon/api/key/.
2. Sign – pass the credentials as environment variables so they don't end up in your shell history or in files:
   ```bash
   npm install
   export WEB_EXT_API_KEY=…  WEB_EXT_API_SECRET=…
   npm run sign
   ```
3. Open the generated `.xpi` from `web-ext-artifacts/` in Firefox (or drag & drop it) and install it.

Alternative without signing: Firefox Developer Edition or Nightly with `xpinstall.signatures.required = false`
in `about:config`.

### Chrome

```bash
npm install
npm run build:chrome      # → dist/chrome
```

`chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`, Opera: `opera://extensions`) →
switch on **Developer mode** → **Load unpacked** → choose `dist/chrome`. After changes: build again and press ↻
on the extension's card. `npm run pack:chrome` also writes `dist/fanshelf-chrome-<version>.zip`.

### Connect

Start Fanshelf and open the library (`http://127.0.0.1:7341`) once in the browser with the extension. The extension reads
the server address and token there and connects automatically. Afterwards a green dot appears in the library
and the extension popup says “Connected to 127.0.0.1:7341”.

**Fanshelf on a home server:** popup → **Connect to a server …** → enter the server's address (e.g.
`192.168.2.42`; port 7341 is added) → allow access when the browser asks. The library opens; log in there and the
extension pairs itself – only with that address (the permission is optional and asked for exactly that origin;
`pair.js` is registered there at runtime). The extension then also downloads stories marked **to fetch later**
on other devices, and takes turns with other computers for the crawler. **Fanshelf on this computer** switches
back.

## Chrome

One codebase, two manifests. `scripts/build-chrome.js` copies the sources unchanged into `dist/chrome` and adds:

| | Firefox (`manifest.json`, MV2) | Chrome (`dist/chrome/manifest.json`, MV3, generated) |
|---|---|---|
| Background | persistent background page | service worker `background-sw.js` → `importScripts()` of the same scripts |
| HTML parsing in the background | the page's `DOMParser` | `vendor/dom.js`: [linkedom](https://github.com/WebReflection/linkedom)'s `DOMParser`, bundled with esbuild (a service worker has no DOM) |
| Toolbar button | `browser_action` | `action` |
| Host permissions | in `permissions` | in `host_permissions` |
| Icons | SVG | PNG 16/32/48/128 (`icons/`, rendered from `icon.svg`) |

Shared code lives in `lib/compat.js` (loaded first everywhere):

- `browser.*` falls back to `chrome.*` (Chrome's MV3 APIs return Promises, like Firefox's).
- **Messages:** `FanshelfMsg.listen(handler)` answers through `sendResponse` + `return true` – the way that works
  in both browsers (a listener returning a Promise only works in Firefox). Errors travel as
  `{__fanshelfError}` and are thrown again by `FanshelfMsg.send` / `sendTab`.
- **Service worker lifetime:** Chrome stops an idle worker after ~30 s. `background.js` loads its configuration on
  every start (`configReady`; messages, alarms and notification clicks wait for it), creates the crawler alarm only
  if it is missing, and keeps the worker alive while the queue, the crawler or a Discover search is busy. The queue
  is persisted anyway and resumes after a restart.

## Language

Button, popup and notifications follow the language set in Fanshelf's settings (English/German).

## Development

```bash
npm install
npm test        # parsers (jsdom and linkedom), crawler, Cloudflare, end-to-end, Chrome build; finds the server in ../server or
                # ../../workspace_python/Fanshelf, else set FANSHELF_SERVER (and FANSHELF_PYTHON if needed)
npm run lint
npm run dev     # starts a test Firefox with the extension
npm run build:chrome   # Chrome version → dist/chrome (pack:chrome: plus a zip)
```

| File | Purpose |
|---|---|
| `lib/compat.js` | Firefox/Chrome compatibility: `browser` alias, messaging, environment |
| `scripts/build-chrome.js` | Builds the Chrome version (MV3 manifest, service worker, bundled DOMParser, zip) |
| `background.js` | Server connection, messages (`MESSAGES`), tab proxy, notifications, pairing confirmation |
| `lib/queue.js` | Download queue (one lane per site, persisted, live status, Cloudflare retries) |
| `lib/crawler.js` | Crawler: check due stories, queue updates, pause on rate limits |
| `lib/cfrecover.js` | Cloudflare recovery through a background tab |
| `lib/parsers.js` | Parsers and downloaders for AO3 and FF.net (button, crawler, author lists, import lists) |
| `lib/button-ui.js` | Floating button + queue list (Shadow DOM) |
| `lib/i18n.js` | English/German strings |
| `content.js` | Page logic: matching, crossposts, author/series scan |
| `pair.js` | Automatic pairing + bridge to the library |
| `popup/` | Status, **Check now**, pairing confirmation |

Tests: `tests/test_parsers.js` (parsers), `tests/test_crawler.js` (crawler), `tests/test_cloudflare.js`
(Cloudflare recovery), `tests/test_e2e.js` (several tabs + background + library pages + real server, via
`tests/harness.js`; its message mock behaves like Chrome, so a listener that only works in Firefox fails),
`tests/test_chrome.js` (builds `dist/chrome` and runs its service worker without a DOM, with `chrome.*` only,
against a real server: pairing, errors, a download, Discover). `FANSHELF_DOM=linkedom node tests/test_parsers.js`
runs the parser tests with the Chrome DOM (`npm test` does both).

In depth (message protocol, queue, crawler, security): `docs/ARCHITECTURE.md` in the server folder.

Before signing after changes, bump the version in `manifest.json` – AMO accepts each version number only once.

Code, comments and documentation are in English.
