// Phase 9.2 gate: the clinical core's database guarantees (brief §7.0.1/§7.0.2), proven
// against a real PostgreSQL 17 built from the migrations, connected as mv_app under RLS.
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { startTestDb, seedTwoTenants, type TestDb } from './helpers/db.ts';

let db: TestDb;
let fx: Awaited<ReturnType<typeof seedTwoTenants>>;

beforeAll(async () => {
  db = await startTestDb();
  fx = await seedTwoTenants(db.su);
});
afterAll(async () => db?.stop());

const pgError = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return String((e as Error).message);
  }
};

const encounterIn = (side: 'A' | 'B') => {
  const t = side === 'A' ? fx.inA : fx.inB;
  return db.su.encounter.create({
    data: {
      hospitalId: side === 'A' ? fx.a.id : fx.b.id,
      patientId: t.patient.id,
      clinicianId: t.doctor.id,
      workspace: 'GENERAL',
      type: 'NEW',
      formDefinitionId: 'general.encounter',
      formDefinitionVersion: 1,
      createdBy: 'test',
    },
  });
};

/** The signing transaction's shape: record, unsealed version, content, seal. */
async function signWithDiagnosis(encounterId: string) {
  const rec = await db.su.clinicalRecord.create({
    data: {
      hospitalId: fx.a.id,
      patientId: fx.inA.patient.id,
      workspace: 'GENERAL',
      kind: 'encounter',
      createdBy: 'test',
    },
  });
  const v = await db.su.clinicalRecordVersion.create({
    data: {
      recordId: rec.id,
      hospitalId: fx.a.id,
      versionNo: 1,
      contentHash: 'a'.repeat(64),
      signedBy: 'test',
      signatureMethod: 'STEP_UP_REAUTH_V1',
      sealed: false,
    },
  });
  const dx = await db.su.diagnosis.create({
    data: {
      recordVersionId: v.id,
      encounterId,
      hospitalId: fx.a.id,
      patientId: fx.inA.patient.id,
      rank: 'PRIMARY',
      display: 'Synthetic diagnosis',
      uncodedReason: 'synthetic test row',
    },
  });
  await db.su.clinicalRecordVersion.update({ where: { id: v.id }, data: { sealed: true } });
  return { rec, v, dx };
}

describe('signed versions are sealed (§7.0.2)', () => {
  test('content is written into an unsealed version, then nothing tied to it can change', async () => {
    const enc = await encounterIn('A');
    const { v, dx } = await signWithDiagnosis(enc.id);

    expect(
      await pgError(db.su.clinicalRecordVersion.update({ where: { id: v.id }, data: { contentHash: 'b'.repeat(64) } })),
    ).toMatch(/immutable/i);
    expect(await pgError(db.su.clinicalRecordVersion.update({ where: { id: v.id }, data: { sealed: false } }))).toMatch(
      /immutable/i,
    );
    expect(await pgError(db.su.clinicalRecordVersion.delete({ where: { id: v.id } }))).toMatch(/never deleted/i);

    expect(await pgError(db.su.diagnosis.update({ where: { id: dx.id }, data: { display: 'changed' } }))).toMatch(
      /immutable/i,
    );
    expect(await pgError(db.su.diagnosis.delete({ where: { id: dx.id } }))).toMatch(/never deleted/i);
    expect(
      await pgError(
        db.su.encounterSection.create({
          data: {
            recordVersionId: v.id,
            encounterId: enc.id,
            hospitalId: fx.a.id,
            patientId: fx.inA.patient.id,
            sectionKey: 'plan',
            schemaVersion: 1,
            content: { text: 'late addition' },
          },
        }),
      ),
    ).toMatch(/signed: content cannot be added/i);
    expect(
      await pgError(
        db.su.clinicalObservation.create({
          data: {
            hospitalId: fx.a.id,
            patientId: fx.inA.patient.id,
            recordVersionId: v.id,
            codeSystem: 'LOCAL',
            code: 'weight',
            display: 'Weight',
            valueNumeric: 60,
            unit: 'kg',
            effectiveAt: new Date(),
            provenance: 'P6_AUTHORED',
            enteredBy: 'test',
          },
        }),
      ),
    ).toMatch(/signed: content cannot be added/i);
  });

  test('a version is sealed by default, and an unsealed one can only be sealed', async () => {
    const rec = await db.su.clinicalRecord.create({
      data: {
        hospitalId: fx.a.id,
        patientId: fx.inA.patient.id,
        workspace: 'GENERAL',
        kind: 'encounter',
        createdBy: 'test',
      },
    });
    const sealedByDefault = await db.su.clinicalRecordVersion.create({
      data: {
        recordId: rec.id,
        hospitalId: fx.a.id,
        versionNo: 1,
        contentHash: 'c'.repeat(64),
        signedBy: 'test',
        signatureMethod: 'STEP_UP_REAUTH_V1',
      },
    });
    expect(sealedByDefault.sealed).toBe(true);

    const rec2 = await db.su.clinicalRecord.create({
      data: {
        hospitalId: fx.a.id,
        patientId: fx.inA.patient.id,
        workspace: 'GENERAL',
        kind: 'encounter',
        createdBy: 'test',
      },
    });
    const open = await db.su.clinicalRecordVersion.create({
      data: {
        recordId: rec2.id,
        hospitalId: fx.a.id,
        versionNo: 1,
        contentHash: 'd'.repeat(64),
        signedBy: 'test',
        signatureMethod: 'STEP_UP_REAUTH_V1',
        sealed: false,
      },
    });
    expect(
      await pgError(
        db.su.clinicalRecordVersion.update({ where: { id: open.id }, data: { contentHash: 'e'.repeat(64) } }),
      ),
    ).toMatch(/can only be sealed/i);
    expect(
      await pgError(
        db.su.clinicalRecordVersion.update({
          where: { id: open.id },
          data: { contentHash: 'e'.repeat(64), sealed: true },
        }),
      ),
    ).toMatch(/can only be sealed/i);
    await expect(
      db.su.clinicalRecordVersion.update({ where: { id: open.id }, data: { sealed: true } }),
    ).resolves.toMatchObject({ sealed: true });
  });

  test('an encounter is SIGNED exactly when its signature fields are set', async () => {
    const enc = await encounterIn('A');
    expect(await pgError(db.su.encounter.update({ where: { id: enc.id }, data: { status: 'SIGNED' } }))).toMatch(
      /signed_chk|check constraint/i,
    );
    expect(await pgError(db.su.encounter.update({ where: { id: enc.id }, data: { signedAt: new Date() } }))).toMatch(
      /signed_chk|check constraint/i,
    );
  });
});

describe('structured clinical rows', () => {
  test('a diagnosis is coded or says why not', async () => {
    const enc = await encounterIn('A');
    const rec = await db.su.clinicalRecord.create({
      data: {
        hospitalId: fx.a.id,
        patientId: fx.inA.patient.id,
        workspace: 'GENERAL',
        kind: 'encounter',
        createdBy: 'test',
      },
    });
    const v = await db.su.clinicalRecordVersion.create({
      data: {
        recordId: rec.id,
        hospitalId: fx.a.id,
        versionNo: 1,
        contentHash: 'f'.repeat(64),
        signedBy: 'test',
        signatureMethod: 'STEP_UP_REAUTH_V1',
        sealed: false,
      },
    });
    expect(
      await pgError(
        db.su.diagnosis.create({
          data: {
            recordVersionId: v.id,
            encounterId: enc.id,
            hospitalId: fx.a.id,
            patientId: fx.inA.patient.id,
            rank: 'PRIMARY',
            display: 'Uncoded',
          },
        }),
      ),
    ).toMatch(/coded_chk|check constraint/i);
  });

  test('an inactivated allergy records who, when and why', async () => {
    const al = await db.su.patientAllergy.create({
      data: {
        patientId: fx.inA.patient.id,
        hospitalId: fx.a.id,
        substanceText: 'Synthetic substance',
        recordedBy: 'test',
      },
    });
    expect(await pgError(db.su.patientAllergy.update({ where: { id: al.id }, data: { active: false } }))).toMatch(
      /inactive_chk|check constraint/i,
    );
    await expect(
      db.su.patientAllergy.update({
        where: { id: al.id },
        data: {
          active: false,
          inactivatedBy: 'test',
          inactivatedAt: new Date(),
          inactivatedReason: 'entered in error',
        },
      }),
    ).resolves.toMatchObject({ active: false });
  });

  test('allergy reviews and prescription overrides are append-only; an override needs a real reason', async () => {
    const review = await db.su.allergyReview.create({
      data: { patientId: fx.inA.patient.id, hospitalId: fx.a.id, outcome: 'NO_KNOWN_ALLERGIES', reviewedBy: 'test' },
    });
    expect(
      await pgError(db.su.allergyReview.update({ where: { id: review.id }, data: { outcome: 'KNOWN_ALLERGIES' } })),
    ).toMatch(/append-only/i);
    expect(await pgError(db.su.allergyReview.delete({ where: { id: review.id } }))).toMatch(/append-only/i);

    const rx = await db.su.prescription.create({
      data: { patientId: fx.inA.patient.id, doctorId: fx.inA.doctor.id, hospitalId: fx.a.id },
    });
    const base = {
      prescriptionId: rx.id,
      gate: 'DUPLICATE' as const,
      rule: 'same-ingredient',
      severity: 'moderate',
      message: 'Synthetic',
      actorUserId: 'test',
    };
    expect(await pgError(db.su.prescriptionOverride.create({ data: { ...base, reason: '   too short    ' } }))).toMatch(
      /reason_chk|check constraint/i,
    );
    const ov = await db.su.prescriptionOverride.create({
      data: { ...base, reason: 'Intentional overlap while tapering' },
    });
    expect(
      await pgError(
        db.su.prescriptionOverride.update({ where: { id: ov.id }, data: { reason: 'Something else entirely here' } }),
      ),
    ).toMatch(/append-only/i);
    expect(await pgError(db.su.prescriptionOverride.delete({ where: { id: ov.id } }))).toMatch(/append-only/i);
  });

  test('existing prescriptions are ISSUED with an issue time (backfill default)', async () => {
    const rx = await db.su.prescription.create({
      data: { patientId: fx.inA.patient.id, doctorId: fx.inA.doctor.id, hospitalId: fx.a.id },
    });
    expect(rx.status).toBe('ISSUED');
  });
});

describe('row-level security on the clinical core (mv_app)', () => {
  test("hospital B never sees hospital A's encounters or allergies; the patient sees their own", async () => {
    const enc = await encounterIn('A');
    await db.su.patientAllergy.create({
      data: {
        patientId: fx.inA.patient.id,
        hospitalId: fx.a.id,
        substanceText: 'Synthetic RLS substance',
        recordedBy: 'test',
      },
    });
    expect(await db.app.encounter.count()).toBe(0);
    await db.app.$withContext({ hospitalId: fx.b.id }, async (tx) => {
      expect(await tx.encounter.findUnique({ where: { id: enc.id } })).toBeNull();
      expect(await tx.patientAllergy.count({ where: { patientId: fx.inA.patient.id } })).toBe(0);
      expect(await tx.diagnosis.count()).toBe(0);
    });
    await db.app.$withContext({ hospitalId: fx.a.id }, async (tx) => {
      expect(await tx.encounter.findUnique({ where: { id: enc.id } })).not.toBeNull();
    });
    await db.app.$withContext({ patientId: fx.inA.patient.id }, async (tx) => {
      expect(await tx.encounter.findUnique({ where: { id: enc.id } })).not.toBeNull();
    });
    await db.app.$withContext({ patientId: fx.inB.patient.id }, async (tx) => {
      expect(await tx.encounter.findUnique({ where: { id: enc.id } })).toBeNull();
    });
  });

  test('hospital B cannot write an encounter into hospital A — not even with consent for the patient', async () => {
    const err = await pgError(
      db.app.$withContext({ hospitalId: fx.b.id, authorizedPatientId: fx.inA.patient.id }, (tx) =>
        tx.encounter.create({
          data: {
            hospitalId: fx.a.id,
            patientId: fx.inA.patient.id,
            clinicianId: fx.inA.doctor.id,
            workspace: 'GENERAL',
            type: 'NEW',
            formDefinitionId: 'general.encounter',
            formDefinitionVersion: 1,
            createdBy: 'test',
          },
        }),
      ),
    );
    expect(err).toMatch(/row-level security|policy/i);
  });

  test('prescription items are visible and writable only through their prescription', async () => {
    const rx = await db.su.prescription.create({
      data: { patientId: fx.inA.patient.id, doctorId: fx.inA.doctor.id, hospitalId: fx.a.id },
    });
    await db.su.prescriptionItem.create({ data: { prescriptionId: rx.id, position: 1, drugText: 'Synthetic drug 1' } });
    await db.app.$withContext({ hospitalId: fx.a.id }, async (tx) => {
      expect(await tx.prescriptionItem.count({ where: { prescriptionId: rx.id } })).toBe(1);
    });
    await db.app.$withContext({ hospitalId: fx.b.id }, async (tx) => {
      expect(await tx.prescriptionItem.count({ where: { prescriptionId: rx.id } })).toBe(0);
    });
    const err = await pgError(
      db.app.$withContext({ hospitalId: fx.b.id }, (tx) =>
        tx.prescriptionItem.create({ data: { prescriptionId: rx.id, position: 2, drugText: 'Injected' } }),
      ),
    );
    expect(err).toMatch(/row-level security|policy/i);
  });

  test('mv_app cannot update or delete insert-only clinical rows', async () => {
    const enc = await encounterIn('A');
    const { dx } = await signWithDiagnosis(enc.id);
    const err = await pgError(
      db.app.$withContext(
        { hospitalId: fx.a.id },
        (tx) => tx.$executeRaw`UPDATE diagnoses SET display = 'x' WHERE id = ${dx.id}::uuid`,
      ),
    );
    expect(err).toMatch(/permission denied/i);
    const del = await pgError(
      db.app.$withContext(
        { hospitalId: fx.a.id },
        (tx) => tx.$executeRaw`DELETE FROM diagnoses WHERE id = ${dx.id}::uuid`,
      ),
    );
    expect(del).toMatch(/permission denied/i);
  });

  test('the patient and an authorised clinician read signed versions; mv_app may only seal', async () => {
    const enc = await encounterIn('A');
    const { v } = await signWithDiagnosis(enc.id);
    await db.app.$withContext({ patientId: fx.inA.patient.id }, async (tx) => {
      expect(await tx.clinicalRecordVersion.findUnique({ where: { id: v.id } })).not.toBeNull();
    });
    await db.app.$withContext({ hospitalId: fx.b.id, authorizedPatientId: fx.inA.patient.id }, async (tx) => {
      expect(await tx.clinicalRecordVersion.findUnique({ where: { id: v.id } })).not.toBeNull();
    });
    await db.app.$withContext({ patientId: fx.inB.patient.id }, async (tx) => {
      expect(await tx.clinicalRecordVersion.findUnique({ where: { id: v.id } })).toBeNull();
    });
    const hash = await pgError(
      db.app.$withContext(
        { hospitalId: fx.a.id },
        (tx) =>
          tx.$executeRaw`UPDATE clinical_record_versions SET "contentHash" = ${'0'.repeat(64)} WHERE id = ${v.id}::uuid`,
      ),
    );
    expect(hash).toMatch(/permission denied/i);
  });

  test('mv_resolve knows the new resource kinds', async () => {
    const enc = await encounterIn('A');
    const rows = await db.su.$queryRaw<{ hospital_id: string; patient_id: string; doctor_id: string; extra: string }[]>`
      SELECT * FROM mv_resolve('encounter', ${enc.id})`;
    expect(rows).toEqual([
      { hospital_id: fx.a.id, patient_id: fx.inA.patient.id, doctor_id: fx.inA.doctor.id, extra: 'DRAFT' },
    ]);
  });
});
