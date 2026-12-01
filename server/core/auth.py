"""Password for the app in network mode (``--host 0.0.0.0``): PBKDF2-SHA256 hash in ``config.json``.

Set it with ``python3 fanshelf.py --set-password`` (asks twice) or the environment variable
``FANSHELF_PASSWORD`` (taken over on every start – handy in Docker's ``.env``). Failed logins are slowed down
per address (``LoginGuard``).
"""
import hashlib
import hmac
import secrets
import threading
import time

ITERATIONS = 240_000


def hash_password(password, salt=None, iterations=ITERATIONS):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("ascii"), iterations).hex()
    return f"pbkdf2_sha256${iterations}${salt}${digest}"


def verify_password(password, stored):
    """Constant-time check of a password against ``hash_password``'s result."""
    try:
        algo, iterations, salt, digest = str(stored or "").split("$")
        if algo != "pbkdf2_sha256":
            return False
        mine = hashlib.pbkdf2_hmac("sha256", str(password).encode("utf-8"), salt.encode("ascii"), int(iterations)).hex()
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(mine, digest)


class LoginGuard:
    """At most ``limit`` failed logins per address within ``window`` seconds (then 429 until it passed)."""

    def __init__(self, limit=8, window=600):
        self.limit, self.window = limit, window
        self.failed = {}
        self.lock = threading.Lock()

    def blocked(self, addr):
        now = time.time()
        with self.lock:
            tries = [t for t in self.failed.get(addr, []) if t > now - self.window]
            self.failed[addr] = tries
            return len(tries) >= self.limit

    def fail(self, addr):
        with self.lock:
            self.failed.setdefault(addr, []).append(time.time())

    def ok(self, addr):
        with self.lock:
            self.failed.pop(addr, None)
