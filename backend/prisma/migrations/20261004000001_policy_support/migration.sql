-- Phase 4 · policy-engine support (brief §3.4, §3.7, §6 Phase 4).
--
-- 1. Doctor.professionType (§3.7). canPrescribeMedicines is DERIVED from it
--    (MEDICAL_PRACTITIONER, DENTAL_SURGEON) and never client-settable.
--    Backfill from the recorded degree using the qualification each regulator
--    registers (NMC: MBBS/MD/MS/DNB/DM/MCh; DCI: BDS/MDS; RCI: M.Phil. Clinical
--    Psychology; physiotherapy MPT/BPT; nutrition/dietetics M.Sc.). Anything
--    else stays NULL (cannot prescribe) and is listed in data_quality_issues for
--    the hospital admin to set.
-- 2. Legacy `consents` (doctor-level, route-level) → `consent_grants` +
--    `consent_events` (record-level categories, purpose, window). The legacy
--    table is kept read-only for history; nothing writes to it any more.
-- 3. Role `mv_definer` (NOLOGIN) owning SECURITY DEFINER functions the API may
--    call before it knows the tenant: they return routing metadata or public
--    data only, never clinical content, and never set app.bypass.
--
-- rollback: DROP FUNCTION mv_resolve(text, text), mv_booked_slots(text, timestamptz, timestamptz),
--   mv_public_reviews(text, int); DROP POLICY "definer_read" ON each table below;
--   DROP ROLE mv_definer; DELETE FROM consent_events/consent_grants WHERE created by this
--   migration (grantedBy LIKE 'legacy:%'); ALTER TABLE doctors DROP COLUMN "professionType";
--   DROP TYPE "ProfessionType".

-- ── 1. professions ───────────────────────────────────────────────────────────
CREATE TYPE "ProfessionType" AS ENUM (
  'MEDICAL_PRACTITIONER', 'DENTAL_SURGEON', 'CLINICAL_PSYCHOLOGIST', 'COUNSELLOR', 'DIETITIAN', 'PHYSIOTHERAPIST'
);
ALTER TABLE "doctors" ADD COLUMN "professionType" "ProfessionType";

UPDATE "doctors" SET "professionType" = (CASE
    WHEN "degree" ~* '\m(BDS|MDS)\M' THEN 'DENTAL_SURGEON'
    WHEN "degree" ~* '\m(MBBS|MD|MS|DNB|DM|MCH)\M' THEN 'MEDICAL_PRACTITIONER'
    WHEN "degree" ~* 'clinical psychology' THEN 'CLINICAL_PSYCHOLOGIST'
    WHEN "degree" ~* '\m(MPT|BPT)\M' THEN 'PHYSIOTHERAPIST'
    WHEN "degree" ~* '(nutrition|dietetic)' THEN 'DIETITIAN'
  END)::"ProfessionType";

INSERT INTO "data_quality_issues" ("migration", "tableName", "rowId", "columnName", "originalValue", "issue")
SELECT '20261004000001_policy_support', 'doctors', "id", 'degree', "degree",
       'professionType could not be derived from the degree; set it explicitly (prescribing is disabled until then)'
FROM "doctors" WHERE "professionType" IS NULL;

-- ── 2. consent data migration ────────────────────────────────────────────────
-- grantedTo held a doctor id (or, for hospital admins, a user id).
CREATE TEMP TABLE legacy_consent_map ON COMMIT DROP AS
SELECT c."id" AS legacy_id, c."patientId", c."grantedAt", c."expiresAt", c."status", c."revokedAt",
       COALESCE(d."userId", u."userId") AS grantee_user_id,
       COALESCE(p."userId", 'legacy:unknown-patient-user') AS patient_user_id
FROM "consents" c
LEFT JOIN "doctors" d ON d."id" = c."grantedTo"
LEFT JOIN "users" u ON u."userId" = c."grantedTo"
JOIN "patients" p ON p."id" = c."patientId"
WHERE c."deletedAt" IS NULL;

INSERT INTO "data_quality_issues" ("migration", "tableName", "rowId", "columnName", "originalValue", "issue")
SELECT '20261004000001_policy_support', 'consents', legacy_id, 'grantedTo', NULL,
       'legacy consent grantee is neither a doctor with an account nor a user; not migrated'
FROM legacy_consent_map WHERE grantee_user_id IS NULL;

CREATE TEMP TABLE legacy_consent_new ON COMMIT DROP AS
SELECT m.*, mv_uuidv7() AS grant_id FROM legacy_consent_map m WHERE grantee_user_id IS NOT NULL;

INSERT INTO "consent_grants" ("id", "patientId", "granteeUserId", "categories", "purpose", "validFrom", "validUntil",
                              "grantedBy", "grantedAt", "revokedAt", "revokedBy", "revokeReason")
SELECT grant_id, "patientId", grantee_user_id,
       ARRAY['DEMOGRAPHICS','ENCOUNTERS','DIAGNOSES','PRESCRIPTIONS','LAB','IMAGING','DOCUMENTS','CLINICAL_PHOTOS',
             'NUTRITION','DERMATOLOGY','DENTAL','PHYSIOTHERAPY','PSYCHOLOGY_SUMMARY','BILLING']::"ConsentCategory"[],
       'TREATMENT', "grantedAt",
       CASE WHEN "expiresAt" IS NOT NULL AND "expiresAt" > "grantedAt" THEN "expiresAt" END,
       patient_user_id, "grantedAt",
       CASE WHEN "status" = 'revoked' THEN COALESCE("revokedAt", "grantedAt") END,
       CASE WHEN "status" = 'revoked' THEN patient_user_id END,
       CASE WHEN "status" = 'revoked' THEN 'revoked before migration to consent grants' END
FROM legacy_consent_new;

INSERT INTO "consent_events" ("grantId", "patientId", "type", "actorUserId", "details", "occurredAt")
SELECT grant_id, "patientId", 'GRANTED', patient_user_id, jsonb_build_object('migratedFrom', legacy_id), "grantedAt"
FROM legacy_consent_new;
INSERT INTO "consent_events" ("grantId", "patientId", "type", "actorUserId", "details", "occurredAt")
SELECT grant_id, "patientId", 'REVOKED', patient_user_id, jsonb_build_object('migratedFrom', legacy_id),
       COALESCE("revokedAt", "grantedAt")
FROM legacy_consent_new WHERE "status" = 'revoked';

COMMENT ON TABLE "consents" IS 'DEPRECATED 2026-10-04: read-only history; consent_grants is authoritative';

-- ── 3. definer role and functions ────────────────────────────────────────────
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mv_definer') THEN
    CREATE ROLE mv_definer NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO mv_definer;

-- Routing columns only (no clinical content).
GRANT SELECT ("id", "hospitalId", "patientId", "doctorId", "startsAt", "endsAt", "status") ON "appointments" TO mv_definer;
GRANT SELECT ("id", "hospitalId", "patientId", "doctorId") ON "prescriptions", "consultation_notes", "invoices", "lab_orders" TO mv_definer;
GRANT SELECT ("id", "hospitalId", "patientId", "labOrderId") ON "lab_reports" TO mv_definer;
GRANT SELECT ("id", "hospitalId", "patientId") ON "bed_admissions", "clinical_records" TO mv_definer;
GRANT SELECT ("id", "patientId") ON "medical_records", "medication_reminders" TO mv_definer;
GRANT SELECT ("id", "hospitalId", "patientId", "doctorId", "stars", "review", "createdAt") ON "ratings" TO mv_definer;
GRANT SELECT ("id", "hospitalId", "patientId", "actorUserId") ON "break_glass_sessions" TO mv_definer;
GRANT SELECT ("id", "patientId", "granteeUserId", "granteeHospitalId") ON "consent_grants" TO mv_definer;
GRANT SELECT ("id", "hospitalId") ON "beds", "wards", "pharmacy_items", "insurance_claims", "hospital_departments",
  "doctor_invites", "hospital_staff" TO mv_definer;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['appointments','prescriptions','consultation_notes','invoices','lab_orders','lab_reports',
                           'bed_admissions','clinical_records','medical_records','medication_reminders','ratings',
                           'break_glass_sessions','consent_grants','beds','wards','pharmacy_items','insurance_claims',
                           'hospital_departments','doctor_invites','hospital_staff'] LOOP
    EXECUTE format('CREATE POLICY "definer_read" ON %I FOR SELECT TO mv_definer USING (true)', t);
  END LOOP;
END $$;

-- Who owns a resource: (hospital, patient, doctor, extra). One row or none.
CREATE OR REPLACE FUNCTION mv_resolve(kind text, rid text)
RETURNS TABLE (hospital_id text, patient_id text, doctor_id text, extra text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  CASE kind
    WHEN 'appointment' THEN RETURN QUERY SELECT a."hospitalId", a."patientId", a."doctorId", a."status"::text FROM appointments a WHERE a."id" = rid;
    WHEN 'prescription' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM prescriptions r WHERE r."id" = rid;
    WHEN 'consultation_note' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM consultation_notes r WHERE r."id" = rid;
    WHEN 'invoice' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM invoices r WHERE r."id" = rid;
    WHEN 'lab_order' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM lab_orders r WHERE r."id" = rid;
    WHEN 'lab_report' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."labOrderId" FROM lab_reports r WHERE r."id" = rid;
    WHEN 'bed_admission' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, NULL::text FROM bed_admissions r WHERE r."id" = rid;
    WHEN 'medical_record' THEN RETURN QUERY SELECT NULL::text, r."patientId", NULL::text, NULL::text FROM medical_records r WHERE r."id" = rid;
    WHEN 'medication_reminder' THEN RETURN QUERY SELECT NULL::text, r."patientId", NULL::text, NULL::text FROM medication_reminders r WHERE r."id" = rid;
    WHEN 'rating' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", r."doctorId", NULL::text FROM ratings r WHERE r."id" = rid;
    WHEN 'break_glass' THEN RETURN QUERY SELECT r."hospitalId", r."patientId", NULL::text, r."actorUserId" FROM break_glass_sessions r WHERE r."id"::text = rid;
    WHEN 'consent_grant' THEN RETURN QUERY SELECT r."granteeHospitalId", r."patientId", NULL::text, r."granteeUserId" FROM consent_grants r WHERE r."id"::text = rid;
    WHEN 'bed' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM beds r WHERE r."id" = rid;
    WHEN 'ward' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM wards r WHERE r."id" = rid;
    WHEN 'pharmacy_item' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM pharmacy_items r WHERE r."id" = rid;
    WHEN 'insurance_claim' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM insurance_claims r WHERE r."id" = rid;
    WHEN 'department' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM hospital_departments r WHERE r."id" = rid;
    WHEN 'doctor_invite' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM doctor_invites r WHERE r."id" = rid;
    WHEN 'staff' THEN RETURN QUERY SELECT r."hospitalId", NULL::text, NULL::text, NULL::text FROM hospital_staff r WHERE r."id" = rid;
    ELSE RAISE EXCEPTION 'mv_resolve: unknown kind %', kind;
  END CASE;
END $$;

-- Booked appointment windows of one doctor (no patient data) for slot listings.
CREATE OR REPLACE FUNCTION mv_booked_slots(doctor text, from_ts timestamptz, to_ts timestamptz)
RETURNS TABLE (starts_at timestamptz, ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT a."startsAt", a."endsAt" FROM appointments a
  WHERE a."doctorId" = doctor AND a."startsAt" < to_ts AND a."endsAt" > from_ts
    AND a."status" NOT IN ('cancelled', 'no_show')
$$;

-- Public review text for a doctor's page (never the patient's identity).
CREATE OR REPLACE FUNCTION mv_public_reviews(doctor text, lim int)
RETURNS TABLE (stars int, review text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r."stars", r."review", r."createdAt" FROM ratings r
  WHERE r."doctorId" = doctor ORDER BY r."createdAt" DESC LIMIT LEAST(GREATEST(lim, 1), 50)
$$;

ALTER FUNCTION mv_resolve(text, text) OWNER TO mv_definer;
ALTER FUNCTION mv_booked_slots(text, timestamptz, timestamptz) OWNER TO mv_definer;
ALTER FUNCTION mv_public_reviews(text, int) OWNER TO mv_definer;
REVOKE ALL ON FUNCTION mv_resolve(text, text), mv_booked_slots(text, timestamptz, timestamptz),
  mv_public_reviews(text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mv_resolve(text, text), mv_booked_slots(text, timestamptz, timestamptz),
  mv_public_reviews(text, int) TO mv_app;
