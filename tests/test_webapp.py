"""Web app: accesso, separazione dei ruoli, registro degli accessi, regole cliniche, export.

Usa il database temporaneo di conftest.py e il client di prova di FastAPI
(nessun server da avviare).
"""
import io
import time
import zipfile
from datetime import date

import psycopg
import pytest
from conftest import PSEUDO_KEY
from psycopg.conninfo import make_conninfo
from test_loader import make_xml

from cied.config import settings
from cied.db.loader import load_export
from cied.web import auth

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from cied.web.app import Config, create_app  # noqa: E402

PW = "password-di-prova-1"


def with_notification(xml: bytes, nid: str, priority: str = "HIGH") -> bytes:
    notif = (f'<section name="NOTIFICATION"><value name="ID" type="String">{nid}</value>'
             f'<value name="PRIORITY" type="String">{priority}</value>'
             '<value name="STATUS" type="String">UNACKNOWLEDGED</value>'
             '<value name="DESCRIPTION_SHORT" type="String">Episodio FA rilevato</value></section>')
    text = xml.decode("utf-16").replace('<section name="HM"><section name="PATIENT">',
                                        '<section name="HM">' + notif + '<section name="PATIENT">')
    return text.encode("utf-16")


@pytest.fixture(scope="module")
def app(conn, tmp_path_factory):
    auth.create_user(conn, "medico.test", "Dr.ssa T. Prova", "clinico", PW)
    auth.create_user(conn, "analista.test", "A. Prova", "analista", PW)
    conninfo = make_conninfo(settings.db_conninfo, dbname=conn.info.dbname)
    return create_app(Config(conninfo=conninfo, secret="segreto-di-prova",
                             export_dir=tmp_path_factory.mktemp("export")))


def client(app, username):
    c = TestClient(app)
    r = c.post("/api/login", json={"username": username, "password": PW})
    assert r.status_code == 200, r.text
    return c


@pytest.fixture(scope="module")
def data(conn):
    """Un loop recorder con una notifica rossa, senza scheda clinica."""
    r = load_export(conn, with_notification(make_xml(1, serial="WEB-ILR-1", patient="web-paz-1"), "WEB-N1"),
                    PSEUDO_KEY)
    return r


# --- password e sessione --------------------------------------------------
def test_password_hash():
    h = auth.hash_password("una-password-lunga")
    assert h.startswith("scrypt$") and "una-password-lunga" not in h
    assert auth.verify_password("una-password-lunga", h)
    assert not auth.verify_password("altra-password", h)
    with pytest.raises(ValueError):
        auth.hash_password("corta")


def test_token_cannot_be_forged():
    user = auth.User("rossi", "Rossi", "analista")
    token = auth.make_token("k", user, 1)
    assert auth.read_token("k", token) == user
    payload, sig = token.rsplit(".", 1)
    forged = auth._b64(auth._unb64(payload).replace(b"analista", b"clinico\x20"))
    assert auth.read_token("k", f"{forged}.{sig}") is None          # firma non valida
    assert auth.read_token("altra-chiave", token) is None
    assert auth.read_token("k", auth.make_token("k", user, -1)) is None   # scaduto


def test_login_errors_and_throttle(app):
    c = TestClient(app)
    assert c.get("/api/me").status_code == 401
    for _ in range(5):
        assert c.post("/api/login", json={"username": "medico.test", "password": "sbagliata"}).status_code == 401
    assert c.post("/api/login", json={"username": "medico.test", "password": PW}).status_code == 429
    app.state.config.throttle.ok("medico.test")


# --- separazione dei ruoli ------------------------------------------------
def test_roles_are_separated(app, data):
    clin, anal = client(app, "medico.test"), client(app, "analista.test")
    assert clin.get("/api/analista/opzioni").status_code == 403
    assert anal.get("/api/clinico/dashboard").status_code == 403
    assert anal.get(f"/api/clinico/pazienti/{data['patient_no']}").status_code == 403
    assert clin.get("/api/clinico/dashboard").status_code == 200
    assert anal.get("/api/analista/opzioni").status_code == 200


def test_analyst_role_cannot_read_vault(app):
    """La garanzia è nel database: con il ruolo dell'analista lo schema vault non è leggibile."""
    with psycopg.connect(app.state.config.conninfo, autocommit=True) as c:
        c.execute("SET ROLE cied_analyst")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("SELECT name_family FROM vault.patient")
    anal = client(app, "analista.test")
    check = anal.post("/api/analista/export/controllo", json={"viste": ["v_measurement", "v_implant"]}).json()
    assert check["vault_reachable"] is False and check["forbidden_columns"] == []


def test_clinician_reads_identity_only_through_logged_functions(app, data):
    with psycopg.connect(app.state.config.conninfo, autocommit=True) as c:
        c.execute("SET ROLE cied_clinician")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("SELECT name_family FROM vault.patient")
    clin = client(app, "medico.test")
    r = clin.get(f"/api/clinico/pazienti/{data['patient_no']}")
    assert r.status_code == 200
    assert r.json()["patient"]["name_family"] == "Bianchi"
    with psycopg.connect(app.state.config.conninfo, autocommit=True) as c:
        row = c.execute("""SELECT app_user FROM vault.access_log
                            WHERE action = 'patient_record' AND patient_no = %s
                            ORDER BY access_pk DESC LIMIT 1""", (data["patient_no"],)).fetchone()
    assert row == ("medico.test",)


def test_disabled_user_is_rejected(app, conn):
    auth.create_user(conn, "temporaneo", "Utente temporaneo", "analista", PW)
    c = client(app, "temporaneo")
    assert c.get("/api/analista/opzioni").status_code == 200
    auth.set_active(conn, "temporaneo", False)
    assert c.get("/api/analista/opzioni").status_code == 401


# --- personale sanitario --------------------------------------------------
def test_dashboard_and_notification_review(app, data):
    clin = client(app, "medico.test")
    d = clin.get("/api/clinico/dashboard").json()
    mine = [n for n in d["notifications"] if n["patient_no"] == data["patient_no"]]
    assert mine and mine[0]["priority"] == "HIGH"
    assert any(p["device_pk"] == data["device_pk"] for p in clin.get("/api/clinico/schede-da-completare").json())
    r = clin.post(f"/api/clinico/notifiche/{mine[0]['notification_pk']}/valuta", json={"nota": "Vista, richiamare"})
    assert r.status_code == 200
    after = clin.get(f"/api/clinico/pazienti/{data['patient_no']}/notifiche").json()
    assert after[0]["is_open"] is False and after[0]["reviewed_by"] == "medico.test"


def test_patient_measures_with_ieee_codes(app, data):
    clin = client(app, "medico.test")
    p = clin.get(f"/api/clinico/pazienti/{data['patient_no']}").json()
    burden = next(m for m in p["measures"] if m["label"] == "Burden FA")
    assert burden["term"] == "MDC_IDC_STAT_AT_BURDEN_PERCENT" and burden["value_num"] == 12
    values = clin.get(f"/api/clinico/pazienti/{data['patient_no']}/sessioni/{data['session_pk']}").json()
    assert all("Bianchi" not in str(v["value_text"]) for v in values)


def test_implant_rules_from_the_interface(app, data):
    clin = client(app, "medico.test")
    url = f"/api/clinico/dispositivi/{data['device_pk']}/impianto"
    base = {"data_impianto": "2024-04-05", "pregresse": [{"codice": "I10"}], "indicazioni": [{"codice": "R55"}],
            "sospette": [{"codice": "I48"}]}
    assert clin.post(url, json=base).status_code == 422                         # manca la terapia NAO
    assert clin.post(url, json={**base, "nao": False, "nessuna_pregressa": True}).status_code == 422
    r = clin.post(url, json={**base, "nao": False})
    assert r.status_code == 200, r.text
    implant_pk = r.json()["implant_pk"]

    # espianto di un loop recorder con passaggio a CIED: il database chiede se è stato determinante
    ex = {"data_espianto": "2026-11-01", "motivazione": "DIAGNOSIS_REACHED",
          "diagnosticate": [{"codice": "I48", "prima_diagnosi": "2026-10-20"}], "passaggio_altro_cied": True}
    r = clin.post(f"/api/clinico/impianti/{implant_pk}/espianto", json=ex)
    assert r.status_code == 422 and "determinante" in r.json()["detail"]
    r = clin.post(f"/api/clinico/impianti/{implant_pk}/espianto", json={**ex, "ilr_determinante": True})
    assert r.status_code == 200, r.text
    form = clin.get(f"/api/clinico/dispositivi/{data['device_pk']}/scheda").json()
    assert form["implant"]["explant_date"] == "2026-11-01" and form["implant"]["ilr_decisive"] is True


def test_future_implant_date_is_refused(app, conn):
    r = load_export(conn, make_xml(1, serial="WEB-PM-2", patient="web-paz-2"), PSEUDO_KEY)
    clin = client(app, "medico.test")
    resp = clin.post(f"/api/clinico/dispositivi/{r['device_pk']}/impianto",
                     json={"data_impianto": date(date.today().year + 1, 1, 1).isoformat(), "nessuna_pregressa": True,
                           "indicazioni": [{"codice": "I44.2"}], "nao": True})
    assert resp.status_code == 422


def test_groups_and_nao(app, data):
    clin = client(app, "medico.test")
    g = clin.post("/api/clinico/gruppi", json={"nome": "Gruppo web"}).json()["group_pk"]
    r = clin.post(f"/api/clinico/gruppi/{g}/membri", json={"pazienti": [data["patient_no"]]})
    assert r.json()["changed"] == 1
    assert clin.put(f"/api/clinico/pazienti/{data['patient_no']}/nao", json={"nao": True}).status_code == 200
    p = clin.get(f"/api/clinico/pazienti/{data['patient_no']}").json()["patient"]
    assert p["nao_therapy"] is True and any(x["name"] == "Gruppo web" for x in p["groups"])


# --- analista -------------------------------------------------------------
def test_cohort_and_saved_filters(app, data):
    anal = client(app, "analista.test")
    r = anal.post("/api/analista/coorte", json={"filtri": {"tipo": "Monitor"}}).json()
    assert r["kpi"]["patients"] >= 1
    assert all("name" not in k for row in r["rows"] for k in row)
    assert all(len(row["patient_pseudo"]) == 20 for row in r["rows"])
    assert anal.post("/api/analista/coorti", json={"nome": "ILR", "filtri": {"tipo": "Monitor"}}).status_code == 200
    assert any(c["name"] == "ILR" for c in anal.get("/api/analista/opzioni").json()["saved"])


def test_export_zip_with_cohort_filter(app, data):
    anal = client(app, "analista.test")
    group = next(g for g in anal.get("/api/analista/opzioni").json()["groups"] if g["label"] == "Gruppo web")
    body = {"viste": ["v_measurement", "v_implant"], "excel": True, "filtri": {"gruppo": group["value"]},
            "etichetta": "prova"}
    counts = anal.post("/api/analista/export/conteggi", json=body).json()
    assert counts["v_measurement"] > 0 and counts["v_implant"] == 1
    r = anal.post("/api/analista/export", json=body)
    assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
    z = zipfile.ZipFile(io.BytesIO(r.content))
    assert sorted(z.namelist()) == ["v_implant.csv", "v_measurement.csv"]
    text = "".join(z.read(n).decode("utf-8-sig") for n in z.namelist())
    for secret in ("Bianchi", "Anna", "WEB-ILR-1", "web-paz-1", "Dottor Mario Rossi", "example.invalid", "medico.test"):
        assert secret not in text
    recent = anal.get("/api/analista/export/recenti").json()
    assert recent and recent[0]["folder"].endswith("_prova")
    assert anal.get(f"/api/analista/export/recenti/{recent[0]['folder']}").status_code == 200
    assert anal.get("/api/analista/export/recenti/..%2F..%2Fetc").status_code == 404


def test_browse_and_quality(app, data):
    anal = client(app, "analista.test")
    r = anal.post("/api/analista/vista", json={"vista": "v_implant"}).json()
    assert "implant_year" in r["columns"] and "implant_date" not in r["columns"]
    assert anal.post("/api/analista/vista", json={"vista": "vault.patient"}).status_code == 422
    assert anal.get("/api/analista/qualita").json()["sessions"] >= 1


def test_static_page_and_headers(app):
    c = TestClient(app)
    r = c.get("/")
    assert r.status_code == 200 and "CIED Platform" in r.text
    assert r.headers["x-frame-options"] == "DENY"
    assert c.get("/static/app.js").status_code == 200
    t0 = time.time()
    assert c.get("/api/openapi.json").status_code == 200 and time.time() - t0 < 5


def test_notification_queue_order(conn):
    """Coda unica: rosse, non riconosciute, gialle, basse; a parità prima chi aspetta da più tempo."""
    with conn.transaction(force_rollback=True):
        for i, (mfg, prio, hours) in enumerate([("BIO", "MEDIUM", 9), ("MDT", "HIGH", 1), ("BSX", "STRANA", 5),
                                                ("BIO", "LOW", 99), ("BIO", "HIGH", 3)]):
            (d,) = conn.execute("INSERT INTO cied.device (device_pseudo, manufacturer, device_type) "
                                "VALUES (%s, %s, 'Monitor') RETURNING device_pk", (f"coda-{i}", mfg)).fetchone()
            conn.execute("INSERT INTO cied.notification (device_pk, vendor_id, dtm, priority, status) VALUES "
                         "(%s, %s, now() - %s * interval '1 hour', %s, 'UNACKNOWLEDGED')",
                         (d, f"coda-{i}", hours, prio))
        order = [r[0] for r in conn.execute(
            "SELECT n.vendor_id FROM vault.notification_worklist(true, NULL, 1000) WITH ORDINALITY w "
            "JOIN cied.notification n USING (notification_pk) WHERE n.vendor_id LIKE 'coda-%' ORDER BY w.ordinality")]
        assert order == ["coda-4", "coda-1", "coda-2", "coda-0", "coda-3"]
