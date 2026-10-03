-- Phase 4 · narrow lookups the policy engine and cross-tenant reports need
-- before / outside a tenant context (owned by mv_definer; no app.bypass).
--
--   mv_consent_lookup      newest valid grant covering (patient, grantee, category, purpose)
--   mv_active_break_glass  open break-glass session of an actor for a patient at a hospital
--   mv_patient_at_hospital whether a patient has any care relationship with a hospital
--   mv_platform_counts     platform-wide appointment counts (no patient data)
--   mv_platform_revenue    paid-invoice totals by hospital / doctor / day (no patient data)
--   mv_hospital_consent_counts  active / revoked grants held by a hospital's clinicians
--
-- rollback: DROP FUNCTION each of the above; REVOKE the column grants below from mv_definer.

GRANT SELECT ("categories", "purpose", "validFrom", "validUntil", "revokedAt", "grantedAt") ON "consent_grants" TO mv_definer;
GRANT SELECT ("startedAt", "expiresAt", "endedAt") ON "break_glass_sessions" TO mv_definer;
GRANT SELECT ("status", "totalPaise", "paidAt", "createdAt") ON "invoices" TO mv_definer;
GRANT SELECT ("userId", "hospitalId", "status", "role") ON "hospital_memberships" TO mv_definer;

CREATE OR REPLACE FUNCTION mv_consent_lookup(patient text, grantee_user text, grantee_hospital text,
                                             category "ConsentCategory", purposes "ConsentPurpose"[])
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT g."id" FROM consent_grants g
  WHERE g."patientId" = patient
    AND g."revokedAt" IS NULL
    AND g."validFrom" <= now() AND (g."validUntil" IS NULL OR g."validUntil" > now())
    AND category = ANY (g."categories")
    AND g."purpose" = ANY (purposes)
    AND (g."granteeUserId" = grantee_user OR (grantee_hospital IS NOT NULL AND g."granteeHospitalId" = grantee_hospital))
  ORDER BY g."grantedAt" DESC
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION mv_active_break_glass(actor text, patient text, hospital text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT b."id" FROM break_glass_sessions b
  WHERE b."actorUserId" = actor AND b."patientId" = patient AND b."hospitalId" = hospital
    AND b."endedAt" IS NULL AND b."expiresAt" > now()
  ORDER BY b."startedAt" DESC
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION mv_patient_at_hospital(patient text, hospital text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM appointments a WHERE a."patientId" = patient AND a."hospitalId" = hospital)
      OR EXISTS (SELECT 1 FROM bed_admissions b WHERE b."patientId" = patient AND b."hospitalId" = hospital)
      OR EXISTS (SELECT 1 FROM invoices i WHERE i."patientId" = patient AND i."hospitalId" = hospital)
$$;

CREATE OR REPLACE FUNCTION mv_platform_counts()
RETURNS TABLE (appointments bigint, appointments_upcoming bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*), count(*) FILTER (WHERE a."startsAt" >= now() AND a."status" IN ('scheduled', 'confirmed'))
  FROM appointments a
$$;

CREATE OR REPLACE FUNCTION mv_platform_revenue(from_ts timestamptz, to_ts timestamptz)
RETURNS TABLE (hospital_id text, doctor_id text, day date, paid_paise bigint, invoices bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i."hospitalId", i."doctorId", (i."paidAt" AT TIME ZONE 'Asia/Kolkata')::date,
         sum(i."totalPaise")::bigint, count(*)
  FROM invoices i
  WHERE i."status" = 'paid' AND i."paidAt" IS NOT NULL
    AND (from_ts IS NULL OR i."paidAt" >= from_ts) AND (to_ts IS NULL OR i."paidAt" <= to_ts)
  GROUP BY 1, 2, 3
$$;

CREATE OR REPLACE FUNCTION mv_hospital_consent_counts(hospital text)
RETURNS TABLE (active bigint, revoked bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*) FILTER (WHERE g."revokedAt" IS NULL AND (g."validUntil" IS NULL OR g."validUntil" > now())),
         count(*) FILTER (WHERE g."revokedAt" IS NOT NULL)
  FROM consent_grants g
  WHERE g."granteeHospitalId" = hospital
     OR g."granteeUserId" IN (SELECT m."userId" FROM hospital_memberships m
                              WHERE m."hospitalId" = hospital AND m."status" = 'ACTIVE')
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'mv_consent_lookup(text, text, text, "ConsentCategory", "ConsentPurpose"[])',
    'mv_active_break_glass(text, text, text)',
    'mv_patient_at_hospital(text, text)',
    'mv_platform_counts()',
    'mv_platform_revenue(timestamptz, timestamptz)',
    'mv_hospital_consent_counts(text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO mv_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO mv_app', f);
  END LOOP;
END $$;
