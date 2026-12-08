r"""Avvia la web app della piattaforma CIED.

Uso (dalla cartella del progetto, con .venv attivo):
  python scripts\webapp.py               database del file .env, http://127.0.0.1:8000
  python scripts\webapp.py --demo        database dimostrativo cied_demo (scripts\demo_webapp.py)
  python scripts\webapp.py --port 8080

La web app mostra dati sanitari: ascolta solo su questo PC (127.0.0.1). Per
renderla raggiungibile da altri PC serve HTTPS (vedi README). Ctrl+C per fermarla.
Documentazione delle API: http://127.0.0.1:8000/api/docs
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import uvicorn  # noqa: E402
from psycopg.conninfo import make_conninfo  # noqa: E402

from cied.config import settings  # noqa: E402
from cied.db import check_old_database, connect  # noqa: E402
from cied.web.app import Config, create_app  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--demo", action="store_true", help="usa il database dimostrativo cied_demo")
    args = ap.parse_args()

    conninfo = make_conninfo(settings.db_conninfo, dbname="cied_demo") if args.demo else settings.db_conninfo
    with connect(conninfo) as conn:
        check_old_database(conn)
        if conn.execute("SELECT to_regclass('webapp.app_user')").fetchone()[0] is None:
            sys.exit("Tabelle della web app mancanti: esegui  python scripts\\init_db.py")
        if conn.execute("SELECT count(*) FROM webapp.app_user WHERE active").fetchone()[0] == 0:
            sys.exit("Nessun utente: creane uno con  python scripts\\crea_utente.py")
        for role in ("cied_clinician", "cied_analyst"):
            try:
                conn.execute(f"SET ROLE {role}")
                conn.execute("RESET ROLE")
            except Exception:
                user = conn.execute("SELECT session_user").fetchone()[0]
                sys.exit(f"L'utente del database '{user}' non può assumere il ruolo {role}. In pgAdmin esegui:\n"
                         f"  GRANT cied_clinician, cied_analyst TO {user};")
    if args.host not in ("127.0.0.1", "localhost"):
        print("ATTENZIONE: la web app sarà raggiungibile da altri PC senza HTTPS.")
    print(f"Web app: http://{args.host}:{args.port}   (Ctrl+C per fermarla)")
    uvicorn.run(create_app(Config(conninfo=conninfo)), host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
