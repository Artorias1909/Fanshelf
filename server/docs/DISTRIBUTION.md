# Fanshelf for others – what it would take

As of 4.1, Fanshelf runs very well on **one** computer (Linux, Firefox, terminal skills). For others to use it
without help, these hurdles need to be cleared – sorted by effort and impact.

## Today's hurdles

| Hurdle | Why it's a problem |
|---|---|
| Server via `git clone` + `install.sh` | Needs a terminal; Linux (systemd) and, since 4.5, Windows (`windows\install.bat`) |
| Extension self-signed as “unlisted” | Others have to accept a `.xpi` from you; no automatic updates |
| Paths tailored to your folder layout | Solved in 4.5: the tests find `../server` (repository) or `workspace_python/…`, or use `FANSHELF_SERVER` |
| Data folder follows the Linux pattern | Done for Windows in 4.5 (`%LOCALAPPDATA%\Fanshelf`); macOS would want `~/Library/Application Support` |
| Autostart only via systemd | Windows done in 4.5 (Startup folder); macOS (launchd) is missing |
| Firefox only | Solved in ext 4.5: the same sources also build a Chrome version (Manifest V3, `npm run build:chrome`); it is loaded unpacked in developer mode – the Chrome Web Store would be the next step (one-time $5 developer fee, review) |

## Recommended path

### Stage 1 – publish (little effort, big impact)

1. **One shared repository** (e.g. `fanshelf/` with `server/` and `extension/`) instead of two folders with
   fixed relative paths. Test harness and `package.json` then point to `../server`.
2. **Choose a license** (e.g. MIT, or GPL-3.0 like FanFicFare) and add screenshots to the README.
3. **Keep test data neutral** (done: no real pseudonyms in tests anymore).
4. **CI** (GitHub Actions): `python -m unittest` on Python 3.9–3.13, `npm test`, `web-ext lint` on every push.
5. **Submit the extension to AMO as “listed”.** Benefits: one-click install, automatic updates, trust through
   Mozilla's review. The privacy policy is simple (no data collection; `data_collection_permissions: none` is
   already set). Alternative: distribute it yourself with `browser_specific_settings.gecko.update_url` (your own
   `updates.json`, e.g. on GitHub Releases).
6. **Server as a Python package** (`pyproject.toml`, command `fanshelf`): `pipx install fanshelf` – no cloning,
   updates with `pipx upgrade fanshelf`. The web files ship as package data (`importlib.resources`).
7. **AUR package** for Arch/CachyOS: PKGBUILD with a systemd user unit.

### Stage 2 – no terminal (medium effort)

1. **`fanshelf service install|remove`** as a subcommand: sets up autostart to match the system (systemd user
   service / launchd agent / Windows Task Scheduler). Replaces `install.sh`.
2. **Platform-appropriate data folders** (XDG / `%APPDATA%` / `~/Library/Application Support`) with migration
   of old data.
3. **Getting-started page:** on first start the library opens with “1. Install the extension (link to AMO) →
   2. Save a story”. Automatic pairing already exists.
4. **Single-file variant** `fanshelf.pyz` (Python `zipapp`): one download, double-click or
   `python fanshelf.pyz` – possible because the server only needs the standard library.
5. **Version check in both directions:** the server also reports when the extension is too old.

### Stage 3 – for everyone (big effort)

1. **Ready-made programs** for Windows/macOS (PyInstaller or Nuitka in CI), optionally with a tray icon
   (start/stop, open library). Caution: without code signing, Windows SmartScreen and macOS Gatekeeper warn –
   signing costs money (Apple developer account, Windows certificate).
2. **Chrome/Edge version:** done in ext 4.5 (Manifest V3 build from the same sources, service worker with a
   bundled `DOMParser`, keepalive while busy). Left: publishing in the Chrome Web Store / Edge Add-ons with
   `npm run pack:chrome`'s zip, so updates arrive automatically.
3. **“Server on another device”** (home server, NAS, Docker): then today's “localhost only” model is no longer
   enough. You would need real authentication for everything, HTTPS with a proper certificate (e.g. via a
   reverse proxy like Caddy) and pairing by code instead of automatically. That is a security concept of its
   own – not just a switch.

## Legal and fairness (check before publishing)

- **Terms of service of AO3 and FanFiction.net** regarding automated access. AO3 offers downloads itself and
  tolerates tools like FanFicFare at a moderate pace; FF.net's terms are worded more strictly. Fanshelf already
  pauses between fetches, doesn't retry aggressively and pauses on rate limits – that should stay that way and
  be documented.
- **For your own offline library only:** no features for sharing or uploading other people's works. Home
  network access is password-protected and meant for your own devices only.
- **No content in the repository** (not even in tests): test data stays made up.
- **AMO review:** reviewers look at permissions. Fanshelf only needs AO3, FF.net and localhost – justify that
  in the description.

## Support and maintenance

- Issue templates (bugs with server/extension version, Firefox version, operating system).
- `SECURITY.md` with a contact for security reports (template: `docs/SECURITY.md`).
- Keep recording changes in `CHANGELOG.md`; releases with a signed `.xpi` and `fanshelf.pyz` attached.
- English and German are available (interface and extension); further languages = a new block in `i18n.js`.
