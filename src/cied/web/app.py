"""Web app della piattaforma CIED: API REST (FastAPI) + interfaccia (pagine statiche).

Due ambienti separati, come nei prototipi:
  /api/clinico/...   personale sanitario  -> ruolo PostgreSQL cied_clinician
  /api/analista/...  analista             -> ruolo PostgreSQL cied_analyst

A ogni richiesta si apre una connessione con le credenziali del file .env, si
registra il nome dell'utente (cied.app_user, finisce nel registro degli accessi)
e si passa al ruolo dell'utente con SET ROLE. Così le garanzie di privacy restano
nel database: anche un errore nella web app non può mostrare all'analista dati
dello schema vault, perché PostgreSQL glielo impedisce.

Avvio: python scripts/webapp.py   (vedi README)
"""
from __future__ import annotations

import logging
import os
import secrets
from collections.abc import Iterator
from pathlib import Path

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from cied.config import settings
from cied.web import auth

log = logging.getLogger("cied.web")
STATIC = Path(__file__).resolve().parent / "static"


class Config:
    def __init__(self, conninfo: str | None = None, secret: str | None = None,
                 session_hours: float | None = None, export_dir: Path | None = None):
        self.conninfo = conninfo or settings.db_conninfo
        self.secret = secret or os.getenv("WEB_SECRET") or ""
        if not self.secret:
            self.secret = secrets.token_hex(32)
            log.warning("WEB_SECRET non impostata nel file .env: le sessioni scadono al riavvio della web app")
        self.session_hours = session_hours or float(os.getenv("WEB_SESSION_HOURS", "8"))
        self.export_dir = export_dir or Path(__file__).resolve().parents[3] / "export" / "web"
        self.throttle = auth.LoginThrottle()


def rows(cur) -> list[dict]:
    """Risultato di una query come lista di dizionari."""
    if cur.description is None:
        return []
    cols = [c.name for c in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def q(conn, query, params=None) -> list[dict]:
    with conn.cursor() as cur:
        cur.execute(query, params)
        return rows(cur)


def q1(conn, query, params=None) -> dict | None:
    r = q(conn, query, params)
    return r[0] if r else None


# --- dipendenze ----------------------------------------------------------
def get_config(request: Request) -> Config:
    return request.app.state.config


def current_user(request: Request, cfg: Config = Depends(get_config)) -> auth.User:
    user = auth.read_token(cfg.secret, request.cookies.get(auth.COOKIE))
    if user is None:
        raise HTTPException(401, "Sessione scaduta: accedi di nuovo")
    return user


def _connection(cfg: Config, user: auth.User) -> psycopg.Connection:
    conn = psycopg.connect(cfg.conninfo, autocommit=True)
    try:
        active = conn.execute("SELECT active, role FROM webapp.app_user WHERE username = %s",
                              (user.username,)).fetchone()
        if not active or not active[0] or active[1] != user.role:
            raise HTTPException(401, "Utente disattivato o modificato: accedi di nuovo")
        conn.execute("SELECT set_config('cied.app_user', %s, false)", (user.username,))
        conn.execute(f"SET ROLE {user.db_role}")          # nome dal dizionario ROLES, non dall'utente
    except BaseException:
        conn.close()
        raise
    return conn


def role_db(role: str):
    """Dipendenza: connessione con il ruolo PostgreSQL dell'ambiente `role`."""
    def dep(user: auth.User = Depends(current_user), cfg: Config = Depends(get_config)) -> Iterator:
        if user.role != role:
            raise HTTPException(403, "Questa area non è disponibile per il tuo profilo")
        conn = _connection(cfg, user)
        try:
            yield conn
        finally:
            conn.close()
    return dep


# --- applicazione --------------------------------------------------------
class Login(BaseModel):
    username: str
    password: str


def create_app(config: Config | None = None) -> FastAPI:
    from cied.web import analista, clinico          # import qui: evitano cicli

    app = FastAPI(title="CIED Platform", version="1.0",
                  description="API della piattaforma di integrazione dei dati dei dispositivi cardiaci impiantabili",
                  docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None)
    app.state.config = config or Config()

    @app.exception_handler(psycopg.errors.InsufficientPrivilege)
    def _forbidden(request, exc):
        return JSONResponse({"detail": "Operazione non permessa al tuo profilo"}, status_code=403)

    @app.exception_handler(psycopg.errors.RaiseException)
    @app.exception_handler(psycopg.errors.CheckViolation)
    @app.exception_handler(psycopg.errors.UniqueViolation)
    @app.exception_handler(psycopg.errors.ForeignKeyViolation)
    def _rule(request, exc):
        msg = (exc.diag.message_primary or str(exc)).strip()
        return JSONResponse({"detail": f"Regola del database: {msg}"}, status_code=422)

    @app.exception_handler(ValueError)
    def _value(request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.middleware("http")
    async def _headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.post("/api/login", tags=["sessione"])
    def login(body: Login, response: Response, cfg: Config = Depends(get_config)):
        name = body.username.strip().lower()
        wait = cfg.throttle.blocked_for(name)
        if wait:
            raise HTTPException(429, f"Troppi tentativi: riprova tra {wait} secondi")
        with psycopg.connect(cfg.conninfo, autocommit=True) as conn:
            user = auth.authenticate(conn, name, body.password)
        if user is None:
            cfg.throttle.fail(name)
            raise HTTPException(401, "Nome utente o password non corretti")
        cfg.throttle.ok(name)
        response.set_cookie(auth.COOKIE, auth.make_token(cfg.secret, user, cfg.session_hours),
                            httponly=True, samesite="strict", max_age=int(cfg.session_hours * 3600), path="/")
        return user.as_dict()

    @app.post("/api/logout", tags=["sessione"])
    def logout(response: Response):
        response.delete_cookie(auth.COOKIE, path="/")
        return {"ok": True}

    @app.get("/api/me", tags=["sessione"])
    def me(user: auth.User = Depends(current_user)):
        return user.as_dict()

    app.include_router(clinico.router)
    app.include_router(analista.router)

    app.mount("/static", StaticFiles(directory=STATIC), name="static")

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})

    return app
