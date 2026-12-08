"""API dell'ambiente dell'analista (ruolo PostgreSQL cied_analyst).

Il ruolo può leggere solo lo schema pseudonimizzato cied (e salvare le proprie
coorti in webapp.saved_cohort): nomi, seriali, ID paziente e link HMSC non sono
raggiungibili nemmeno per errore. I pazienti compaiono con lo pseudonimo HMAC e
l'età in fasce di 5 anni.
"""
from __future__ import annotations

import io
import re
import zipfile
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from psycopg import sql
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from cied import export as X
from cied.web.app import Config, get_config, q, q1, role_db

router = APIRouter(prefix="/api/analista", tags=["analista"])
DB = Depends(role_db("analista"))

BURDEN = "MDC_IDC_STAT_AT_BURDEN_PERCENT"
DEVICE_TYPES = {"PM": "Pacemaker", "ICD": "ICD", "CRT_P": "CRT-P", "CRT_D": "CRT-D", "Monitor": "Loop recorder"}
PERIODS = {"tutto": None, "365": 365, "90": 90, "30": 30}

DESCRIPTIONS = {
    "v_measurement": "Misure per sessione: burden FA, frequenza, SDANN, impedenze, batteria",
    "v_episode": "Episodi aritmici per tipo: conteggi recenti e totali",
    "v_zone": "Zone di rilevamento programmate",
    "v_implant": "Impianti ed espianti con patologie, indicazione e NAO",
    "v_ilr_outcome": "Esito dei loop recorder e giorni al CIED terapeutico",
    "v_device_pending": "Dispositivi senza scheda clinica",
    "notification": "Notifiche Home Monitoring con priorità e stato",
    "session": "Sessioni (trasmissioni) per dispositivo",
    "device": "Dispositivi (pseudonimizzati)",
    "patient": "Pazienti (pseudonimo, sesso, età)",
    "condition": "Catalogo delle patologie (ICD-10-IM / ICD-9-CM)",
    "explant_reason": "Catalogo delle motivazioni di espianto",
    "observation": "Tutti i valori dei report, uno per riga",
    "term": "Vocabolario dei codici IEEE 11073-10103 ricevuti",
}
# Colonne che non devono mai comparire in un export (controllo mostrato all'utente;
# la garanzia vera è che il ruolo cied_analyst non vede lo schema vault)
FORBIDDEN = re.compile(r"name_family|name_given|serial|hmsc|link|patient_no|birth_date|clinician|"
                       r"vendor_patient|^dob$|identifier", re.I)


# --- filtri della coorte -------------------------------------------------
class Filters(BaseModel):
    tipo: str | None = None                 # device_type
    produttore: str | None = None
    periodo: str = "tutto"                  # tutto | 365 | 90 | 30 (giorni)
    indicazione: int | None = None          # condition_pk con ruolo INDICAZIONE
    nao: str | None = Field(None, pattern="^(SI|NO|NON_INDICATO)$")
    gruppo: int | None = None

    def days(self) -> int | None:
        if self.periodo not in PERIODS:
            raise ValueError("Periodo non valido")
        return PERIODS[self.periodo]


def cohort_sql(f: Filters) -> tuple[sql.Composable, dict]:
    """SELECT dei patient_pk della coorte e parametri."""
    cond, p = [sql.SQL("EXISTS (SELECT 1 FROM cied.device d WHERE d.patient_pk = p.patient_pk{t}{m})").format(
        t=sql.SQL(" AND d.device_type = %(tipo)s") if f.tipo else sql.SQL(""),
        m=sql.SQL(" AND d.manufacturer = %(mfg)s") if f.produttore else sql.SQL(""))], {}
    if f.tipo:
        p["tipo"] = f.tipo
    if f.produttore:
        p["mfg"] = f.produttore
    if f.days():
        cond.append(sql.SQL("EXISTS (SELECT 1 FROM cied.session s JOIN cied.device d USING (device_pk) "
                            "WHERE d.patient_pk = p.patient_pk AND s.session_dtm >= now() - make_interval(days => %(days)s))"))
        p["days"] = f.days()
    if f.indicazione:
        cond.append(sql.SQL("EXISTS (SELECT 1 FROM cied.implant i JOIN cied.implant_condition ic USING (implant_pk) "
                            "WHERE i.patient_pk = p.patient_pk AND ic.role = 'INDICAZIONE' "
                            "AND ic.condition_pk = %(ind)s)"))
        p["ind"] = f.indicazione
    if f.nao == "SI":
        cond.append(sql.SQL("p.nao_therapy"))
    elif f.nao == "NO":
        cond.append(sql.SQL("NOT p.nao_therapy"))
    elif f.nao == "NON_INDICATO":
        cond.append(sql.SQL("p.nao_therapy IS NULL"))
    if f.gruppo:
        cond.append(sql.SQL("p.patient_pk IN (SELECT patient_pk FROM cied.patient_group_member "
                            "WHERE group_pk = %(grp)s)"))
        p["grp"] = f.gruppo
    return sql.SQL("SELECT p.patient_pk FROM cied.patient p WHERE ") + sql.SQL(" AND ").join(cond), p


def cohort_pks(conn, f: Filters) -> list[int]:
    query, params = cohort_sql(f)
    return [r[0] for r in conn.execute(query, params).fetchall()]


@router.get("/opzioni")
def options(conn=DB):
    return {
        "device_types": [{"value": r["device_type"], "label": DEVICE_TYPES.get(r["device_type"], r["device_type"]),
                          "n": r["n"]} for r in q(conn, """SELECT device_type, count(*) AS n FROM cied.device
                                                         WHERE device_type IS NOT NULL GROUP BY 1 ORDER BY 1""")],
        "manufacturers": q(conn, """SELECT d.manufacturer AS value, coalesce(m.name, d.manufacturer) AS label,
                                           count(*) AS n
                                      FROM cied.device d LEFT JOIN cied.manufacturer m ON m.code = d.manufacturer
                                     GROUP BY 1, 2 ORDER BY 2"""),
        "indications": q(conn, """SELECT c.condition_pk AS value, c.code, c.label, count(DISTINCT i.patient_pk) AS n
                                    FROM cied.implant_condition ic JOIN cied.condition c USING (condition_pk)
                                    JOIN cied.implant i USING (implant_pk)
                                   WHERE ic.role = 'INDICAZIONE' GROUP BY 1, 2, 3 ORDER BY 2"""),
        "groups": q(conn, """SELECT g.group_pk AS value, g.name AS label, count(m.patient_pk) AS n
                               FROM cied.patient_group g LEFT JOIN cied.patient_group_member m USING (group_pk)
                              GROUP BY 1, 2 ORDER BY 2"""),
        "saved": q(conn, "SELECT cohort_pk, name, filters, created_by, created_at FROM webapp.saved_cohort ORDER BY name"),
    }


class CohortQuery(BaseModel):
    filtri: Filters = Filters()
    pagina: int = Field(0, ge=0)


@router.post("/coorte")
def cohort(body: CohortQuery, conn=DB):
    f = body.filtri
    pks = cohort_pks(conn, f)
    size = 20
    days = f.days()
    period = sql.SQL("AND s.session_dtm >= now() - make_interval(days => {})").format(sql.Literal(days)) \
        if days else sql.SQL("")
    kpi = q1(conn, sql.SQL("""
        SELECT (SELECT count(*) FROM cied.patient p WHERE EXISTS
                   (SELECT 1 FROM cied.device d WHERE d.patient_pk = p.patient_pk)) AS total_patients,
               (SELECT count(*) FROM cied.session s JOIN cied.device d USING (device_pk)
                 WHERE d.patient_pk = ANY(%(p)s) {per}) AS sessions,
               (SELECT count(*) FROM cied.observation o JOIN cied.session s USING (session_pk)
                  JOIN cied.device d USING (device_pk) WHERE d.patient_pk = ANY(%(p)s) {per}) AS observations
    """).format(per=period), {"p": pks})
    kpi["patients"] = len(pks)

    burden = q1(conn, """
        WITH last AS (
            SELECT DISTINCT ON (d.patient_pk) d.patient_pk, o.value_num
              FROM cied.observation o JOIN cied.session s USING (session_pk) JOIN cied.device d USING (device_pk)
             WHERE d.patient_pk = ANY(%(p)s) AND o.term = %(t)s AND o.value_num IS NOT NULL
             ORDER BY d.patient_pk, s.session_dtm DESC)
        SELECT count(*) FILTER (WHERE value_num < 1) AS b0,
               count(*) FILTER (WHERE value_num >= 1 AND value_num < 5) AS b1,
               count(*) FILTER (WHERE value_num >= 5 AND value_num < 10) AS b2,
               count(*) FILTER (WHERE value_num >= 10 AND value_num < 25) AS b3,
               count(*) FILTER (WHERE value_num >= 25 AND value_num < 50) AS b4,
               count(*) FILTER (WHERE value_num >= 50) AS b5,
               count(*) AS n
          FROM last""", {"p": pks, "t": BURDEN})

    ilr = q1(conn, """
        SELECT count(*) AS total,
               count(*) FILTER (WHERE o.switched_to_cied) AS to_therapy,
               count(*) FILTER (WHERE o.ilr_explant_date IS NOT NULL AND NOT o.switched_to_cied) AS explanted,
               count(*) FILTER (WHERE o.ilr_explant_date IS NULL) AS ongoing,
               count(*) FILTER (WHERE o.ilr_decisive) AS decisive,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY o.days_to_therapy) AS median_days
          FROM cied.v_ilr_outcome o JOIN cied.patient p USING (patient_pseudo)
         WHERE p.patient_pk = ANY(%(p)s)""", {"p": pks})

    table = q(conn, """
        SELECT p.patient_pseudo, p.sex,
               CASE WHEN p.birth_year IS NULL THEN NULL ELSE
                   (((extract(year FROM current_date)::int - p.birth_year) / 5) * 5)::text || '–' ||
                   (((extract(year FROM current_date)::int - p.birth_year) / 5) * 5 + 4)::text END AS age_band,
               p.nao_therapy,
               (SELECT d.device_type FROM cied.device d LEFT JOIN cied.implant i USING (device_pk)
                 WHERE d.patient_pk = p.patient_pk
                 ORDER BY (i.explant_date IS NULL) DESC, coalesce(i.implant_date, d.implant_dt) DESC NULLS LAST
                 LIMIT 1) AS device_type,
               (SELECT string_agg(DISTINCT c.code, ', ') FROM cied.implant i
                  JOIN cied.implant_condition ic USING (implant_pk) JOIN cied.condition c USING (condition_pk)
                 WHERE i.patient_pk = p.patient_pk AND ic.role = 'INDICAZIONE') AS indications,
               ls.session_dtm AS last_session,
               (SELECT o.value_num FROM cied.observation o
                 WHERE o.session_pk = ls.session_pk AND o.term = %(t)s LIMIT 1) AS last_burden
          FROM cied.patient p
          LEFT JOIN LATERAL (SELECT s.session_pk, s.session_dtm FROM cied.session s JOIN cied.device d USING (device_pk)
                              WHERE d.patient_pk = p.patient_pk ORDER BY s.session_dtm DESC LIMIT 1) ls ON true
         WHERE p.patient_pk = ANY(%(p)s)
         ORDER BY ls.session_dtm DESC NULLS LAST, p.patient_pseudo
         LIMIT %(n)s OFFSET %(o)s""", {"p": pks, "t": BURDEN, "n": size, "o": body.pagina * size})
    for r in table:
        r["device_label"] = DEVICE_TYPES.get(r["device_type"], r["device_type"])
    return {"kpi": kpi, "burden": burden, "ilr": ilr, "rows": table, "page_size": size}


class SavedCohort(BaseModel):
    nome: str = Field(..., min_length=1, max_length=100)
    filtri: Filters


@router.post("/coorti")
def save_cohort(body: SavedCohort, conn=DB):
    user = q1(conn, "SELECT current_setting('cied.app_user') AS u")["u"]
    row = q1(conn, """INSERT INTO webapp.saved_cohort (name, filters, created_by) VALUES (%s, %s, %s)
                           ON CONFLICT (name) DO UPDATE SET filters = EXCLUDED.filters,
                               created_by = EXCLUDED.created_by, created_at = now()
                           RETURNING cohort_pk""", (body.nome.strip(), Jsonb(body.filtri.model_dump()), user))
    return row


@router.delete("/coorti/{cohort_pk}")
def delete_cohort(cohort_pk: int, conn=DB):
    conn.execute("DELETE FROM webapp.saved_cohort WHERE cohort_pk = %s", (cohort_pk,))
    return {"ok": True}


# --- consultazione delle viste ------------------------------------------
class Browse(BaseModel):
    vista: str
    filtri: Filters | None = None
    pagina: int = Field(0, ge=0)


@router.post("/vista")
def browse(body: Browse, conn=DB):
    """Righe di una vista dello schema cied, come usciranno nel CSV (età, anno di impianto)."""
    pks = cohort_pks(conn, body.filtri) if body.filtri else None
    size = 50
    cols, data = X.preview(conn, body.vista, limit=size, offset=body.pagina * size, patient_pks=pks)
    return {"columns": cols, "rows": data, "page_size": size,
            "total": X.count_rows(conn, body.vista, patient_pks=pks)}


@router.get("/qualita")
def quality(conn=DB):
    """Indicatori di qualità e completezza dei dati."""
    return q1(conn, """
        SELECT (SELECT count(*) FROM cied.device) AS devices,
               (SELECT count(*) FROM cied.v_device_pending) AS devices_without_record,
               (SELECT count(*) FROM cied.session) AS sessions,
               (SELECT count(*) FROM cied.export WHERE NOT signed) AS unsigned_exports,
               (SELECT count(*) FROM cied.export) AS exports,
               (SELECT count(*) FROM cied.observation) AS observations,
               (SELECT count(*) FROM cied.observation WHERE tz_assumed) AS tz_assumed,
               (SELECT count(*) FROM cied.term) AS terms,
               (SELECT count(*) FROM cied.term WHERE NOT is_standard) AS vendor_terms,
               (SELECT count(*) FROM cied.patient WHERE birth_year IS NULL) AS patients_without_birth_year,
               (SELECT count(*) FROM cied.patient WHERE nao_therapy IS NULL) AS patients_without_nao,
               (SELECT count(*) FROM cied.patient) AS patients,
               (SELECT count(*) FROM cied.device d WHERE NOT EXISTS
                   (SELECT 1 FROM cied.session s WHERE s.device_pk = d.device_pk
                      AND s.session_dtm > now() - interval '30 days')) AS devices_silent_30d,
               (SELECT count(*) FROM cied.implant WHERE explant_date IS NOT NULL) AS explants,
               (SELECT count(*) FROM cied.condition WHERE coding_system = 'ICD-9-CM') AS icd9_conditions,
               (SELECT count(*) FROM cied.condition WHERE coding_system = 'ICD-10-IM') AS icd10_conditions,
               (SELECT max(received_at) FROM cied.export) AS last_sync""")


# --- export CSV ----------------------------------------------------------
@router.get("/export/viste")
def export_views(conn=DB):
    out = []
    for name in X.exportable(conn):
        cols = X._columns(conn, name)
        out.append({"name": name, "description": DESCRIPTIONS.get(name, ""), "columns": cols,
                    "is_view": name.startswith("v_"),
                    "group_filter": any(c in cols for c, _ in X._GROUP_FILTERS)})
    return out


class ExportQuery(BaseModel):
    viste: list[str] = Field(..., min_length=1, max_length=30)
    excel: bool = False
    filtri: Filters | None = None
    etichetta: str | None = Field(None, max_length=100)


@router.post("/export/conteggi")
def export_counts(body: ExportQuery, conn=DB):
    pks = cohort_pks(conn, body.filtri) if body.filtri else None
    out = {}
    for name in body.viste:
        try:
            out[name] = X.count_rows(conn, name, patient_pks=pks)
        except ValueError:
            out[name] = None                  # non filtrabile per paziente
    return out


@router.post("/export/anteprima")
def export_preview(body: ExportQuery, conn=DB):
    pks = cohort_pks(conn, body.filtri) if body.filtri else None
    cols, data = X.preview(conn, body.viste[0], limit=5, patient_pks=pks)
    return {"columns": cols, "rows": data}


@router.post("/export/controllo")
def privacy_check(body: ExportQuery, conn=DB):
    """Controlli mostrati prima dell'export."""
    exportable = set(X.exportable(conn))
    cols = {n: X.preview(conn, n, limit=0)[0] for n in body.viste if n in exportable}
    bad = sorted({f"{n}.{c}" for n, cs in cols.items() for c in cs if FORBIDDEN.search(c)})
    dates = sorted({f"{n}.{c}" for n, cs in cols.items() for c in cs if c in ("implant_date", "birth_year")})
    vault = q1(conn, "SELECT has_schema_privilege('vault', 'USAGE') AS v")["v"]
    return {"only_cied": all(n in exportable for n in body.viste), "forbidden_columns": bad,
            "generalized_dates": not dates, "vault_reachable": vault,
            "pseudonym": any("pseudo" in c for cs in cols.values() for c in cs)}


@router.post("/export")
def do_export(body: ExportQuery, conn=DB, cfg: Config = Depends(get_config)):
    pks = cohort_pks(conn, body.filtri) if body.filtri else None
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    label = re.sub(r"[^A-Za-z0-9_-]+", "_", body.etichetta or "")[:40].strip("_")
    folder = cfg.export_dir / (f"{stamp}_{label}" if label else stamp)
    folder.mkdir(parents=True, exist_ok=True)
    report = []
    for name in body.viste:
        path = folder / f"{name}.csv"
        n = X.export_csv(conn, name, path, excel=body.excel, patient_pks=pks)
        report.append({"name": name, "rows": n, "bytes": path.stat().st_size})
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for r in report:
            z.write(folder / f"{r['name']}.csv", f"{r['name']}.csv")
    zip_name = f"cied_export_{folder.name}.zip"
    (folder / zip_name).write_bytes(buf.getvalue())
    return Response(buf.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{zip_name}"',
                             "X-Export-Folder": str(folder)})


@router.get("/export/recenti")
def recent_exports(cfg: Config = Depends(get_config), conn=DB):
    if not cfg.export_dir.exists():
        return []
    out = []
    for folder in sorted((p for p in cfg.export_dir.iterdir() if p.is_dir()), reverse=True)[:10]:
        files = sorted(folder.glob("*.csv"))
        out.append({"folder": folder.name, "files": [f.name for f in files],
                    "bytes": sum(f.stat().st_size for f in files),
                    "created": datetime.fromtimestamp(folder.stat().st_mtime)})
    return out


@router.get("/export/recenti/{folder}")
def download_recent(folder: str, cfg: Config = Depends(get_config), conn=DB):
    if not re.fullmatch(r"[0-9]{8}-[0-9]{6}(_[A-Za-z0-9_-]+)?", folder):
        raise HTTPException(404, "Export inesistente")
    zips = list((cfg.export_dir / folder).glob("*.zip"))
    if not zips:
        raise HTTPException(404, "Export inesistente")
    return Response(zips[0].read_bytes(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{zips[0].name}"'})
