"""API dell'ambiente del personale sanitario (ruolo PostgreSQL cied_clinician).

I dati identificativi arrivano solo dalle funzioni vault.* (SECURITY DEFINER),
che registrano ogni accesso in vault.access_log con l'utente della web app.
Le misure, le sessioni e la storia clinica sono lette dallo schema cied.
La storia clinica si scrive con le funzioni di cied.clinical: le regole
(campi obbligatori all'impianto e all'espianto) restano quelle del database.
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from cied import clinical, patients
from cied.web.app import q, q1, role_db

router = APIRouter(prefix="/api/clinico", tags=["personale sanitario"])
DB = Depends(role_db("clinico"))

# Misure principali da mostrare nella scheda paziente: (etichetta, termini in ordine di preferenza)
KEY_MEASURES = [
    ("Burden FA", ["MDC_IDC_STAT_AT_BURDEN_PERCENT", "BIO_IDC_STAT_AT_BURDEN_PERCENT"]),
    ("Frequenza ventricolare media", ["MDC_IDC_STAT_HEART_RATE_VENTRICULAR_MEAN",
                                      "BIO_IDC_STAT_HEART_RATE_VENTRICULAR_MEAN"]),
    ("Frequenza a riposo", ["MDC_IDC_STAT_HEART_RATE_VENTRICULAR_AT_REST_MEAN",
                            "BIO_IDC_STAT_HEART_RATE_VENTRICULAR_AT_REST_MEAN"]),
    ("SDANN", ["MDC_IDC_STAT_HEART_RATE_VARIABILITY_SDANN", "BIO_IDC_STAT_HEART_RATE_VARIABILITY_SDANN"]),
    ("Attività giornaliera", ["BIO_IDC_STAT_ACTIVITY_PERCENT_PER_DAY"]),
    ("Stimolazione AD", ["MDC_IDC_STAT_BRADY_RA_PERCENT_PACED"]),
    ("Stimolazione VD", ["MDC_IDC_STAT_BRADY_RV_PERCENT_PACED"]),
    ("Stimolazione VS (CRT)", ["MDC_IDC_STAT_CRT_LV_PERCENT_PACED", "MDC_IDC_STAT_CRT_PERCENT_PACED"]),
    ("Impedenza AD", ["MDC_IDC_MSMT_LEADCHNL_RA_IMPEDANCE_VALUE"]),
    ("Impedenza VD", ["MDC_IDC_MSMT_LEADCHNL_RV_IMPEDANCE_VALUE"]),
    ("Impedenza VS", ["MDC_IDC_MSMT_LEADCHNL_LV_IMPEDANCE_VALUE"]),
    ("Impedenza shock", ["MDC_IDC_MSMT_LEADHVCHNL_IMPEDANCE"]),
    ("Ampiezza del segnale", ["MDC_IDC_MSMT_LEADCHNL_MIXED_SENSING_INTR_AMPL_MEAN",
                              "MDC_IDC_MSMT_LEADCHNL_RV_SENSING_INTR_AMPL_MEAN"]),
    ("Batteria", ["MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE", "MDC_IDC_MSMT_BATTERY_STATUS"]),
]
BURDEN_TERMS = KEY_MEASURES[0][1]


# --- dashboard -----------------------------------------------------------
@router.get("/dashboard")
def dashboard(conn=DB):
    kpi = q1(conn, """
        SELECT (SELECT count(DISTINCT patient_pk) FROM cied.device WHERE patient_pk IS NOT NULL) AS patients,
               (SELECT count(*) FROM cied.device d WHERE NOT EXISTS (
                    SELECT 1 FROM cied.implant i WHERE i.device_pk = d.device_pk AND i.explant_date IS NOT NULL))
                                                                                  AS active_devices,
               (SELECT count(*) FROM cied.session s JOIN cied.export e USING (export_pk)
                 WHERE e.received_at > now() - interval '24 hours')               AS sessions_24h,
               (SELECT count(DISTINCT s.device_pk) FROM cied.session s JOIN cied.export e USING (export_pk)
                 WHERE e.received_at > now() - interval '24 hours')               AS devices_24h,
               (SELECT max(received_at) FROM cied.export)                         AS last_sync,
               (SELECT count(*) FROM cied.v_device_pending)                       AS pending""")
    notif = q(conn, "SELECT * FROM vault.notification_worklist(true, NULL, 1000)")
    kpi["open_notifications"] = len(notif)
    kpi["open_high"] = sum(1 for n in notif if n["priority"] == "HIGH")
    kpi["open_medium"] = sum(1 for n in notif if n["priority"] == "MEDIUM")
    pending = q(conn, "SELECT * FROM vault.pending_devices()")
    return {"kpi": kpi, "notifications": notif[:8], "pending": pending[:3], "pending_total": len(pending),
            "recent": q(conn, "SELECT * FROM vault.recently_viewed(5)")}


@router.get("/contatori")
def counters(conn=DB):
    """Numeri del menu laterale (notifiche da valutare, schede da completare)."""
    return q1(conn, """SELECT n.total AS open_notifications, n.high AS open_high,
                              (SELECT count(*) FROM cied.v_device_pending) AS pending,
                              (SELECT max(received_at) FROM cied.export) AS last_sync
                         FROM vault.open_notification_count() n""")


# --- notifiche -----------------------------------------------------------
@router.get("/notifiche")
def notifications(tutte: bool = False, priorita: str | None = Query(None, pattern="^(HIGH|MEDIUM|LOW)$"),
                  conn=DB):
    return q(conn, "SELECT * FROM vault.notification_worklist(%s, %s, 500)", (not tutte, priorita))


class Review(BaseModel):
    nota: str | None = Field(None, max_length=2000)


@router.post("/notifiche/{notification_pk}/valuta")
def review(notification_pk: int, body: Review, conn=DB):
    if q1(conn, "SELECT 1 AS x FROM cied.notification WHERE notification_pk = %s", (notification_pk,)) is None:
        raise HTTPException(404, "Notifica inesistente")
    q(conn, "SELECT vault.review_notification(%s, %s)", (notification_pk, body.nota))
    return {"ok": True}


# --- trasmissioni e schede da completare ----------------------------------
@router.get("/trasmissioni")
def transmissions(conn=DB):
    return q(conn, "SELECT * FROM vault.recent_sessions(200)")


@router.get("/schede-da-completare")
def pending_devices(conn=DB):
    return q(conn, "SELECT * FROM vault.pending_devices()")


# --- ricerca pazienti ----------------------------------------------------
@router.get("/pazienti")
def search(q_: str | None = Query(None, alias="q", max_length=200), produttore: str | None = None,
           modello: str | None = None, gruppo: int | None = None,
           nao: str | None = Query(None, pattern="^(SI|NO|NON_INDICATO)$"), pagina: int = Query(0, ge=0),
           conn=DB):
    size = 25
    found, total = patients.search(conn, q_, manufacturer=produttore, model=modello, group=gruppo, nao=nao,
                                   limit=size, offset=pagina * size)
    return {"rows": found, "total": total, "page_size": size}


@router.get("/opzioni")
def options(conn=DB):
    out = patients.search_options(conn)
    out["explant_reasons"] = q(conn, "SELECT code, label FROM cied.explant_reason ORDER BY label")
    return out


@router.get("/catalogo")
def catalog(testo: str = Query("", max_length=100), sistema: str | None = None, nessuna: bool = False, conn=DB):
    """Catalogo delle patologie: ricerca per codice o descrizione.

    nessuna=true aggiunge la voce LOCAL:NONE (es. espianto di un loop recorder senza diagnosi);
    per le patologie pregresse «Nessuna» si indica con la casella dedicata.
    """
    like = f"%{testo.strip()}%"
    rows = q(conn, """SELECT coding_system, code, label FROM cied.condition
                       WHERE (code ILIKE %s OR label ILIKE %s)
                         AND (%s::text IS NULL OR coding_system = %s OR coding_system = 'LOCAL')
                         AND NOT (coding_system = 'LOCAL' AND code = 'NONE')
                       ORDER BY code LIMIT 30""", (like, like, sistema, sistema))
    if nessuna and testo.strip().lower() in "nessuna patologia":
        rows.insert(0, {"coding_system": "LOCAL", "code": "NONE", "label": "Nessuna patologia"})
    return rows


# --- gruppi --------------------------------------------------------------
class GroupIn(BaseModel):
    nome: str = Field(..., min_length=1, max_length=100)
    descrizione: str | None = Field(None, max_length=500)


class Members(BaseModel):
    pazienti: list[int] = Field(..., min_length=1, max_length=500)
    azione: str = Field("aggiungi", pattern="^(aggiungi|rimuovi)$")


@router.get("/gruppi")
def groups(conn=DB):
    return q(conn, """SELECT g.group_pk, g.name, g.description, g.created_at, count(m.patient_pk) AS patients
                        FROM cied.patient_group g LEFT JOIN cied.patient_group_member m USING (group_pk)
                       GROUP BY g.group_pk ORDER BY g.name""")


@router.post("/gruppi")
def create_group(body: GroupIn, conn=DB):
    return {"group_pk": patients.create_group(conn, body.nome, body.descrizione)}


@router.post("/gruppi/{group_pk}/membri")
def group_members(group_pk: int, body: Members, conn=DB):
    pks = [r["patient_pk"] for r in q(conn, "SELECT * FROM vault.patient_pks(%s)", (body.pazienti,))]
    if not pks:
        raise HTTPException(404, "Nessun paziente trovato")
    if body.azione == "aggiungi":
        n = sum(conn.execute("""INSERT INTO cied.patient_group_member (group_pk, patient_pk) VALUES (%s, %s)
                                ON CONFLICT DO NOTHING""", (group_pk, pk)).rowcount for pk in pks)
    else:
        n = sum(conn.execute("DELETE FROM cied.patient_group_member WHERE group_pk = %s AND patient_pk = %s",
                             (group_pk, pk)).rowcount for pk in pks)
    return {"changed": n}


# --- scheda paziente -----------------------------------------------------
def _record(conn, patient_no: int) -> dict:
    rec = q1(conn, "SELECT vault.patient_record(%s) AS r", (patient_no,))["r"]
    if rec is None:
        raise HTTPException(404, f"Paziente {patient_no} inesistente")
    return rec


def _implants(conn, patient_pk: int) -> list[dict]:
    implants = q(conn, """
        SELECT i.implant_pk, i.device_pk, d.device_type, d.model, d.manufacturer, i.implant_date, i.explant_date,
               i.explant_reason_code, er.label AS explant_reason, i.explant_reason_note, i.switched_to_cied,
               i.next_implant_pk, i.ilr_decisive, i.nao_at_implant, i.notes,
               (SELECT ni.implant_date - i.implant_date FROM cied.implant ni WHERE ni.implant_pk = i.next_implant_pk)
                   AS days_to_next
          FROM cied.implant i
          JOIN cied.device d USING (device_pk)
          LEFT JOIN cied.explant_reason er ON er.code = i.explant_reason_code
         WHERE i.patient_pk = %s
         ORDER BY i.implant_date DESC, i.implant_pk DESC""", (patient_pk,))
    conds = q(conn, """
        SELECT ic.implant_pk, ic.role, c.coding_system, c.code, c.label, ic.first_diagnosis_date
          FROM cied.implant_condition ic JOIN cied.condition c USING (condition_pk)
          JOIN cied.implant i USING (implant_pk)
         WHERE i.patient_pk = %s ORDER BY c.code""", (patient_pk,))
    for imp in implants:
        imp["conditions"] = [c for c in conds if c["implant_pk"] == imp["implant_pk"]]
    return implants


def _measures(conn, session_pk: int, device_pk: int, session_dtm) -> list[dict]:
    """Misure principali della sessione, con la variazione rispetto alla sessione precedente."""
    terms = [t for _, ts in KEY_MEASURES for t in ts]
    current = {r["term"]: r for r in q(conn, """
        SELECT DISTINCT ON (term) term, value_num, value_text, unit FROM cied.observation
         WHERE session_pk = %s AND term = ANY(%s) ORDER BY term, obs_pk""", (session_pk, terms))}
    previous = {r["term"]: r for r in q(conn, """
        SELECT DISTINCT ON (o.term) o.term, o.value_num, s.session_dtm FROM cied.observation o
          JOIN cied.session s USING (session_pk)
         WHERE s.device_pk = %s AND s.session_dtm < %s AND o.term = ANY(%s) AND o.value_num IS NOT NULL
         ORDER BY o.term, s.session_dtm DESC""", (device_pk, session_dtm, terms))}
    out = []
    for label, candidates in KEY_MEASURES:
        term = next((t for t in candidates if t in current), None)
        if term is None:
            continue
        cur, prev = current[term], previous.get(term)
        delta = (cur["value_num"] - prev["value_num"]
                 if prev and cur["value_num"] is not None and prev["value_num"] is not None else None)
        out.append({"label": label, "term": term, "value_num": cur["value_num"], "value_text": cur["value_text"],
                    "unit": cur["unit"], "delta": delta,
                    "previous_dtm": prev["session_dtm"] if prev else None})
    return out


@router.get("/pazienti/{patient_no}")
def patient(patient_no: int, conn=DB):
    rec = _record(conn, patient_no)
    device_pks = [d["device_pk"] for d in rec["devices"]]
    implants = _implants(conn, rec["patient_pk"])
    implanted = {i["device_pk"] for i in implants}
    last = q1(conn, """SELECT s.session_pk, s.device_pk, s.session_dtm, s.session_type, s.utc_offset_min,
                              d.device_type, d.model
                         FROM cied.session s JOIN cied.device d USING (device_pk)
                        WHERE s.device_pk = ANY(%s) ORDER BY s.session_dtm DESC LIMIT 1""", (device_pks,))
    counts = q1(conn, """SELECT (SELECT count(*) FROM cied.session WHERE device_pk = ANY(%(d)s)) AS sessions,
                                (SELECT count(*) FROM cied.v_episode e JOIN cied.device d USING (device_pseudo)
                                  WHERE d.device_pk = ANY(%(d)s)) AS episodes""", {"d": device_pks})
    notif = q(conn, "SELECT * FROM vault.patient_notifications(%s)", (patient_no,))
    return {
        "patient": rec,
        "last_access": q1(conn, "SELECT vault.last_access(%s) AS t", (patient_no,))["t"],
        "last_session": last,
        "measures": _measures(conn, last["session_pk"], last["device_pk"], last["session_dtm"]) if last else [],
        "implants": implants,
        "pending_devices": [d for d in rec["devices"] if d["device_pk"] not in implanted],
        "counts": {**counts, "implants": len(implants), "notifications": len(notif),
                   "open_notifications": sum(1 for n in notif if n["is_open"])},
        "open_notifications": [n for n in notif if n["is_open"]],
    }


def _device_pks(conn, patient_no: int) -> list[int]:
    """Dispositivi del paziente (senza leggere l'anagrafica: nessun accesso da registrare)."""
    pks = q1(conn, "SELECT vault.patient_device_pks(%s) AS d", (patient_no,))["d"]
    if not pks:
        raise HTTPException(404, f"Paziente {patient_no} inesistente o senza dispositivi")
    return pks


@router.get("/pazienti/{patient_no}/burden")
def burden(patient_no: int, giorni: int = Query(90, ge=7, le=3650), conn=DB):
    """Andamento del burden di FA (una misura per sessione)."""
    pks = _device_pks(conn, patient_no)
    return sorted(q(conn, """
        SELECT DISTINCT ON (s.session_pk) s.session_dtm, o.value_num, o.period_start, o.period_end
          FROM cied.observation o JOIN cied.session s USING (session_pk)
         WHERE s.device_pk = ANY(%s) AND o.term = ANY(%s) AND o.value_num IS NOT NULL
           AND s.session_dtm >= (SELECT max(session_dtm) FROM cied.session WHERE device_pk = ANY(%s))
                                - make_interval(days => %s)
         ORDER BY s.session_pk, array_position(%s, o.term)""",
             (pks, BURDEN_TERMS, pks, giorni, BURDEN_TERMS)), key=lambda r: r["session_dtm"])


@router.get("/pazienti/{patient_no}/trasmissioni")
def patient_sessions(patient_no: int, conn=DB):
    return q(conn, """SELECT s.session_pk, s.session_dtm, s.session_type, s.reprogrammed, d.device_type, d.model,
                             e.received_at, e.signed,
                             (SELECT count(*) FROM cied.observation o WHERE o.session_pk = s.session_pk) AS n_values
                        FROM cied.session s JOIN cied.device d USING (device_pk) JOIN cied.export e USING (export_pk)
                       WHERE s.device_pk = ANY(%s) ORDER BY s.session_dtm DESC""",
             (_device_pks(conn, patient_no),))


@router.get("/pazienti/{patient_no}/sessioni/{session_pk}")
def session_values(patient_no: int, session_pk: int, conn=DB):
    """Tutti i valori di una trasmissione, con il codice IEEE 11073-10103."""
    if q1(conn, "SELECT 1 AS x FROM cied.session WHERE session_pk = %s AND device_pk = ANY(%s)",
          (session_pk, _device_pks(conn, patient_no))) is None:
        raise HTTPException(404, "Trasmissione inesistente per questo paziente")
    return q(conn, """SELECT o.branch, o.section, o.group_path, o.name, o.term, o.ieee_code, o.value_text,
                             o.value_num, o.unit, o.value_dtm, o.period_start, o.period_end, t.is_standard
                        FROM cied.observation o JOIN cied.term t USING (term)
                       WHERE o.session_pk = %s ORDER BY o.obs_pk""", (session_pk,))


@router.get("/pazienti/{patient_no}/episodi")
def patient_episodes(patient_no: int, conn=DB):
    return q(conn, """SELECT e.* FROM cied.v_episode e JOIN cied.device d USING (device_pseudo)
                       WHERE d.device_pk = ANY(%s) AND e.branch = 'MDC'
                       ORDER BY e.session_dtm DESC, e.group_path""", (_device_pks(conn, patient_no),))


@router.get("/pazienti/{patient_no}/notifiche")
def patient_notifications(patient_no: int, conn=DB):
    return q(conn, "SELECT * FROM vault.patient_notifications(%s)", (patient_no,))


class Nao(BaseModel):
    nao: bool


@router.put("/pazienti/{patient_no}/nao")
def set_nao(patient_no: int, body: Nao, conn=DB):
    pk = q1(conn, "SELECT patient_pk FROM vault.patient_pks(ARRAY[%s]::bigint[])", (patient_no,))
    if pk is None:
        raise HTTPException(404, f"Paziente {patient_no} inesistente")
    conn.execute("UPDATE cied.patient SET nao_therapy = %s, nao_updated_at = now() WHERE patient_pk = %s",
                 (body.nao, pk["patient_pk"]))
    return {"ok": True}


# --- scheda di impianto ed espianto --------------------------------------
@router.get("/dispositivi/{device_pk}/scheda")
def implant_form(device_pk: int, conn=DB):
    card = q1(conn, "SELECT vault.device_card(%s) AS c", (device_pk,))["c"]
    if card is None:
        raise HTTPException(404, "Dispositivo inesistente")
    implant = None
    others = []
    if card["patient_pk"]:
        all_implants = _implants(conn, card["patient_pk"])
        implant = next((i for i in all_implants if i["device_pk"] == device_pk), None)
        others = [{"implant_pk": i["implant_pk"], "device_type": i["device_type"], "model": i["model"],
                   "implant_date": i["implant_date"]} for i in all_implants if i["device_pk"] != device_pk]
    return {"device": card, "implant": implant, "other_implants": others,
            "explant_reasons": q(conn, "SELECT code, label FROM cied.explant_reason ORDER BY label")}


class ConditionIn(BaseModel):
    codice: str = Field(..., min_length=1, max_length=20)
    sistema: str = Field("ICD-10-IM", pattern="^(ICD-10-IM|ICD-9-CM|LOCAL)$")
    prima_diagnosi: date | None = None

    def to_condition(self) -> clinical.Condition:
        return clinical.Condition(self.codice, self.sistema, self.prima_diagnosi)


class ImplantIn(BaseModel):
    data_impianto: date
    nessuna_pregressa: bool = False
    pregresse: list[ConditionIn] = []
    indicazioni: list[ConditionIn] = Field(..., min_length=1)
    sospette: list[ConditionIn] = []
    nao: bool
    note: str | None = Field(None, max_length=2000)


@router.post("/dispositivi/{device_pk}/impianto")
def save_implant(device_pk: int, body: ImplantIn, conn=DB):
    if body.nessuna_pregressa and body.pregresse:
        raise ValueError("«Nessuna patologia pregressa» non può essere combinata con altre patologie")
    pregresse = ["LOCAL:NONE"] if body.nessuna_pregressa else [c.to_condition() for c in body.pregresse]
    if not pregresse:
        raise ValueError("Indicare le patologie pregresse oppure «Nessuna»")
    if body.data_impianto > date.today():
        raise ValueError("La data di impianto non può essere nel futuro")
    pk = clinical.register_implant(conn, device_pk, pregresse, [c.to_condition() for c in body.indicazioni],
                                   implant_date=body.data_impianto, notes=body.note, nao_therapy=body.nao,
                                   sospette=[c.to_condition() for c in body.sospette] or None)
    return {"implant_pk": pk}


class ExplantIn(BaseModel):
    data_espianto: date
    motivazione: str = Field(..., min_length=1, max_length=40)
    nota_motivazione: str | None = Field(None, max_length=500)
    diagnosticate: list[ConditionIn] = Field(..., min_length=1)
    passaggio_altro_cied: bool
    impianto_successivo: int | None = None
    ilr_determinante: bool | None = None


@router.post("/impianti/{implant_pk}/espianto")
def save_explant(implant_pk: int, body: ExplantIn, conn=DB):
    if body.data_espianto > date.today():
        raise ValueError("La data di espianto non può essere nel futuro")
    clinical.register_explant(conn, implant_pk, body.data_espianto, body.motivazione,
                              [c.to_condition() for c in body.diagnosticate], body.passaggio_altro_cied,
                              next_implant_pk=body.impianto_successivo if body.passaggio_altro_cied else None,
                              ilr_decisive=body.ilr_determinante if body.passaggio_altro_cied else None,
                              reason_note=(body.nota_motivazione or "").strip() or None)
    return {"ok": True}


class DiagnosesIn(BaseModel):
    diagnosticate: list[ConditionIn] = Field(..., min_length=1)


@router.post("/impianti/{implant_pk}/diagnosi")
def save_diagnoses(implant_pk: int, body: DiagnosesIn, conn=DB):
    clinical.add_diagnoses(conn, implant_pk, [c.to_condition() for c in body.diagnosticate])
    return {"ok": True}
