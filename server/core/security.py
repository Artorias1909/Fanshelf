"""Security helpers: file permissions, private networks, TLS certificate for the home network access.

- ``secure_data_dir``: everything in the data folder for the own user only (folders 700, files 600) and
  ``umask 077`` for the process, so new files (backups, WAL) are created private too.
- ``is_private_client``: the home network server only answers devices from private networks (192.168.x,
  10.x, 172.16–31.x, fd00::/8 …) – not e.g. on café Wi-Fi through a public address.
- ``ensure_certificate``: self-signed certificate (ECDSA P-256, 10 years) via ``openssl`` (on Windows also the
  one bundled with Git for Windows, see ``find_openssl``) for HTTPS on the
  home network. The private key is stored with permissions 600 in the data folder (``tls/``). The SHA-256
  fingerprint is shown in the settings so it can be compared on the first connection.
"""
import hashlib
import ipaddress
import os
import shutil
import ssl
import subprocess
from pathlib import Path

_CGNAT = ipaddress.ip_network("100.64.0.0/10")


def _chmod(path, mode):
    try:
        os.chmod(path, mode)
    except OSError:
        pass


def secure_data_dir(data_dir):
    """Restrict the data folder to the own user (recursively) and set ``umask 077`` for the process."""
    os.umask(0o077)
    for root, _dirs, files in os.walk(Path(data_dir)):
        _chmod(root, 0o700)
        for name in files:
            _chmod(os.path.join(root, name), 0o600)


def is_private_client(addr, allow_cgnat=False):
    """Does the request come from a private network (or from this computer)?

    Allowed: private ranges (RFC 1918, fc00::/7), loopback, link-local. Not allowed: public addresses and
    the carrier-grade NAT range 100.64.0.0/10 (other customers of the same provider can sit there) – unless
    ``allow_cgnat``: the main server in network mode (password login) allows it, because Tailscale uses it.
    """
    try:
        ip = ipaddress.ip_address(addr.split("%")[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if ip in _CGNAT:
        return allow_cgnat
    return ip.is_private or ip.is_loopback or ip.is_link_local


def certificate_fingerprint(cert_path):
    """SHA-256 fingerprint of a PEM certificate as "AB:CD:…"."""
    der = ssl.PEM_cert_to_DER_cert(Path(cert_path).read_text("ascii"))
    digest = hashlib.sha256(der).hexdigest().upper()
    return ":".join(digest[i:i + 2] for i in range(0, len(digest), 2))


OPENSSL_HINT = ("openssl not found – install Git for Windows (it brings openssl along) and start Fanshelf again"
                if os.name == "nt" else
                "openssl not found – please install it (e.g. pacman -S openssl or apt install openssl)")


def find_openssl():
    """Path of the ``openssl`` program, or ``None``. On Windows also the copy that comes with Git for Windows."""
    exe = shutil.which("openssl")
    if exe or os.name != "nt":
        return exe
    for base in filter(None, (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"),
                              os.environ.get("LOCALAPPDATA") and os.path.join(os.environ["LOCALAPPDATA"], "Programs"))):
        for sub in (("Git", "usr", "bin"), ("Git", "mingw64", "bin")):
            candidate = os.path.join(base, *sub, "openssl.exe")
            if os.path.isfile(candidate):
                return candidate
    return None


def ensure_certificate(data_dir, ips=()):
    """Certificate and key in ``<data_dir>/tls/`` – created with ``openssl`` the first time.

    ``ips``: addresses of this computer to add as subjectAltName (fewer warnings).
    → ``(cert_path, key_path, fingerprint)``. ``RuntimeError`` if ``openssl`` is missing or fails.
    """
    tls = Path(data_dir) / "tls"
    cert, key = tls / "cert.pem", tls / "key.pem"
    if not (cert.exists() and key.exists()):
        exe = find_openssl()
        if not exe:
            raise RuntimeError(OPENSSL_HINT)
        tls.mkdir(parents=True, exist_ok=True)
        os.chmod(tls, 0o700)
        san = ",".join(["DNS:localhost", *(f"IP:{ip}" for ip in ips)])
        res = subprocess.run([exe, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                              "-nodes", "-days", "3650", "-subj", "/CN=Fanshelf", "-addext", f"subjectAltName={san}",
                              "-keyout", str(key), "-out", str(cert)], capture_output=True, text=True, timeout=60)
        if res.returncode != 0:
            raise RuntimeError("openssl: " + (res.stderr.strip().splitlines() or ["error"])[-1])
        os.chmod(key, 0o600)
        os.chmod(cert, 0o600)
    return str(cert), str(key), certificate_fingerprint(cert)


def server_context(cert_path, key_path):
    """TLS context for the home network server (TLS 1.2 or newer)."""
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(cert_path, key_path)
    return ctx
