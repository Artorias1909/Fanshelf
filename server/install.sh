#!/usr/bin/env bash
# Sets up Fanshelf as a systemd user service that runs directly from this folder.
# Updates in the folder are picked up automatically (--auto-reload) – no need to install again.
# Your library (library.db) lives in ~/.local/share/fanshelf/ and is never touched.
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
PORT="${FANSHELF_PORT:-7341}"
VERSION="$(sed -n 's/^VERSION = "\(.*\)"/\1/p' "$SRC/core/__init__.py")"
UNIT="$HOME/.config/systemd/user/fanshelf.service"
# Service hardening (systemd options that work in a user service without root).
# Turn it off if the service doesn't start with it:  FANSHELF_HARDEN=0 ./install.sh
HARDEN="${FANSHELF_HARDEN:-1}"
if [ "$HARDEN" = "1" ]; then
  HARDENING="# Hardening: no new privileges, private files, only common system calls
NoNewPrivileges=yes
UMask=0077
LockPersonality=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
RestrictNamespaces=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM"
else
  HARDENING="# Hardening turned off (FANSHELF_HARDEN=0)"
fi

mkdir -p "$(dirname "$UNIT")"
cat > "$UNIT" <<UNIT
[Unit]
Description=Fanshelf – local fanfiction library
After=network.target

[Service]
Type=simple
ExecStart=/usr/bin/python3 "$SRC/fanshelf.py" --quiet --auto-reload --port $PORT
Restart=always
RestartSec=2
$HARDENING

[Install]
WantedBy=default.target
UNIT

# Stop old instances (service and manual starts) so the port is free
systemctl --user stop fanshelf.service 2>/dev/null || true
pkill -f "python[0-9.]* .*fanshelf\.py" 2>/dev/null || true
sleep 1

systemctl --user daemon-reload
systemctl --user enable fanshelf.service >/dev/null 2>&1 || true
systemctl --user restart fanshelf.service

# Check that really this version answers on the port
RUNNING=""
for _ in $(seq 1 20); do
  sleep 0.5
  RUNNING="$(curl -s "http://127.0.0.1:$PORT/api/health" | sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' || true)"
  [ -n "$RUNNING" ] && break
done
if [ "$RUNNING" != "$VERSION" ]; then
  echo "⚠  Port $PORT answers with version '${RUNNING:-none}', expected $VERSION."
  echo "   Status: systemctl --user status fanshelf    Logs: journalctl --user -u fanshelf -n 50"
  [ "$HARDEN" = "1" ] && echo "   If the service doesn't start with the hardening, try without:  FANSHELF_HARDEN=0 ./install.sh"
  exit 1
fi

# The old copy from earlier versions is no longer needed
OLD="${XDG_DATA_HOME:-$HOME/.local/share}/fanshelf/app"
[ -d "$OLD" ] && rm -rf "$OLD" && echo "Removed old program copy: $OLD"

echo "✓ Fanshelf $VERSION is running:  http://127.0.0.1:$PORT/"
[ "$HARDEN" = "1" ] && echo "  Service hardened (systemd: NoNewPrivileges, system call filter, UMask 077)"
echo "  Runs directly from: $SRC (updates there are picked up automatically)"
echo "  Logs:  journalctl --user -u fanshelf -f"
