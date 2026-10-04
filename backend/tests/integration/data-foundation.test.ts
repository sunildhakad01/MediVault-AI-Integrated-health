// Phase 2 gate: database-level guarantees, proven against a real PostgreSQL 17
// built from the migrations, connected as the runtime role mv_app.
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { startTestDb, seedTwoTenants, type TestDb } from './helpers/db.ts';
import { withSystemContext } from '../../src/platform/db/system.ts';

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

describe('migrations', () => {
  test('an empty database migrated from history matches schema.prisma (no drift)', () => {
    const backendDir = fileURLToPath(new URL('../../', import.meta.url));
    const out = execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      [
        'prisma',
        'migrate',
        'diff',
        '--from-url',
        db.superUrl,
        '--to-schema-datamodel',
        'prisma/schema.prisma',
        '--exit-code',
      ],
      { cwd: backendDir, stdio: 'pipe', shell: process.platform === 'win32' },
    ).toString();
    expect(out).toMatch(/No difference detected|empty/i);
  });
});

describe('row-level security (mv_app)', () => {
  test('no context: tenant tables return nothing', async () => {
    expect(await db.app.appointment.count()).toBe(0);
  });

  test("hospital A's context never sees hospital B — not even by id", async () => {
    await db.app.$withContext({ hospitalId: fx.a.id }, async (tx) => {
      const rows = await tx.appointment.findMany();
      expect(rows.map((r) => r.id)).toEqual([fx.inA.appt.id]);
      expect(await tx.appointment.findUnique({ where: { id: fx.inB.appt.id } })).toBeNull();
      expect(await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${fx.inB.appt.id}`).toEqual([]);
    });
  });

  test('writing a row into another tenant is rejected (WITH CHECK)', async () => {
    const err = await pgError(
      db.app.$withContext({ hospitalId: fx.a.id }, (tx) =>
        tx.appointment.create({
          data: {
            patientId: fx.inB.patient.id,
            doctorId: fx.inB.doctor.id,
            hospitalId: fx.b.id,
            startsAt: new Date('2026-11-03T04:00:00Z'),
            endsAt: new Date('2026-11-03T04:30:00Z'),
          },
        }),
      ),
    );
    expect(err).toMatch(/row-level security/i);
  });

  test('a patient context sees only that patient, across hospitals', async () => {
    await db.app.$withContext({ patientId: fx.inB.patient.id }, async (tx) => {
      const rows = await tx.appointment.findMany();
      expect(rows.map((r) => r.patientId)).toEqual([fx.inB.patient.id]);
    });
  });

  test('system context (worker only) sees every tenant, and only inside its transaction', async () => {
    const n = await withSystemContext(db.app, 'integration-test', (tx) => tx.appointment.count());
    expect(n).toBeGreaterThanOrEqual(2);
    expect(await db.app.appointment.count()).toBe(0);
    expect(() => withSystemContext(db.app, '', async () => 0)).toThrow(/reason/);
  });

  test('context does not leak to the next transaction on the pool', async () => {
    await db.app.$withContext({ hospitalId: fx.a.id }, (tx) => tx.appointment.count());
    expect(await db.app.appointment.count()).toBe(0);
  });
});

describe('privileges', () => {
  test('mv_app cannot DELETE protected tables', async () => {
    for (const sql of [
      'DELETE FROM consent_grants',
      'DELETE FROM appointments',
      'DELETE FROM patients',
      'DELETE FROM invoices',
      'DELETE FROM access_audit',
    ]) {
      expect(await pgError(db.app.$executeRawUnsafe(sql)), sql).toMatch(/permission denied/i);
    }
  });

  test('mv_app cannot UPDATE append-only audit rows', async () => {
    await db.su
      .$executeRaw`INSERT INTO access_audit ("actorRole","resourceType","action","basis","decision") VALUES ('doctor','Encounter','READ','SELF','ALLOW')`;
    expect(await pgError(db.app.$executeRawUnsafe(`UPDATE access_audit SET "actorRole" = 'x'`))).toMatch(
      /permission denied/i,
    );
  });

  test('audit rows: sealed once by the sealer, never rewritten, never deleted — even by the owner', async () => {
    const sealer = new PrismaClient({ datasourceUrl: db.urlFor('mv_audit_sealer') });
    const owner = new PrismaClient({ datasourceUrl: db.urlFor('mv_owner') });
    try {
      const seal = (client: PrismaClient) =>
        client.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.bypass','on',true)`;
          return tx.$executeRaw`UPDATE access_audit SET "rowHash" = repeat('a',64), "prevHash" = repeat('0',64), "sealedAt" = now() WHERE "sealedAt" IS NULL`;
        });
      expect(await seal(sealer)).toBeGreaterThan(0);
      expect(
        await pgError(
          sealer.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT set_config('app.bypass','on',true)`;
            return tx.$executeRaw`UPDATE access_audit SET "rowHash" = repeat('b',64)`;
          }),
        ),
      ).toMatch(/append-only|permission/i);
      expect(
        await pgError(
          owner.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT set_config('app.bypass','on',true)`;
            return tx.$executeRaw`UPDATE access_audit SET "actorRole" = 'tampered'`;
          }),
        ),
      ).toMatch(/append-only/i);
      // The migration role bypasses RLS (20261008000003): its DELETE reaches the rows and the
      // append-only trigger refuses it, as it does for a superuser.
      const before = await db.su.accessAudit.count();
      expect(await pgError(owner.$executeRawUnsafe('DELETE FROM access_audit'))).toMatch(/append-only/i);
      expect(await pgError(db.su.$executeRawUnsafe('DELETE FROM access_audit'))).toMatch(/append-only/i);
      expect(await db.su.accessAudit.count()).toBe(before);
      expect(await pgError(owner.$executeRawUnsafe('TRUNCATE access_audit'))).toMatch(/append-only/i);
    } finally {
      await sealer.$disconnect();
      await owner.$disconnect();
    }
  });
});

describe('consent history is append-only (B-39)', () => {
  test('revocation is recorded once; a re-grant is a new row; rows are never deleted', async () => {
    const grant = await db.su.consentGrant.create({
      data: {
        patientId: fx.inA.patient.id,
        granteeHospitalId: fx.a.id,
        categories: ['ENCOUNTERS'],
        purpose: 'TREATMENT',
        grantedBy: 'test',
      },
    });
    await db.su.consentGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date(), revokedBy: 'test' } });
    expect(
      await pgError(db.su.consentGrant.update({ where: { id: grant.id }, data: { revokedAt: null, revokedBy: null } })),
    ).toMatch(/single revocation/i);
    expect(await pgError(db.su.consentGrant.update({ where: { id: grant.id }, data: { purpose: 'BILLING' } }))).toMatch(
      /single revocation/i,
    );
    expect(await pgError(db.su.consentGrant.delete({ where: { id: grant.id } }))).toMatch(/not allowed/i);
  });
});

describe('integrity', () => {
  test('one active appointment per doctor per start instant (B-30)', async () => {
    const dup = {
      patientId: fx.inA.patient.id,
      doctorId: fx.inA.doctor.id,
      hospitalId: fx.a.id,
      startsAt: fx.inA.appt.startsAt,
      endsAt: fx.inA.appt.endsAt,
    };
    expect(await pgError(db.su.appointment.create({ data: dup }))).toMatch(/Unique constraint/i);
    // a cancelled booking does not hold the slot
    await expect(db.su.appointment.create({ data: { ...dup, status: 'cancelled' } })).resolves.toBeTruthy();
  });

  test('deleting a doctor with history is refused (RESTRICT, B-24)', async () => {
    expect(await pgError(db.su.doctor.delete({ where: { id: fx.inA.doctor.id } }))).toMatch(/Foreign key|violates/i);
  });

  test('signed clinical record versions are immutable', async () => {
    const rec = await db.su.clinicalRecord.create({
      data: {
        hospitalId: fx.a.id,
        patientId: fx.inA.patient.id,
        workspace: 'GENERAL',
        kind: 'encounter',
        createdBy: 'test',
      },
    });
    const v1 = await db.su.clinicalRecordVersion.create({
      data: {
        recordId: rec.id,
        hospitalId: fx.a.id,
        versionNo: 1,
        contentHash: 'c'.repeat(64),
        signedBy: 'test',
        signatureMethod: 'STEP_UP_REAUTH_V1',
      },
    });
    expect(
      await pgError(
        db.su.clinicalRecordVersion.update({ where: { id: v1.id }, data: { contentHash: 'd'.repeat(64) } }),
      ),
    ).toMatch(/immutable/i);
    expect(
      await pgError(
        db.su.clinicalRecordVersion.create({
          data: {
            recordId: rec.id,
            hospitalId: fx.a.id,
            versionNo: 2,
            contentHash: 'e'.repeat(64),
            signedBy: 'test',
            signatureMethod: 'STEP_UP_REAUTH_V1',
          },
        }),
      ),
    ).toMatch(/amendment_chk|check constraint/i);
  });

  test('invoice serial is per hospital, per financial year, gap-free', async () => {
    const next = async (h: string) =>
      (
        await db.su.$queryRaw<
          { n: string }[]
        >`SELECT mv_next_invoice_number(${h}, '2026-10-02T06:00:00Z'::timestamptz) AS n`
      )[0]?.n;
    expect(await next(fx.a.id)).toBe('INV/2026-27/000001');
    expect(await next(fx.a.id)).toBe('INV/2026-27/000002');
    expect(await next(fx.b.id)).toBe('INV/2026-27/000001');
  });

  test('patient MRN is generated, well-formed and check-digit verified', async () => {
    expect(fx.inA.patient.uniquePatientId).toMatch(/^MV-[0-9A-HJKMNP-TV-Z]{10}$/);
    expect(
      await pgError(db.su.patient.create({ data: { fullName: 'Bad Id', uniquePatientId: 'MV-0000000001' } })),
    ).toMatch(/format_chk|check constraint/i);
  });

  test('money columns reject negatives', async () => {
    expect(
      await pgError(db.su.doctor.update({ where: { id: fx.inA.doctor.id }, data: { consultationFeePaise: -1 } })),
    ).toMatch(/check constraint/i);
  });
});
