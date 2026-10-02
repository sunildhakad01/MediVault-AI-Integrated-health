-- Phase 2 · row-level security (brief §3.4, §6 Phase 2.4) — defence in depth beneath
-- the Phase 4 policy engine. The API sets, per request transaction (SET LOCAL via
-- platform/db/rls.ts):
--   app.hospital_id            the actor's active hospital (tenant)
--   app.patient_id             the actor's own patient id (patients only)
--   app.authorized_patient_id  a patient the policy engine authorised (consent / break-glass)
--   app.bypass = 'on'          maintenance jobs and migrations only — never reachable from HTTP
-- With no context set, protected tables return no rows. RLS is FORCEd, so the
-- table owner is subject to it as well; superusers are not (runtime never uses one).
--
-- rollback: for each table: DROP POLICY "tenant_isolation" ON <t>; ALTER TABLE <t>
--   NO FORCE ROW LEVEL SECURITY; ALTER TABLE <t> DISABLE ROW LEVEL SECURITY;
--   DROP FUNCTION mv_ctx(text), mv_bypass().

CREATE OR REPLACE FUNCTION mv_ctx(name text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.' || name, true), '') $$;

CREATE OR REPLACE FUNCTION mv_bypass() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.bypass', true), '') = 'on' $$;

ALTER FUNCTION mv_ctx(text) OWNER TO mv_owner;
ALTER FUNCTION mv_bypass() OWNER TO mv_owner;
GRANT EXECUTE ON FUNCTION mv_ctx(text), mv_bypass() TO mv_app, mv_audit_sealer;

DO $$
DECLARE t text;
BEGIN
  -- Hospital-scoped tables that also reference a patient: tenant OR the patient themself.
  FOREACH t IN ARRAY ARRAY['appointments','prescriptions','lab_orders','lab_reports','consultation_notes',
                           'invoices','ratings','bed_admissions','clinical_records','break_glass_sessions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "tenant_isolation" ON %I
      USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id') OR "patientId" = mv_ctx('patient_id'))
      WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id') OR "patientId" = mv_ctx('patient_id'))$p$, t);
  END LOOP;

  -- Hospital-only tables.
  FOREACH t IN ARRAY ARRAY['invoice_payments','invoice_sequences','insurance_claims','pharmacy_items','wards','beds',
                           'hospital_departments','doctor_invites','hospital_staff','clinical_record_versions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "tenant_isolation" ON %I
      USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))
      WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))$p$, t);
  END LOOP;

  -- Patient-owned tables: the patient, or a patient the policy engine authorised.
  FOREACH t IN ARRAY ARRAY['medical_records','consents','consent_grants','consent_events','medication_reminders'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY "tenant_isolation" ON %I
      USING (mv_bypass() OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))
      WITH CHECK (mv_bypass() OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))$p$, t);
  END LOOP;
END $$;

-- Files belong to a hospital and/or a patient.
ALTER TABLE "file_objects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "file_objects" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "file_objects"
  USING (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id')
         OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'))
  WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id')
         OR "patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'));

ALTER TABLE "file_chunks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "file_chunks" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "file_chunks"
  USING (mv_bypass() OR EXISTS (SELECT 1 FROM "file_objects" f WHERE f."id" = "fileId"))
  WITH CHECK (mv_bypass() OR EXISTS (SELECT 1 FROM "file_objects" f WHERE f."id" = "fileId"));

-- Audit tables: anyone may append; reads are limited to the acting hospital, the
-- patient ("who accessed my record"), or maintenance (sealer, verification).
DO $$
DECLARE t text; hosp text;
BEGIN
  FOREACH t IN ARRAY ARRAY['access_audit','admin_audit','ai_audit'] LOOP
    hosp := CASE WHEN t = 'ai_audit' THEN 'hospitalId' ELSE 'actingHospitalId' END;
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY "audit_append" ON %I FOR INSERT WITH CHECK (true)', t);
    EXECUTE format('CREATE POLICY "audit_seal" ON %I FOR UPDATE USING (mv_bypass()) WITH CHECK (mv_bypass())', t);
    IF t = 'admin_audit' THEN
      EXECUTE format($p$CREATE POLICY "audit_read" ON %I FOR SELECT
        USING (mv_bypass() OR %I = mv_ctx('hospital_id'))$p$, t, hosp);
    ELSE
      EXECUTE format($p$CREATE POLICY "audit_read" ON %I FOR SELECT
        USING (mv_bypass() OR %I = mv_ctx('hospital_id') OR "patientId" = mv_ctx('patient_id'))$p$, t, hosp);
    END IF;
  END LOOP;
END $$;
