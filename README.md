# Fanshelf

A local fanfiction library for **AO3** and **FanFiction.net**: a small Python server (library, reader, EPUB,
OPDS catalog, KOReader sync) plus a Firefox extension (one-click download, background crawler).

| Folder | What it is | Docs |
|---|---|---|
| [`server/`](server/) | Python ≥ 3.9 server, standard library only, web interface in `server/web/` | [README](server/README.md) · [User Guide](server/docs/USER_GUIDE.md) · [Architecture](server/docs/ARCHITECTURE.md) |
| [`extension/`](extension/) | Firefox extension (Manifest V2) | [README](extension/README.md) |

Changes: [server/CHANGELOG.md](server/CHANGELOG.md).

## Quick start

```bash
cd server && ./install.sh          # installs and starts the server as a user service (http://127.0.0.1:7341)
cd ../extension && npm install     # only needed for tests, building and signing
```

Install the extension as described in the [User Guide](server/docs/USER_GUIDE.md#4-installing-the-firefox-extension).

## Tests

```bash
cd server && python3 -m unittest discover -s tests
cd extension && FANSHELF_SERVER=../server npm test    # parser, crawler, Cloudflare and end-to-end tests against a real server
```
