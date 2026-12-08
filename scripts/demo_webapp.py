r"""Database DIMOSTRATIVO per provare la web app (dati SINTETICI, nomi inventati).

Crea (o ricrea) il database separato `cied_demo`: i dati veri nel database `cied`
non vengono toccati. I report passano dal caricamento vero della piattaforma
(load_export: parser, vault/cied, pseudonimi, idempotenza), le schede cliniche da
clinical.py. Crea anche due utenti di prova:
    clinico.demo  / password: demo-clinico-2026    (personale sanitario)
    analista.demo / password: demo-analista-2026   (analista)

Uso:
  python scripts\demo_webapp.py              40 pazienti, seme 2026
  python scripts\webapp.py --demo            avvia la web app sul database cied_demo
"""
import argparse
import random
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from xml.sax.saxutils import escape

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from psycopg import sql  # noqa: E402
from psycopg.conninfo import make_conninfo  # noqa: E402

from cied import clinical, patients  # noqa: E402
from cied.config import settings  # noqa: E402
from cied.db import connect, init_schema  # noqa: E402
from cied.db.loader import load_export  # noqa: E402
from cied.web import auth  # noqa: E402

DB_NAME = "cied_demo"
PSEUDO_KEY = "chiave-solo-per-la-demo"
TZ = timezone(timedelta(hours=1))

FAMILY = ["Bianchi", "Esposito", "Ricci", "Colombo", "Greco", "Marino", "Ferrari", "Romano", "Gallo", "Conti",
          "De Luca", "Costa", "Fontana", "Rinaldi", "Caruso", "Moretti", "Barbieri", "Lombardi", "Giordano",
          "Mancini", "Rizzo", "Lombardo", "D'Amico", "Santoro", "Mariani", "Martinelli", "Vitale", "Leone",
          "Longo", "Gentile", "Ferraro", "Cattaneo", "Serra", "Coppola", "De Santis", "Bellini", "Pellegrini",
          "Palumbo", "Sanna", "Farina"]
GIVEN_M = ["Giovanni", "Paolo", "Marco", "Luca", "Pietro", "Giuseppe", "Antonio", "Franco", "Sergio", "Alberto"]
GIVEN_F = ["Anna", "Lucia", "Elena", "Giulia", "Franca", "Sara", "Maria", "Rosa", "Teresa", "Chiara"]

DEVICES = {   # tipo -> (modelli, quota, indicazioni possibili, età media)
    "PM":      (["Edora 8 DR-T", "Amvia Sky DR-T", "Enitra 8 SR-T"], 0.35, ["I44.2", "I49.5", "I44.1"], 79),
    "ICD":     (["Rivacor 7 VR-T", "Acticor 7 DR-T"], 0.2, ["I42.0", "I47.2", "I25"], 68),
    "CRT_D":   (["Intica Neo 5 HF-T", "Acticor 7 HF-T QP"], 0.15, ["I50", "I42.0"], 71),
    "Monitor": (["BIOMONITOR III", "BIOMONITOR IIIm", "BIOMONITOR IV"], 0.30, ["R55", "I63", "R00.2"], 63),
}
SUSPECTED = {"R55": "I44.2", "I63": "I48", "R00.2": "I48"}
PREVIOUS = [("I10", 0.55), ("E11", 0.22), ("I25", 0.12), ("N18", 0.08), ("J44", 0.07)]
EPISODES = {"PM": ["Epis_ATAF", "Epis_HighVentRate"], "ICD": ["Epis_VF", "Epis_VT", "Epis_ATAF"],
            "CRT_D": ["Epis_VT", "Epis_ATAF"], "Monitor": ["Epis_ATAF", "Epis_Asystoly", "Epis_Brady"]}
NOTIFICATIONS = {
    "PM": [("MEDIUM", "Lead_RV_Impedance_Out_Of_Range", "Impedenza elettrocatetere VD fuori range"),
           ("MEDIUM", "AT_Burden_High", "Burden FA > 6 h nelle ultime 24 h")],
    "ICD": [("HIGH", "Therapy_Shock_Delivered", "Terapia erogata (shock) su episodio FV"),
            ("MEDIUM", "AT_Burden_High", "Burden FA > 6 h nelle ultime 24 h")],
    "CRT_D": [("HIGH", "Battery_ERI", "Batteria: ERI raggiunto"),
              ("MEDIUM", "CRT_Pacing_Low", "Stimolazione biventricolare < 90 %")],
    "Monitor": [("MEDIUM", "Epis_ATAF_Detected", "Episodio FA rilevato"),
                ("HIGH", "Epis_Asystoly_Count_High", "Episodi di pausa sopra il limite")],
}


def pick(rng, items):
    r, acc = rng.random(), 0.0
    for value, p in items:
        acc += p
        if r < acc:
            return value
    return items[-1][0]


def v(name, value, typ="Numeric", unit=None):
    u = f' unit="{unit}"' if unit else ""
    return f'<value name="{name}" type="{typ}"{u}>{escape(str(value))}</value>'


def dt(d: datetime) -> str:
    return d.strftime("%Y%m%dT%H%M%S") + "+0100"


def report(p, dev, session: datetime, k: int, state: dict, rng, notifications: list) -> bytes:
    kind = dev["type"]
    start = session - timedelta(days=30)
    burden = state["burden"]
    msmt = [f'<section name="BATTERY">{v("DTM", dt(session), "DateTime")}'
            f'{v("STATUS", "MOS" if state["battery"] > 15 else "RRT", "MDC_IDC_ENUM_BATTERY_STATUS")}'
            f'{v("REMAINING_PERCENTAGE", round(state["battery"], 1), unit="%")}</section>']
    if kind == "Monitor":
        msmt.append(f'<section name="LEADCHNL_MIXED"><section name="SENSING">'
                    f'{v("INTR_AMPL_MEAN", round(rng.gauss(0.6, 0.08), 2), unit="mV")}</section></section>')
    else:
        msmt.append(f'<section name="LEADCHNL_RV"><section name="IMPEDANCE">'
                    f'{v("VALUE", round(state["imp_rv"] + rng.gauss(0, 12)), unit="Ohm")}</section>'
                    f'<section name="SENSING">{v("INTR_AMPL_MEAN", round(rng.gauss(11, 1.5), 1), unit="mV")}'
                    f'</section></section>')
        if dev["model"].find("DR") >= 0 or kind == "CRT_D":
            msmt.append(f'<section name="LEADCHNL_RA"><section name="IMPEDANCE">'
                        f'{v("VALUE", round(rng.gauss(480, 20)), unit="Ohm")}</section></section>')
        if kind == "CRT_D":
            msmt.append(f'<section name="LEADCHNL_LV"><section name="IMPEDANCE">'
                        f'{v("VALUE", round(rng.gauss(720, 30)), unit="Ohm")}</section></section>')
        if kind in ("ICD", "CRT_D"):
            msmt.append(f'<section name="LEADHVCHNL">{v("IMPEDANCE", round(rng.gauss(64, 3)), unit="Ohm")}</section>')

    stat = [f'<section name="HEART_RATE">{v("DTM_START", dt(start), "DateTime")}{v("DTM_END", dt(session), "DateTime")}'
            f'{v("VENTRICULAR_MEAN", round(rng.gauss(state["hr"], 3)), unit="{beats}/min")}</section>',
            f'<section name="AT">{v("DTM_START", dt(start), "DateTime")}{v("DTM_END", dt(session), "DateTime")}'
            f'{v("BURDEN_PERCENT", round(burden, 1), unit="%")}</section>']
    if kind in ("PM", "ICD"):
        stat.append(f'<section name="BRADY">{v("DTM_START", dt(start), "DateTime")}'
                    f'{v("RV_PERCENT_PACED", round(state["paced"] + rng.gauss(0, 2), 1), unit="%")}'
                    + (v("RA_PERCENT_PACED", round(max(0, rng.gauss(35, 8)), 1), unit="%")
                       if "DR" in dev["model"] else "") + '</section>')
    if kind == "CRT_D":
        stat.append(f'<section name="CRT">{v("DTM_START", dt(start), "DateTime")}'
                    f'{v("LV_PERCENT_PACED", round(min(100, state["paced"] + rng.gauss(0, 1.5)), 1), unit="%")}</section>')
    for etype in EPISODES[kind]:
        recent = max(0, round(rng.gauss(burden / 3 if etype == "Epis_ATAF" else 0.4, 1.2)))
        state["episodes"][etype] = state["episodes"].get(etype, 0) + recent
        stat.append(f'<section name="EPISODE">{v("TYPE", etype, "MDC_IDC_ENUM_EPISODE_TYPE")}'
                    f'{v("RECENT_COUNT", recent)}{v("RECENT_COUNT_DTM_START", dt(start), "DateTime")}'
                    f'{v("RECENT_COUNT_DTM_END", dt(session), "DateTime")}'
                    f'{v("TOTAL_COUNT", state["episodes"][etype])}</section>')

    bio_stat = (f'<section name="HEART_RATE">{v("DTM_START", dt(start), "DateTime")}'
                f'{v("VARIABILITY_SDANN", round(rng.gauss(state["sdann"], 4)), unit="ms")}'
                f'{v("VENTRICULAR_AT_REST_MEAN", round(rng.gauss(state["hr"] - 8, 2)), unit="{beats}/min")}</section>'
                f'<section name="ACTIVITY">{v("PERCENT_PER_DAY", round(max(2, rng.gauss(14, 3)), 1), unit="%")}</section>')
    notif = "".join(
        f'<section name="NOTIFICATION">{v("ID", nid, "String")}{v("DTM", dt(ndt), "DateTime")}'
        f'{v("UPDATE_DTM", dt(ndt), "DateTime")}{v("VENDOR_CODE", text, "String")}'
        f'{v("PRIORITY", prio, "BIO_IDC_ENUM_NOTIFICATION_PRIORITY")}{v("DESCRIPTION_SHORT", text, "String")}'
        f'{v("STATUS", status, "BIO_IDC_ENUM_NOTIFICATION_STATUS")}{v("VENDOR_UNIVERSAL_CODE", code, "String")}</section>'
        for nid, ndt, prio, code, text, status in notifications)
    sex = "1" if p["sex"] == "M" else "2"
    doc = f"""<?xml version="1.0" encoding="UTF-16"?>
<biotronik-ieee11073-export creator="DEMO" creator-version="0" format-version="4.10"><dataset>
 <section name="MDC"><section name="IDC">
  <section name="DEV">{v("TYPE", kind, "MDC_IDC_ENUM_DEV_TYPE")}{v("MODEL", dev["model"], "String")}
   {v("SERIAL", dev["serial"], "String")}{v("MFG", "BIO", "MDC_IDC_ENUM_MFG")}
   {v("IMPLANT_DT", dev["implant"].strftime("%Y%m%dT000000"), "DateTime")}</section>
  <section name="SESS">{v("DTM", dt(session), "DateTime")}{v("TYPE", "Remote", "MDC_IDC_ENUM_SESS_TYPE")}
   {v("CLINIC_NAME", "Ospedale dimostrativo", "String")}</section>
  <section name="MSMT">{"".join(msmt)}</section>
  <section name="STAT">{"".join(stat)}</section>
 </section>
 <section name="ATTR"><section name="PT">{v("ID", p["hmsc_id"], "String")}{v("NAME_FAMILY", p["family"], "String")}
  {v("NAME_GIVEN", p["given"], "String")}{v("SEX", sex, "String")}{v("DOB", p["dob"].strftime("%Y%m%d"), "Date")}</section></section>
 </section>
 <section name="BIO">
  <section name="IDC"><section name="STAT">{bio_stat}</section></section>
  <section name="REQUEST">{v("ID", f"DEMO-{dev['serial']}-{k}", "String")}
   <section name="HM">{notif}<section name="PATIENT">{v("CLINIC_ID", "demo", "String")}
    {v("LINK", "https://example.invalid/hmsc/" + p["hmsc_id"], "String")}</section></section>
  </section>
 </section>
</dataset></biotronik-ieee11073-export>"""
    return doc.encode("utf-16")


def make_patient(rng, i, today):
    kind = pick(rng, [(k, d[1]) for k, d in DEVICES.items()])
    models, _, indications, age = DEVICES[kind]
    sex = rng.choice("MF")
    years = min(92, max(30, round(rng.gauss(age, 9))))
    implant = today - timedelta(days=rng.randint(60, 900))
    return {
        "family": FAMILY[i % len(FAMILY)], "given": rng.choice(GIVEN_M if sex == "M" else GIVEN_F), "sex": sex,
        "dob": date(today.year - years, rng.randint(1, 12), rng.randint(1, 28)), "hmsc_id": f"DEMO-{i:04d}",
        "device": {"type": kind, "model": rng.choice(models), "serial": f"{rng.randint(60000000, 99999999)}",
                   "implant": implant},
        "indication": rng.choice(indications),
    }


def load_patient(conn, rng, p, today, now):
    dev = p["device"]
    state = {"battery": rng.uniform(55, 98), "burden": max(0.0, rng.lognormvariate(0, 1.2) - 0.8),
             "hr": rng.gauss(70, 6), "sdann": rng.gauss(105, 12), "imp_rv": rng.gauss(560, 40),
             "paced": rng.uniform(1, 25) if dev["type"] != "CRT_D" else rng.uniform(90, 99), "episodes": {}}
    if dev["type"] == "CRT_D" and rng.random() < 0.3:
        state["battery"] = rng.uniform(8, 14)
    worsening = rng.random() < 0.25
    last = datetime.combine(today, datetime.min.time(), TZ) + timedelta(hours=rng.randint(1, 5),
                                                                        minutes=rng.randint(0, 59))
    if rng.random() < 0.3:
        last -= timedelta(days=rng.randint(1, 6))
    sessions = []
    s = last
    while s.date() > dev["implant"] + timedelta(days=2):
        sessions.append(s)
        s -= timedelta(days=30)
    sessions.reverse()
    n_sessions = len(sessions)
    result = None
    for k, sess in enumerate(sessions):
        if worsening and k >= n_sessions - 3:
            state["burden"] = min(60, state["burden"] * 1.8 + 2)
        state["battery"] = max(1, state["battery"] - rng.uniform(0.3, 0.8))
        notes = []
        if k == n_sessions - 1:
            for prio, code, text in NOTIFICATIONS[dev["type"]]:
                if rng.random() < (0.15 if prio == "HIGH" else 0.12) or (worsening and "Burden" in code):
                    notes.append((f"N-{dev['serial']}-{code}", sess - timedelta(minutes=10), prio, code, text,
                                  "UNACKNOWLEDGED"))
        elif rng.random() < 0.08:
            prio, code, text = rng.choice(NOTIFICATIONS[dev["type"]])
            notes.append((f"N-{dev['serial']}-{k}", sess, prio, code, text, "ACKNOWLEDGED"))
        result = load_export(conn, report(p, dev, sess, k, state, rng, notes), PSEUDO_KEY)
        # la data di ricezione è quella del report (in un import vero coincide con il download)
        conn.execute("UPDATE cied.export SET received_at = %s WHERE export_pk = %s",
                     (min(sess + timedelta(minutes=rng.randint(5, 50)), now), result["export_pk"]))
    return result


def clinical_record(conn, rng, p, r, today, with_history):
    dev = p["device"]
    previous = [c for c, q in PREVIOUS if rng.random() < q] or ["LOCAL:NONE"]
    nao = rng.random() < (0.45 if p["indication"] in ("I63",) or dev["type"] != "Monitor" else 0.1)
    sospette = [SUSPECTED[p["indication"]]] if dev["type"] == "Monitor" else None
    new_pk = clinical.register_implant(conn, r["device_pk"], previous, [p["indication"]], implant_date=dev["implant"],
                                       nao_therapy=nao, sospette=sospette)
    if with_history:
        # loop recorder precedente (inserito a mano), espiantato quando si è passati al dispositivo attuale
        ilr_start = dev["implant"] - timedelta(days=rng.randint(120, 500))
        ilr_dev = clinical.register_device(conn, PSEUDO_KEY, r["patient_pk"], "BIO", f"ILR{rng.randint(10**6, 10**7)}",
                                           "BIOMONITOR III", "Monitor", ilr_start)
        ilr = clinical.register_implant(conn, ilr_dev, previous, ["R55"], implant_date=ilr_start, nao_therapy=nao,
                                        sospette=[p["indication"]])
        clinical.register_explant(conn, ilr, dev["implant"], "DIAGNOSIS_REACHED",
                                  [clinical.Condition(p["indication"], first_diagnosis_date=dev["implant"] - timedelta(days=12))],
                                  switched_to_cied=True, next_implant_pk=new_pk, ilr_decisive=rng.random() < 0.85)
    if dev["type"] != "Monitor" and rng.random() < 0.2:
        clinical.add_diagnoses(conn, new_pk, [clinical.Condition("I48", first_diagnosis_date=today - timedelta(days=rng.randint(20, 200)))])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=40, help="numero di pazienti (default 40)")
    ap.add_argument("--seed", type=int, default=2026)
    args = ap.parse_args()

    admin = connect()
    admin.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(DB_NAME)))
    admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(DB_NAME)))
    admin.close()
    conn = connect(make_conninfo(settings.db_conninfo, dbname=DB_NAME))
    init_schema(conn)

    rng, today, now = random.Random(args.seed), date.today(), datetime.now(TZ)
    people = [make_patient(rng, i, today) for i in range(1, args.n + 1)]
    loaded = []
    for i, p in enumerate(people):
        loaded.append((p, load_patient(conn, rng, p, today, now)))
        if (i + 1) % 10 == 0:
            print(f"{i + 1}/{args.n} pazienti caricati")

    # schede cliniche: le ultime 6 restano "da completare" (dispositivi arrivati da poco)
    for i, (p, r) in enumerate(loaded[:-6]):
        with_history = p["device"]["type"] in ("PM", "ICD") and p["indication"] in ("I44.2", "I49.5", "I47.2") \
            and rng.random() < 0.5
        clinical_record(conn, rng, p, r, today, with_history)

    # due loop recorder espiantati a fine monitoraggio, senza passaggio a CIED
    ilrs = [(p, r) for p, r in loaded[:-6] if p["device"]["type"] == "Monitor"][:2]
    for p, r in ilrs:
        imp = conn.execute("SELECT implant_pk FROM cied.implant WHERE device_pk = %s", (r["device_pk"],)).fetchone()[0]
        clinical.register_explant(conn, imp, today - timedelta(days=rng.randint(1, 20)), "END_OF_MONITORING",
                                  ["LOCAL:NONE"], switched_to_cied=False)

    patients.create_group(conn, "Ambulatorio scompenso", "Pazienti seguiti dall'ambulatorio dello scompenso")
    patients.create_group(conn, "Studio FA 2026", "Coorte dello studio sulla fibrillazione atriale")
    nos = [r["patient_no"] for _, r in loaded]
    patients.add_to_group(conn, "Ambulatorio scompenso",
                          [r["patient_no"] for p, r in loaded if p["device"]["type"] in ("CRT_D", "ICD")])
    patients.add_to_group(conn, "Studio FA 2026", rng.sample(nos, k=max(1, len(nos) // 3)))

    auth.create_user(conn, "clinico.demo", "Dr.ssa M. Rossi", "clinico", "demo-clinico-2026")
    auth.create_user(conn, "analista.demo", "L. Verdi", "analista", "demo-analista-2026")

    (sessions,) = conn.execute("SELECT count(*) FROM cied.session").fetchone()
    print(f"Database '{DB_NAME}': {len(loaded)} pazienti, {sessions} trasmissioni.")
    print("Utenti di prova:  clinico.demo / demo-clinico-2026    analista.demo / demo-analista-2026")
    print("Avvio:  python scripts\\webapp.py --demo")


if __name__ == "__main__":
    main()
