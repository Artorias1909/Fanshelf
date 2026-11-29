# Fanshelf

A local fanfiction library for **AO3** and **FanFiction.net** – for Linux and Windows: a small Python server (library, reader, EPUB,
OPDS catalog, KOReader sync) plus a Firefox extension (one-click download, background crawler).

| Folder | What it is | Docs |
|---|---|---|
| [`server/`](server/) | Python ≥ 3.9 server, standard library only, web interface in `server/web/` | [README](server/README.md) · [User Guide](server/docs/USER_GUIDE.md) · [Architecture](server/docs/ARCHITECTURE.md) |
| [`extension/`](extension/) | Firefox extension (Manifest V2) | [README](extension/README.md) |

Changes: [server/CHANGELOG.md](server/CHANGELOG.md).

## Quick start

**Linux**

```bash
cd server && ./install.sh          # installs and starts the server as a user service (http://127.0.0.1:7341)
```

**Windows 10/11** – needs [Python 3.9+](https://www.python.org/downloads/) (tick “Add python.exe to PATH”)

1. Download this repository (green **Code** button → *Download ZIP*, or `git clone`) and unpack it somewhere permanent.
2. Double-click **`server\windows\install.bat`** – Fanshelf starts, opens in your browser and from now on starts
   when you sign in. `uninstall.bat` next to it removes the autostart (your library stays).

**macOS / by hand:** `cd server && python3 fanshelf.py --open`

**Extension:** `cd extension && npm install` is only needed for tests, building and signing.

Install the extension as described in the [User Guide](server/docs/USER_GUIDE.md#4-installing-the-firefox-extension).

## Tests

```bash
cd server && python3 -m unittest discover -s tests     # Windows: py -m unittest discover -s tests
cd extension && npm test                               # parsers, crawler, Cloudflare and end-to-end tests against a real server
```

The same tests run on every push on Linux, Windows and macOS (GitHub Actions), plus a real run of the Windows
installer.
