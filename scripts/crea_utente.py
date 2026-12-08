r"""Utenti della web app.

  python scripts\crea_utente.py rossi.m "Dr.ssa M. Rossi" clinico     (chiede la password)
  python scripts\crea_utente.py verdi.l "L. Verdi" analista
  python scripts\crea_utente.py --elenco
  python scripts\crea_utente.py --disattiva rossi.m

Ruoli: clinico (personale sanitario: vede i dati identificativi, ogni accesso è
registrato) e analista (solo dati pseudonimizzati). Rieseguire il comando con
lo stesso nome utente cambia nome, ruolo o password.
"""
import argparse
import getpass
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from psycopg.conninfo import make_conninfo  # noqa: E402

from cied.config import settings  # noqa: E402
from cied.db import connect  # noqa: E402
from cied.web import auth  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("username", nargs="?")
    ap.add_argument("nome", nargs="?", help='nome mostrato, es. "Dr.ssa M. Rossi"')
    ap.add_argument("ruolo", nargs="?", choices=list(auth.ROLES))
    ap.add_argument("--elenco", action="store_true", help="elenca gli utenti")
    ap.add_argument("--disattiva", metavar="USERNAME")
    ap.add_argument("--demo", action="store_true", help="usa il database dimostrativo cied_demo")
    args = ap.parse_args()

    conninfo = make_conninfo(settings.db_conninfo, dbname="cied_demo") if args.demo else settings.db_conninfo
    with connect(conninfo) as conn:
        if args.elenco:
            for u, name, role, active, last in auth.list_users(conn):
                print(f"{u:20} {name:25} {role:9} {'attivo' if active else 'disattivato':12} "
                      f"ultimo accesso: {last:%d/%m/%Y %H:%M}" if last else
                      f"{u:20} {name:25} {role:9} {'attivo' if active else 'disattivato':12} mai entrato")
            return
        if args.disattiva:
            print("Disattivato." if auth.set_active(conn, args.disattiva, False) else "Utente inesistente.")
            return
        if not (args.username and args.nome and args.ruolo):
            ap.error("indica username, nome e ruolo (clinico o analista)")
        pw = getpass.getpass("Password (almeno 10 caratteri): ")
        if pw != getpass.getpass("Ripeti la password: "):
            sys.exit("Le password non coincidono.")
        auth.create_user(conn, args.username, args.nome, args.ruolo, pw)
        print(f"Utente {args.username.lower()} ({args.ruolo}) salvato.")


if __name__ == "__main__":
    main()
