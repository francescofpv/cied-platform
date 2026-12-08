"""Utenti della web app, password e sessione firmata.

- password: hash scrypt (libreria standard), mai salvate in chiaro;
- sessione: cookie firmato con HMAC-SHA256 (WEB_SECRET nel file .env), HttpOnly e
  SameSite=Strict, valido WEB_SESSION_HOURS ore (default 8);
- dopo 5 password sbagliate lo stesso utente resta bloccato per 60 secondi.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import threading
import time
from dataclasses import dataclass

ROLES = {"clinico": "cied_clinician", "analista": "cied_analyst"}
COOKIE = "cied_session"

_N, _R, _P = 2 ** 14, 8, 1


def hash_password(password: str) -> str:
    if len(password or "") < 10:
        raise ValueError("La password deve avere almeno 10 caratteri")
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=_N, r=_R, p=_P, dklen=32)
    return f"scrypt${_N}${_R}${_P}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt, digest = stored.split("$")
        if algo != "scrypt":
            return False
        calc = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=int(n), r=int(r), p=int(p),
                              dklen=len(bytes.fromhex(digest)))
        return hmac.compare_digest(calc.hex(), digest)
    except (ValueError, TypeError):
        return False


@dataclass(frozen=True)
class User:
    username: str
    display_name: str
    role: str                       # 'clinico' | 'analista'

    @property
    def db_role(self) -> str:
        return ROLES[self.role]

    def as_dict(self) -> dict:
        titles = {"dr", "dott", "dottssa", "drssa", "prof", "profssa", "inf", "sig", "sigra"}
        words = [w for w in self.display_name.split() if w.lower().replace(".", "") not in titles]
        initials = "".join(w[0] for w in words if w[:1].isalpha())
        return {"username": self.username, "display_name": self.display_name, "role": self.role,
                "initials": (initials[:1] + initials[-1:]).upper() if initials else self.username[:2].upper()}


# --- utenti nel database -------------------------------------------------
def create_user(conn, username: str, display_name: str, role: str, password: str) -> None:
    if role not in ROLES:
        raise ValueError(f"Ruolo non valido: usa {' o '.join(ROLES)}")
    username = (username or "").strip().lower()
    if not username or not username.replace(".", "").replace("_", "").replace("-", "").isalnum():
        raise ValueError("Nome utente non valido (lettere, cifre, punto, trattino)")
    conn.execute(
        """INSERT INTO webapp.app_user (username, display_name, role, password_hash)
           VALUES (%s, %s, %s, %s)
           ON CONFLICT (username) DO UPDATE SET display_name = EXCLUDED.display_name,
               role = EXCLUDED.role, password_hash = EXCLUDED.password_hash, active = true""",
        (username, display_name.strip(), role, hash_password(password)))


def set_active(conn, username: str, active: bool) -> bool:
    cur = conn.execute("UPDATE webapp.app_user SET active = %s WHERE username = %s", (active, username))
    return cur.rowcount == 1


def list_users(conn) -> list[tuple]:
    return conn.execute("""SELECT username, display_name, role, active, last_login
                             FROM webapp.app_user ORDER BY role, username""").fetchall()


class LoginThrottle:
    """Blocca per `lock_s` secondi un utente dopo `max_fail` tentativi sbagliati."""

    def __init__(self, max_fail: int = 5, lock_s: int = 60):
        self.max_fail, self.lock_s = max_fail, lock_s
        self._fails: dict[str, tuple[int, float]] = {}
        self._lock = threading.Lock()

    def blocked_for(self, username: str) -> int:
        with self._lock:
            n, until = self._fails.get(username, (0, 0.0))
            return max(0, int(until - time.time())) if n >= self.max_fail else 0

    def fail(self, username: str) -> None:
        with self._lock:
            n, _ = self._fails.get(username, (0, 0.0))
            n += 1
            self._fails[username] = (n, time.time() + self.lock_s if n >= self.max_fail else 0.0)

    def ok(self, username: str) -> None:
        with self._lock:
            self._fails.pop(username, None)


def authenticate(conn, username: str, password: str) -> User | None:
    row = conn.execute("""SELECT username, display_name, role, password_hash FROM webapp.app_user
                           WHERE username = %s AND active""", ((username or "").strip().lower(),)).fetchone()
    if row is None:
        verify_password(password, hash_password("x" * 12))     # stesso tempo di risposta
        return None
    if not verify_password(password, row[3]):
        return None
    conn.execute("UPDATE webapp.app_user SET last_login = now() WHERE username = %s", (row[0],))
    return User(row[0], row[1], row[2])


# --- token di sessione ---------------------------------------------------
def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def make_token(secret: str, user: User, hours: float) -> str:
    payload = _b64(json.dumps({"u": user.username, "n": user.display_name, "r": user.role,
                               "exp": int(time.time() + hours * 3600)}).encode())
    sig = _b64(hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest())
    return f"{payload}.{sig}"


def read_token(secret: str, token: str | None) -> User | None:
    if not token or "." not in token:
        return None
    payload, sig = token.rsplit(".", 1)
    good = _b64(hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, good):
        return None
    try:
        data = json.loads(_unb64(payload))
    except ValueError:
        return None
    if data.get("exp", 0) < time.time() or data.get("r") not in ROLES:
        return None
    return User(data["u"], data["n"], data["r"])
