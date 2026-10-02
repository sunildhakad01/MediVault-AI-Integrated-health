// Disposable PostgreSQL 17 for integration tests: migrations applied from empty,
// login enabled for the runtime roles, and Prisma clients per role.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { PrismaClient } from '@prisma/client';
import { rlsExtension } from '../../../src/platform/db/rls.ts';

const backendDir = fileURLToPath(new URL('../../../', import.meta.url));
const ROLE_PASSWORD = 'integration-test-only-0123456789';

export interface TestDb {
  container: StartedPostgreSqlContainer;
  superUrl: string;
  urlFor: (role: string) => string;
  su: PrismaClient;
  app: ReturnType<typeof appClient>;
  stop: () => Promise<void>;
}

const appClient = (url: string) => new PrismaClient({ datasourceUrl: url }).$extends(rlsExtension);

export async function startTestDb(): Promise<TestDb> {
  const container = await new PostgreSqlContainer('postgres:17-bookworm')
    .withDatabase('medivault')
    .withUsername('medivault')
    .withPassword(ROLE_PASSWORD)
    .start();
  const superUrl = container.getConnectionUri();
  execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
    cwd: backendDir,
    env: { ...process.env, DATABASE_URL: superUrl },
    stdio: 'pipe',
    shell: process.platform === 'win32',
  });
  const su = new PrismaClient({ datasourceUrl: superUrl });
  for (const role of ['mv_owner', 'mv_app', 'mv_audit_sealer', 'mv_ai_ro']) {
    await su.$executeRawUnsafe(`ALTER ROLE ${role} LOGIN PASSWORD '${ROLE_PASSWORD}'`);
  }
  const urlFor = (role: string) => {
    const u = new URL(superUrl);
    u.username = role;
    return u.toString();
  };
  const app = appClient(urlFor('mv_app'));
  return {
    container,
    superUrl,
    urlFor,
    su,
    app,
    stop: async () => {
      await app.$disconnect();
      await su.$disconnect();
      await container.stop();
    },
  };
}

/** Synthetic fixture: two approved hospitals, a doctor and a patient in each, one appointment each. */
export async function seedTwoTenants(su: PrismaClient) {
  const hospital = (x: string) =>
    su.hospital.create({
      data: {
        name: `Synthetic Hospital ${x}`,
        email: `h${x.toLowerCase()}@test.invalid`,
        registrationNumber: `TEST-${x}`,
        status: 'approved',
      },
    });
  const a = await hospital('A');
  const b = await hospital('B');
  const mk = async (h: { id: string }, tag: string) => {
    const user = await su.user.create({
      data: { email: `p${tag}@test.invalid`, pinHash: 'x'.repeat(60), pinSalt: '' },
    });
    const patient = await su.patient.create({ data: { userId: user.userId, fullName: `Synthetic Patient ${tag}` } });
    const doctor = await su.doctor.create({
      data: {
        fullName: `Synthetic Doctor ${tag}`,
        email: `d${tag}@test.invalid`,
        hospitalId: h.id,
        status: 'approved',
      },
    });
    const appt = await su.appointment.create({
      data: {
        patientId: patient.id,
        doctorId: doctor.id,
        hospitalId: h.id,
        startsAt: new Date('2026-11-02T04:00:00Z'),
        endsAt: new Date('2026-11-02T04:30:00Z'),
      },
    });
    return { patient, doctor, appt };
  };
  return { a, b, inA: await mk(a, 'A'), inB: await mk(b, 'B') };
}
