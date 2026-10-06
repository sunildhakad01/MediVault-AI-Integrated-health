-- Phase 9.3: what the signing transaction needs from mv_app, and RLS refinements for the
-- clinical core.
-- rollback: REVOKE UPDATE ("sealed") ON "clinical_record_versions" FROM mv_app;
--           DROP POLICY "patient_read" ON "clinical_record_versions";
--           DROP POLICY "authorized_read" ON "clinical_records";
--           (and restore the clinical-core WITH CHECK clauses from 20261010000001)

-- Sealing a version is the only update mv_app may make to it; the trigger
-- (mv_record_version_guard) still refuses everything but unsealed → sealed.
GRANT UPDATE ("sealed") ON "clinical_record_versions" TO mv_app;

-- Signed records are readable by the patient and by a clinician the policy engine has
-- authorised for this patient (consent / break-glass), as their content rows already are.
CREATE POLICY "authorized_read" ON "clinical_records" FOR SELECT
  USING ("patientId" = mv_ctx('patient_id') OR "patientId" = mv_ctx('authorized_patient_id'));
CREATE POLICY "patient_read" ON "clinical_record_versions" FOR SELECT
  USING (EXISTS (SELECT 1 FROM clinical_records r WHERE r."id" = "recordId"
                 AND (r."patientId" = mv_ctx('patient_id') OR r."patientId" = mv_ctx('authorized_patient_id'))));

-- Clinical rows are written only into the actor's own hospital. Reading stays open to the
-- patient and to an authorised clinician; writing does not follow consent across tenants.
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['encounters', 'encounter_sections', 'diagnoses', 'clinical_observations', 'patient_allergies', 'allergy_reviews', 'external_medications', 'follow_ups'] LOOP
    EXECUTE format($p$ALTER POLICY "tenant_isolation" ON %I
      WITH CHECK (mv_bypass() OR "hospitalId" = mv_ctx('hospital_id'))$p$, t);
  END LOOP;
END $do$;
