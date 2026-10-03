// npm run audit:who-opened -- <patient id | MRN> [days]
// Answers "who opened chart X" from access_audit: every actor who read or
// changed the patient's records (or was refused), with role, hospital, basis
// (consent / emergency / self), first and last access. Read-only.
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { withSystemContext } from '../src/platform/db/system.ts';

const [ref, daysArg] = process.argv.slice(2);
if (!ref) {
  console.error('usage: npm run audit:who-opened -- <patient id | MRN> [days]');
  process.exit(2);
}
const url = process.env.AUDIT_SEALER_DATABASE_URL ?? process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('needs AUDIT_SEALER_DATABASE_URL (or MIGRATION_DATABASE_URL)');
  process.exit(2);
}
const owner = process.env.MIGRATION_DATABASE_URL ? new PrismaClient({ datasourceUrl: process.env.MIGRATION_DATABASE_URL }) : null;
const db = new PrismaClient({ datasourceUrl: url });
const days = Math.min(Math.max(Number(daysArg) || 3650, 1), 36500);

interface Row {
  actor_user_id: string | null;
  actor_role: string;
  acting_hospital_id: string | null;
  basis: string;
  decision: string;
  actions: string[];
  n: bigint;
  first_at: Date;
  last_at: Date;
}

try {
  const patient = owner ? await owner.patient.findFirst({ where: { OR: [{ id: ref }, { uniquePatientId: ref }] }, select: { id: true, uniquePatientId: true } }) : null;
  const patientId = patient?.id ?? ref;
  const rows = await withSystemContext(db, 'audit.who-opened', (tx) =>
    tx.$queryRaw<Row[]>`
      SELECT "actorUserId" AS actor_user_id, "actorRole" AS actor_role, "actingHospitalId" AS acting_hospital_id,
             "basis"::text AS basis, "decision"::text AS decision, array_agg(DISTINCT "action"::text) AS actions,
             count(*) AS n, min("occurredAt") AS first_at, max("occurredAt") AS last_at
      FROM access_audit
      WHERE "patientId" = ${patientId} AND "occurredAt" >= now() - make_interval(days => ${days}::int)
      GROUP BY 1, 2, 3, 4, 5
      ORDER BY max("occurredAt") DESC`,
  );
  console.log(`Chart ${patient?.uniquePatientId ?? patientId}: ${rows.length} actor/basis combinations in the last ${days} days`);
  for (const r of rows) {
    console.log(
      [
        r.actor_user_id ?? 'anonymous',
        r.actor_role,
        r.acting_hospital_id ?? '-',
        r.decision === 'DENY' ? 'REFUSED' : r.basis,
        r.actions.join('+'),
        `${r.n}x`,
        `${r.first_at.toISOString()} .. ${r.last_at.toISOString()}`,
      ].join('\t'),
    );
  }
} finally {
  await db.$disconnect();
  await owner?.$disconnect();
}
