# Fanshelf – Security

What Fanshelf protects, against what, how – and what deliberately stays open. Technical details of the
individual parts are in `ARCHITECTURE.md`; the settings mentioned here are explained step by step in the
[User Guide](USER_GUIDE.md).

## What is protected

- **Your library:** which stories you read, your notes, ratings, bookmarks, your AO3 history.
- **Write access:** nobody but you should delete stories, change settings or start downloads.
- **Your browser:** content from AO3/FF.net must not run code inside Fanshelf.
- **Your AO3/FF.net logins:** the extension uses them but never passes them on.

## Against what – and how

| Attacker | Protection |
|---|---|
| **Foreign websites** in your browser | Server only on `127.0.0.1`; Host-header check against DNS rebinding; no CORS headers (foreign pages can't read responses); writes only with a token in a custom header (forces a preflight request, which the server rejects); `Cross-Origin-Resource-Policy: same-origin` (can't even be embedded as image/script); `frame-ancestors 'none'` |
| **Malicious code in fics** (HTML from AO3/FF.net) | Allow-list sanitizing on the server (no scripts, event handlers, `javascript:` links, dangerous styles); strict Content Security Policy (`script-src 'self'`); foreign text in the interface as text nodes |
| **Image hosts in fics** (tracking) | The reader loads images from other servers only on click (setting “Privacy”); no referrer is ever sent |
| **Other devices on the home network** | Home network access off by default; when on: separate server, read-only, only approved routes, password (96 random bits, separate from the write token), only requests from private networks; optional HTTPS |
| **Someone with the home network password** | Can read the library – and, with **Sync reading progress** on, change reading positions (nothing else: no deleting, no settings, no downloads). The sync login uses the same password; KOReader sends it as an MD5 hash, so over plain HTTP the hash is as good as the password – use HTTPS if your apps accept it, or untick sync if you don't need it |
| **Others on the home network** when Fanshelf runs on a home server (network mode) | Password login (PBKDF2, 240 000 rounds), session cookie HttpOnly + SameSite=Lax, 8 failed attempts per 10 minutes → blocked; the extension pairs only with the address you entered in its popup and only after the browser granted access to exactly that address; requests from public addresses get 403 even if a port is forwarded by mistake. Plain HTTP: someone sniffing your Wi-Fi could read the cookie – put an HTTPS reverse proxy in front (the cookie is then marked `Secure`) or use it over a VPN such as Tailscale |
| **Foreign networks** (café Wi-Fi, hotel) | The home network server only answers private addresses (RFC 1918, ULA, link-local) – public and carrier-grade NAT addresses get 403 |
| **Eavesdropping on the network** | Optional HTTPS (TLS ≥ 1.2, self-signed certificate, fingerprint for comparison in the settings) |
| **Readers' comments going to an AI service** | The evaluation (reception) only talks to the Ollama server you enter yourself (`llm_url`, empty by default = no evaluation); comments are stored in your library and sent nowhere else. Plain HTTP to Ollama: keep Ollama inside your home network |
| **Other user accounts** on the computer | Data folder 700, all files 600 (set at startup), process `umask 077`; systemd service with `UMask=0077` |
| **A program pretending to be Fanshelf** | The extension's first connection is automatic; any switch to a different server/token only after confirmation in the popup (a web page cannot confirm on your behalf) |
| **Abuse of the extension through the bridge** | Only Fanshelf pages on localhost; fixed list of allowed commands; `discover` only accepts AO3 tag/search addresses, `importSource` only four fixed sources; content script fetches only to their own origin |
| **Escape from the server process** | systemd: `NoNewPrivileges`, system-call filter `@system-service`, `MemoryDenyWriteExecute`, `RestrictNamespaces`, `RestrictSUIDSGID`, `LockPersonality` |
| **Supply chain** | Server uses only the Python standard library; extension without runtime dependencies (jsdom/web-ext only for testing/building) |

## Deliberately open (residual risks)

- **Reading endpoints on 127.0.0.1 without token.** Any program running under your user can read the library –
  and fetch the write token from the library page. That is acceptable: such a program could read
  `config.json` and `library.db` directly anyway. No app-level measure helps against malware running under your
  own user.
- **Data unencrypted on disk.** Library and backups are stored in plain text. The right place for this is the
  system's disk encryption (LUKS), not Fanshelf.
- **Self-signed certificate.** Protects against eavesdropping, but on the first connection you have to compare
  the fingerprint yourself. Some e-reader apps don't accept such certificates.
- **Standard-library HTTP server.** `http.server` is not a hardened internet server. That is why the main server
  runs locally only and the home network server only for private networks, with a password and read-only.
  **Fanshelf does not belong on the internet** (no port forwarding on the router). For access on the go: a VPN
  (WireGuard/Tailscale) into your home network.
- **No protection against load attacks** (many/slow connections). Practically irrelevant on a home network.

## What you should do yourself

- Regenerate your AMO API keys if they were ever visible, and only use them through environment variables.
- Disk encryption (LUKS) for the system, if not already in place.
- Only switch on home network access when you need it; put guest devices on a separate guest Wi-Fi if possible.
- Firewall: only open port 7342 if you use home network access – and only for the home network.

## Reporting security problems

Fanshelf is a private project. If it is published, a contact belongs here (e.g. “Security Advisories” in the
GitHub repository).
