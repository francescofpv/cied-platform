-- =====================================================================
-- Web app: utenti, coorti salvate, funzioni di lettura per il personale
-- sanitario (con registro degli accessi) e valutazione delle notifiche.
--
-- Eseguito da init_schema() dopo schema.sql e seed.sql. Rieseguibile.
--
-- La web app si collega con l'utente del file .env e, a ogni richiesta,
-- passa al ruolo dell'utente collegato con SET ROLE:
--   analista -> cied_analyst   (solo schema cied: i dati identificativi
--                               non sono raggiungibili, lo garantisce PostgreSQL)
--   clinico  -> cied_clinician (dati identificativi solo tramite le funzioni
--                               qui sotto, che registrano ogni accesso)
-- Il nome dell'utente della web app arriva nella variabile di sessione
-- cied.app_user e finisce nel registro degli accessi.
-- =====================================================================

CREATE SCHEMA IF NOT EXISTS webapp;

-- Utenti della web app (personale, non pazienti). Password: hash scrypt.
CREATE TABLE IF NOT EXISTS webapp.app_user (
    username      text PRIMARY KEY,
    display_name  text NOT NULL,
    role          text NOT NULL CHECK (role IN ('clinico', 'analista')),
    password_hash text NOT NULL,
    active        boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_login    timestamptz
);

-- Coorti salvate dall'analista: solo i filtri, nessun dato di pazienti.
CREATE TABLE IF NOT EXISTS webapp.saved_cohort (
    cohort_pk   serial PRIMARY KEY,
    name        text NOT NULL UNIQUE,
    filters     jsonb NOT NULL,
    created_by  text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- Registro degli accessi: anche l'utente della web app e il paziente consultato
ALTER TABLE vault.access_log ADD COLUMN IF NOT EXISTS app_user   text;
ALTER TABLE vault.access_log ADD COLUMN IF NOT EXISTS patient_no bigint;
CREATE INDEX IF NOT EXISTS ix_access_log_user ON vault.access_log (app_user, accessed_at DESC);

-- Valutazione locale delle notifiche Home Monitoring ("segna come valutata").
-- Sta nel vault perché contiene chi ha valutato e una nota libera, che può
-- contenere dati identificativi: non deve finire negli export CSV.
CREATE TABLE IF NOT EXISTS vault.notification_review (
    notification_pk bigint PRIMARY KEY REFERENCES cied.notification ON DELETE CASCADE,
    reviewed_by     text NOT NULL,
    reviewed_at     timestamptz NOT NULL DEFAULT now(),
    note            text
);

-- Utente della web app per la richiesta in corso (NULL fuori dalla web app)
CREATE OR REPLACE FUNCTION vault.current_app_user() RETURNS text
LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('cied.app_user', true), '')
$$;

CREATE OR REPLACE FUNCTION vault.log_access(p_action text, p_rows integer, p_patient_no bigint DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    INSERT INTO vault.access_log (db_user, action, rows_returned, app_user, patient_no)
    VALUES (session_user, p_action, p_rows, vault.current_app_user(), p_patient_no)
$$;

-- Notifica "da valutare": non ancora vista nel Service Center e non valutata qui
CREATE OR REPLACE FUNCTION cied.notification_is_open(p_status text, p_pk bigint) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT coalesce(p_status, 'UNACKNOWLEDGED') <> 'ACKNOWLEDGED'
       AND NOT EXISTS (SELECT 1 FROM vault.notification_review r WHERE r.notification_pk = p_pk)
$$;
-- (usata solo dentro funzioni SECURITY DEFINER: il ruolo analista non la può eseguire)
REVOKE ALL ON FUNCTION cied.notification_is_open(text, bigint) FROM PUBLIC;

-- ---------------------------------------------------------------------
-- Scheda paziente: anagrafica, ID esterni, dispositivi (con seriale e link
-- HMSC) e gruppi. Ogni chiamata è registrata con il codice del paziente.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vault.patient_record(p_no bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb;
BEGIN
    SELECT jsonb_build_object(
        'patient_no', vp.patient_no, 'patient_pk', cp.patient_pk,
        'name_family', vp.name_family, 'name_given', vp.name_given,
        'birth_date', vp.birth_date, 'sex', vp.sex,
        'nao_therapy', cp.nao_therapy, 'nao_updated_at', cp.nao_updated_at,
        'identifiers', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'system', pi.system, 'namespace', pi.namespace, 'value', pi.value,
                'first_seen', pi.first_seen, 'last_seen', pi.last_seen) ORDER BY pi.last_seen DESC)
            FROM vault.patient_identifier pi WHERE pi.patient_no = vp.patient_no), '[]'),
        'devices', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'device_pk', d.device_pk, 'manufacturer', d.manufacturer,
                'manufacturer_name', coalesce(m.name, d.manufacturer), 'model', d.model,
                'device_type', d.device_type, 'serial', di.serial_number, 'hmsc_link', di.hmsc_link,
                'implant_dt', d.implant_dt, 'source', d.source) ORDER BY di.first_seen)
            FROM vault.device_identity di
            JOIN cied.device d ON d.device_pseudo = di.device_pseudo
            LEFT JOIN cied.manufacturer m ON m.code = d.manufacturer
            WHERE di.patient_no = vp.patient_no), '[]'),
        'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('group_pk', g.group_pk, 'name', g.name)
                                             ORDER BY g.name)
            FROM cied.patient_group_member gm JOIN cied.patient_group g USING (group_pk)
            WHERE gm.patient_pk = cp.patient_pk), '[]'))
      INTO r
      FROM vault.patient vp
      JOIN cied.patient cp ON cp.patient_pseudo = vp.patient_pseudo
     WHERE vp.patient_no = p_no;

    PERFORM vault.log_access('patient_record', CASE WHEN r IS NULL THEN 0 ELSE 1 END, p_no);
    RETURN r;
END $$;

-- Paziente e dispositivo per la scheda d'impianto (anche se la scheda non c'è ancora)
CREATE OR REPLACE FUNCTION vault.device_card(p_device_pk bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb; p_no bigint;
BEGIN
    SELECT jsonb_build_object(
        'device_pk', d.device_pk, 'device_type', d.device_type, 'model', d.model,
        'manufacturer', d.manufacturer, 'manufacturer_name', coalesce(m.name, d.manufacturer),
        'serial', di.serial_number, 'implant_dt', d.implant_dt, 'source', d.source,
        'first_session', (SELECT min(s.session_dtm) FROM cied.session s WHERE s.device_pk = d.device_pk),
        'patient_pk', d.patient_pk, 'patient_no', vp.patient_no,
        'name_family', vp.name_family, 'name_given', vp.name_given,
        'birth_date', vp.birth_date, 'sex', vp.sex, 'nao_therapy', cp.nao_therapy),
           vp.patient_no
      INTO r, p_no
      FROM cied.device d
      LEFT JOIN vault.device_identity di ON di.device_pseudo = d.device_pseudo
      LEFT JOIN cied.manufacturer m ON m.code = d.manufacturer
      LEFT JOIN cied.patient cp ON cp.patient_pk = d.patient_pk
      LEFT JOIN vault.patient vp ON vp.patient_pseudo = cp.patient_pseudo
     WHERE d.device_pk = p_device_pk;

    PERFORM vault.log_access('device_card', CASE WHEN r IS NULL THEN 0 ELSE 1 END, p_no);
    RETURN r;
END $$;

-- Coda unica degli allarmi: le notifiche di tutti i produttori, con il nome del paziente.
-- Prima quelle da valutare, per urgenza: rosse, priorità non riconosciuta (per prudenza
-- subito dopo le rosse), gialle, basse; a parità, prima chi aspetta da più tempo.
-- Le già valutate seguono, dalla più recente.
DROP FUNCTION IF EXISTS vault.alarm_queue();      -- doppione, sostituito da questa
DROP FUNCTION IF EXISTS vault.notification_worklist(boolean, text, integer);
CREATE FUNCTION vault.notification_worklist(p_only_open boolean DEFAULT true,
                                            p_priority text DEFAULT NULL, p_limit integer DEFAULT 100)
RETURNS TABLE (notification_pk bigint, patient_no bigint, name_family text, name_given text,
               sex text, birth_date date, device_pk bigint, device_type text, model text,
               manufacturer_name text,
               priority text, status text, universal_code text, vendor_code text,
               description_short text, dtm timestamptz, update_dtm timestamptz,
               is_open boolean, reviewed_by text, reviewed_at timestamptz, review_note text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
    RETURN QUERY
    SELECT nt.notification_pk, vp.patient_no, vp.name_family, vp.name_given, vp.sex, vp.birth_date,
           d.device_pk, d.device_type, d.model, coalesce(m.name, d.manufacturer),
           nt.priority, nt.status, nt.universal_code, nt.vendor_code,
           nt.description_short, nt.dtm, nt.update_dtm,
           cied.notification_is_open(nt.status, nt.notification_pk),
           r.reviewed_by, r.reviewed_at, r.note
      FROM cied.notification nt
      JOIN cied.device d ON d.device_pk = nt.device_pk
      LEFT JOIN cied.manufacturer m ON m.code = d.manufacturer
      LEFT JOIN cied.patient cp ON cp.patient_pk = d.patient_pk
      LEFT JOIN vault.patient vp ON vp.patient_pseudo = cp.patient_pseudo
      LEFT JOIN vault.notification_review r ON r.notification_pk = nt.notification_pk
      CROSS JOIN LATERAL (SELECT cied.notification_is_open(nt.status, nt.notification_pk) AS aperta) o
     WHERE (NOT p_only_open OR o.aperta)
       AND (p_priority IS NULL OR nt.priority = p_priority)
     ORDER BY o.aperta DESC,
              CASE WHEN o.aperta THEN CASE nt.priority WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 3
                                                       WHEN 'LOW' THEN 4 ELSE 2 END END,
              CASE WHEN o.aperta THEN coalesce(nt.dtm, nt.update_dtm) END NULLS FIRST,
              coalesce(nt.update_dtm, nt.dtm) DESC NULLS LAST, nt.notification_pk
     LIMIT least(greatest(p_limit, 1), 1000);
    GET DIAGNOSTICS n = ROW_COUNT;
    PERFORM vault.log_access('notification_worklist', n);
END $$;

-- Notifiche di un paziente (scheda paziente)
CREATE OR REPLACE FUNCTION vault.patient_notifications(p_no bigint)
RETURNS TABLE (notification_pk bigint, device_pk bigint, priority text, status text,
               universal_code text, vendor_code text, description_short text, description_long text,
               dtm timestamptz, update_dtm timestamptz, is_open boolean,
               reviewed_by text, reviewed_at timestamptz, review_note text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
    RETURN QUERY
    SELECT nt.notification_pk, nt.device_pk, nt.priority, nt.status, nt.universal_code, nt.vendor_code,
           nt.description_short, nt.description_long, nt.dtm, nt.update_dtm,
           cied.notification_is_open(nt.status, nt.notification_pk),
           r.reviewed_by, r.reviewed_at, r.note
      FROM cied.notification nt
      JOIN cied.device d ON d.device_pk = nt.device_pk
      JOIN cied.patient cp ON cp.patient_pk = d.patient_pk
      JOIN vault.patient vp ON vp.patient_pseudo = cp.patient_pseudo
      LEFT JOIN vault.notification_review r ON r.notification_pk = nt.notification_pk
     WHERE vp.patient_no = p_no
     ORDER BY coalesce(nt.update_dtm, nt.dtm) DESC NULLS LAST;
    GET DIAGNOSTICS n = ROW_COUNT;
    PERFORM vault.log_access('patient_notifications', n, p_no);
END $$;

-- Segna una notifica come valutata (con nota facoltativa)
CREATE OR REPLACE FUNCTION vault.review_notification(p_notification_pk bigint, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF vault.current_app_user() IS NULL THEN
        RAISE EXCEPTION 'Utente della web app non indicato (cied.app_user)';
    END IF;
    INSERT INTO vault.notification_review (notification_pk, reviewed_by, note)
    VALUES (p_notification_pk, vault.current_app_user(), nullif(btrim(p_note), ''))
    ON CONFLICT (notification_pk) DO UPDATE
        SET reviewed_by = EXCLUDED.reviewed_by, reviewed_at = now(), note = EXCLUDED.note;
END $$;

-- Dispositivi senza scheda clinica, con il nome del paziente
CREATE OR REPLACE FUNCTION vault.pending_devices()
RETURNS TABLE (device_pk bigint, patient_no bigint, name_family text, name_given text,
               device_type text, model text, manufacturer text, first_session timestamptz,
               last_session timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
    RETURN QUERY
    SELECT d.device_pk, vp.patient_no, vp.name_family, vp.name_given, d.device_type, d.model, d.manufacturer,
           (SELECT min(s.session_dtm) FROM cied.session s WHERE s.device_pk = d.device_pk),
           (SELECT max(s.session_dtm) FROM cied.session s WHERE s.device_pk = d.device_pk)
      FROM cied.device d
      LEFT JOIN cied.patient cp ON cp.patient_pk = d.patient_pk
      LEFT JOIN vault.patient vp ON vp.patient_pseudo = cp.patient_pseudo
     WHERE NOT EXISTS (SELECT 1 FROM cied.implant i WHERE i.device_pk = d.device_pk)
     ORDER BY 8 DESC NULLS LAST;
    GET DIAGNOSTICS n = ROW_COUNT;
    PERFORM vault.log_access('pending_devices', n);
END $$;

-- Ultime trasmissioni ricevute, con il nome del paziente
CREATE OR REPLACE FUNCTION vault.recent_sessions(p_limit integer DEFAULT 100)
RETURNS TABLE (session_pk bigint, session_dtm timestamptz, received_at timestamptz, session_type text,
               patient_no bigint, name_family text, name_given text, device_type text, model text,
               observations bigint)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
    RETURN QUERY
    SELECT s.session_pk, s.session_dtm, e.received_at, s.session_type, vp.patient_no, vp.name_family,
           vp.name_given, d.device_type, d.model,
           (SELECT count(*) FROM cied.observation o WHERE o.session_pk = s.session_pk)
      FROM cied.session s
      JOIN cied.export e ON e.export_pk = s.export_pk
      JOIN cied.device d ON d.device_pk = s.device_pk
      LEFT JOIN cied.patient cp ON cp.patient_pk = d.patient_pk
      LEFT JOIN vault.patient vp ON vp.patient_pseudo = cp.patient_pseudo
     ORDER BY e.received_at DESC, s.session_dtm DESC
     LIMIT least(greatest(p_limit, 1), 1000);
    GET DIAGNOSTICS n = ROW_COUNT;
    PERFORM vault.log_access('recent_sessions', n);
END $$;

-- Ultimi pazienti consultati dall'utente collegato (dal registro degli accessi)
CREATE OR REPLACE FUNCTION vault.recently_viewed(p_limit integer DEFAULT 5)
RETURNS TABLE (patient_no bigint, name_family text, name_given text, last_access timestamptz)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT vp.patient_no, vp.name_family, vp.name_given, a.last_access
      FROM (SELECT l.patient_no, max(l.accessed_at) AS last_access
              FROM vault.access_log l
             WHERE l.app_user = vault.current_app_user() AND l.action = 'patient_record'
               AND l.patient_no IS NOT NULL AND l.rows_returned > 0
             GROUP BY l.patient_no) a
      JOIN vault.patient vp USING (patient_no)
     ORDER BY a.last_access DESC
     LIMIT least(greatest(p_limit, 1), 50)
$$;

-- Codice paziente -> patient_pk (nessun dato anagrafico)
CREATE OR REPLACE FUNCTION vault.patient_pks(p_nos bigint[])
RETURNS TABLE (patient_no bigint, patient_pk bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT vp.patient_no, cp.patient_pk
      FROM vault.patient vp JOIN cied.patient cp ON cp.patient_pseudo = vp.patient_pseudo
     WHERE vp.patient_no = ANY (p_nos)
$$;

-- Dispositivi di un paziente (solo chiavi tecniche, nessun dato anagrafico)
CREATE OR REPLACE FUNCTION vault.patient_device_pks(p_no bigint) RETURNS bigint[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT coalesce(array_agg(d.device_pk ORDER BY d.device_pk), '{}')
      FROM vault.device_identity di JOIN cied.device d ON d.device_pseudo = di.device_pseudo
     WHERE di.patient_no = p_no
$$;

-- Numero di notifiche da valutare, per il menu (nessun dato anagrafico)
CREATE OR REPLACE FUNCTION vault.open_notification_count() RETURNS TABLE (total bigint, high bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT count(*), count(*) FILTER (WHERE priority = 'HIGH')
      FROM cied.notification WHERE cied.notification_is_open(status, notification_pk)
$$;

-- Accessi registrati per un paziente (per il riquadro "accesso registrato")
CREATE OR REPLACE FUNCTION vault.last_access(p_no bigint)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT max(accessed_at) FROM vault.access_log
     WHERE patient_no = p_no AND app_user = vault.current_app_user()
$$;

-- ---------------------------------------------------------------------
-- Permessi
-- ---------------------------------------------------------------------
REVOKE ALL ON SCHEMA webapp FROM PUBLIC;
GRANT USAGE ON SCHEMA webapp TO cied_analyst;
GRANT SELECT, INSERT, UPDATE, DELETE ON webapp.saved_cohort TO cied_analyst;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA webapp TO cied_analyst;

-- tabelle e viste di cied create dopo schema.sql
GRANT SELECT ON ALL TABLES IN SCHEMA cied TO cied_analyst, cied_clinician;

DO $$
DECLARE f text;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'vault.patient_record(bigint)', 'vault.device_card(bigint)',
        'vault.notification_worklist(boolean, text, integer)', 'vault.patient_notifications(bigint)',
        'vault.review_notification(bigint, text)', 'vault.pending_devices()',
        'vault.recent_sessions(integer)', 'vault.recently_viewed(integer)',
        'vault.patient_pks(bigint[])', 'vault.last_access(bigint)', 'vault.patient_device_pks(bigint)',
        'vault.open_notification_count()', 'vault.log_access(text, integer, bigint)']
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO cied_clinician', f);
    END LOOP;
END $$;
