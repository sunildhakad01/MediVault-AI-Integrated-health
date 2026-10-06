// Phase 10a: database guarantees for diet plans (brief §7.1): published versions are
// immutable (only PUBLISHED → SUPERSEDED), never deleted, one draft per plan, a reason for
// every version after the first; RLS keeps plans in their hospital; patients may add only
// their own patient-reported observations.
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

const content = { pattern: 'VEGETARIAN', language: 'en', targets: { energyKcal: 1800 }, meals: [], rules: [] };
const published = (n: number) => ({
  status: 'PUBLISHED' as const,
  publishedAt: new Date(),
  contentHash: String(n).repeat(64).slice(0, 64),
  safety: { findings: [] },
});

async function plan() {
  return db.su.nutritionDietPlan.create({
    data: { hospitalId: fx.a.id, patientId: fx.inA.patient.id, createdBy: 'test' },
  });
}
const version = (planId: string, versionNo: number, extra: object = {}) =>
  db.su.nutritionDietPlanVersion.create({
    data: {
      planId,
      hospitalId: fx.a.id,
      patientId: fx.inA.patient.id,
      versionNo,
      authorDoctorId: fx.inA.doctor.id,
      authorUserId: 'test',
      content,
      ...extra,
    },
  });

describe('diet plan versions', () => {
  let planId = '';
  test('a published version cannot change; it can only be superseded; versions are never deleted', async () => {
    planId = (await plan()).id;
    const v1 = await version(planId, 1, published(1));
    expect(
      await pgError(
        db.su.nutritionDietPlanVersion.update({
          where: { id: v1.id },
          data: { content: { ...content, targets: { energyKcal: 1200 } } },
        }),
      ),
    ).toMatch(/immutable/);
    expect(
      await pgError(db.su.nutritionDietPlanVersion.update({ where: { id: v1.id }, data: { status: 'DRAFT' } })),
    ).toMatch(/immutable/);
    expect(await pgError(db.su.nutritionDietPlanVersion.delete({ where: { id: v1.id } }))).toMatch(/never deleted/);
    await expect(
      db.su.nutritionDietPlanVersion.update({ where: { id: v1.id }, data: { status: 'SUPERSEDED' } }),
    ).resolves.toMatchObject({ status: 'SUPERSEDED' });
    expect(
      await pgError(db.su.nutritionDietPlanVersion.update({ where: { id: v1.id }, data: { status: 'PUBLISHED' } })),
    ).toMatch(/superseded and immutable/);
  });

  test('a later version needs a reason; publication needs hash, time and the safety record', async () => {
    expect(await pgError(version(planId, 2, published(2)))).toMatch(/reason_chk|check constraint/i);
    expect(await pgError(version(planId, 2, { ...published(2), reasonForChange: 'short' }))).toMatch(
      /reason_chk|check constraint/i,
    );
    expect(await pgError(version(planId, 2, { status: 'PUBLISHED' }))).toMatch(/published_chk|check constraint/i);
    await expect(
      version(planId, 2, { ...published(2), reasonForChange: 'Energy target reduced after review' }),
    ).resolves.toBeTruthy();
  });

  test('one draft per plan; drafts stay editable', async () => {
    const d = await version(planId, 3);
    expect(await pgError(version(planId, 4))).toMatch(/Unique constraint/i);
    await expect(
      db.su.nutritionDietPlanVersion.update({
        where: { id: d.id },
        data: { content: { ...content, targets: { energyKcal: 1700 } } },
      }),
    ).resolves.toBeTruthy();
  });
});

describe('RLS (mv_app)', () => {
  test("hospital B never sees or writes hospital A's plans; the patient reads their own", async () => {
    const p = await db.su.nutritionDietPlan.findFirstOrThrow({ where: { patientId: fx.inA.patient.id } });
    await db.app.$withContext({ hospitalId: fx.b.id }, async (tx) => {
      expect(await tx.nutritionDietPlan.findUnique({ where: { id: p.id } })).toBeNull();
      expect(await tx.nutritionDietPlanVersion.count({ where: { planId: p.id } })).toBe(0);
    });
    await db.app.$withContext({ hospitalId: fx.b.id, authorizedPatientId: fx.inA.patient.id }, async (tx) => {
      // Consent widens reading, never writing across hospitals.
      expect(await tx.nutritionDietPlan.findUnique({ where: { id: p.id } })).not.toBeNull();
    });
    const err = await pgError(
      db.app.$withContext({ hospitalId: fx.b.id, authorizedPatientId: fx.inA.patient.id }, (tx) =>
        tx.nutritionDietPlanVersion.create({
          data: {
            planId: p.id,
            hospitalId: fx.a.id,
            patientId: fx.inA.patient.id,
            versionNo: 9,
            authorDoctorId: fx.inB.doctor.id,
            authorUserId: 'x',
            content,
          },
        }),
      ),
    );
    expect(err).toMatch(/row-level security|policy/i);
    await db.app.$withContext({ patientId: fx.inA.patient.id }, async (tx) => {
      expect(await tx.nutritionDietPlanVersion.count({ where: { planId: p.id } })).toBeGreaterThan(0);
    });
    expect(await db.app.$withContext({ patientId: fx.inA.patient.id }, (tx) => tx.nutritionPlanTemplate.count())).toBe(
      0,
    );
  });

  test('a patient adds only their own patient-reported, unsigned observations', async () => {
    const obs = (patientId: string, provenance: 'P4_PATIENT_REPORTED' | 'P6_AUTHORED') => ({
      hospitalId: fx.a.id,
      patientId,
      codeSystem: 'LOINC',
      code: '29463-7',
      display: 'Weight',
      valueNumeric: 64,
      unit: 'kg',
      effectiveAt: new Date(),
      provenance,
      enteredBy: 'patient',
    });
    await expect(
      db.app.$withContext({ patientId: fx.inA.patient.id }, (tx) =>
        tx.clinicalObservation.createMany({ data: [obs(fx.inA.patient.id, 'P4_PATIENT_REPORTED')] }),
      ),
    ).resolves.toEqual({ count: 1 });
    expect(
      await pgError(
        db.app.$withContext({ patientId: fx.inA.patient.id }, (tx) =>
          tx.clinicalObservation.createMany({ data: [obs(fx.inA.patient.id, 'P6_AUTHORED')] }),
        ),
      ),
    ).toMatch(/row-level security|policy/i);
    expect(
      await pgError(
        db.app.$withContext({ patientId: fx.inA.patient.id }, (tx) =>
          tx.clinicalObservation.createMany({ data: [obs(fx.inB.patient.id, 'P4_PATIENT_REPORTED')] }),
        ),
      ),
    ).toMatch(/row-level security|policy/i);
  });

  test('mv_resolve knows diet plans', async () => {
    const p = await db.su.nutritionDietPlan.findFirstOrThrow({ where: { patientId: fx.inA.patient.id } });
    const rows = await db.su.$queryRaw<
      Array<{ hospital_id: string; patient_id: string }>
    >`SELECT * FROM mv_resolve('diet_plan', ${p.id})`;
    expect(rows[0]).toMatchObject({ hospital_id: fx.a.id, patient_id: fx.inA.patient.id });
  });
});
