// Phase 4 gate (brief §6 Phase 4.10): adversarial suite generated from the
// route registry, against a real PostgreSQL 17 with the API connecting as mv_app
// (RLS on). For EVERY route: anonymous → 401; each role that §8.1 does not grant
// → 403; a hospital-A user with hospital-B ids → 404. Plus the consent
// lifecycle, IDOR, mass assignment, denial auditing, audit tamper detection,
// break-glass end to end and "who opened chart X".
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import type { Role } from '@prisma/client';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { ALL_ROLES, buildTenant, sessionFor, STAFF, type Session, type Tenant } from './helpers/world.ts';
import { CAPABILITIES } from '../../src/platform/authz/permissions.ts';
import { ACTIONS, type Action } from '../../src/platform/authz/actions.ts';
import { sealBatch, verifyChain } from '../../src/platform/audit/chain.ts';

process.env.MV_KEK = randomBytes(32).toString('base64');
process.env.REDIS_URL = ''; // empty = unset; Prisma's .env loading only fills missing variables
const require = createRequire(import.meta.url);
const backendDir = fileURLToPath(new URL('../../', import.meta.url));

interface RouteEntry {
  method: string;
  path: string;
  file: string;
  spec: {
    action?: Action;
    resource?: [string, string] | 'self' | 'none';
    public?: string;
    selfGuarded?: string;
    meta?: unknown;
    input?: unknown;
  };
}

let db: TestDb;
let A: Tenant;
let B: Tenant;
let app: unknown;
let routes: RouteEntry[];
let mounted = 0;

// Param name → resource kind, when the policy does not say.
const PARAM_KIND: Record<string, string> = {
  hospitalId: 'hospital',
  doctorId: 'doctor',
  patientId: 'patient',
  appointmentId: 'appointment',
  invoiceId: 'invoice',
  inviteId: 'doctor_invite',
  deptId: 'department',
  staffId: 'staff',
  bedId: 'bed',
  userId: 'user',
  doctorID: 'doctor',
  patientID: 'patient',
};

function fill(route: RouteEntry, t: Tenant) {
  const res = route.spec.resource;
  const fromParams = Array.isArray(res) && res[1].startsWith('params.') ? { [res[1].slice(7)]: res[0] } : {};
  const path = route.path.replace(/:(\w+)/g, (_m, name: string) => {
    const kind = fromParams[name] ?? PARAM_KIND[name] ?? (name === 'id' ? 'hospital' : null);
    return encodeURIComponent((kind && t.ids[kind]) || 'x');
  });
  const body: Record<string, unknown> = {
    patientId: t.ids.patient,
    doctorId: t.ids.doctor,
    appointmentId: t.ids.appointment,
    invoiceId: t.ids.invoice,
    hospitalId: t.ids.hospital,
    labOrderId: t.ids.lab_order,
  };
  if (Array.isArray(res) && res[1].startsWith('body.')) body[res[1].slice(5)] = t.ids[res[0]];
  const query = Array.isArray(res) && res[1].startsWith('query.') ? { [res[1].slice(6)]: t.ids[res[0]] } : {};
  return { path, body, query };
}

function send(method: string, path: string) {
  const agent = request(app as never);
  if (method === 'GET') return agent.get(path);
  if (method === 'POST') return agent.post(path);
  if (method === 'PUT') return agent.put(path);
  if (method === 'PATCH') return agent.patch(path);
  if (method === 'DELETE') return agent.delete(path);
  throw new Error(`unsupported method ${method}`);
}

function call(route: RouteEntry, t: Tenant, who: Session | null) {
  const { path, body, query } = fill(route, t);
  let r = send(route.method, path).query(query);
  if (who) r = r.set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);
  return route.method === 'GET' ? r : r.send(body);
}

/** §8.1: does `role` lack the grant this action needs? (mirrors the matrix, not the engine code paths) */
function roleLacksGrant(role: Role, action: Action): boolean {
  const def = ACTIONS[action] as { capability?: string; op: 'read' | 'write'; roles?: readonly Role[]; phi?: string };
  if (def.roles && !def.roles.includes(role)) return true;
  if ((role === 'platform_admin' || role === 'super_admin') && def.phi) return true;
  if (!def.capability) return false;
  const grant = CAPABILITIES.find((c) => c.id === def.capability)?.grants[role];
  if (!grant || grant.level === 'none') return true;
  return def.op === 'write' && grant.level === 'read';
}

beforeAll(async () => {
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  app = require('../../src/app.js');
  const policy = require('../../src/platform/http/policy.ts');
  routes = policy.registeredRoutes();
  mounted = policy.mountedRouteCount(app);
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

describe('route registry', () => {
  test('every mounted route is in the policy registry (count printed)', () => {
    // App-level routes outside the routers: /health/live, /health/ready and (outside production) /api/v1/openapi.json.
    console.log(`routes in registry: ${routes.length}; mounted (incl. app-level): ${mounted}`);
    expect(routes.length).toBe(mounted - 3);
    expect(routes.length).toBeGreaterThan(150);
  });

  test('validation count: every route declares strict input schemas (Gate 5)', () => {
    // Builder routes carry meta; the auth-flow routes declare policy({ input }).
    const unvalidated = routes.filter((r) => !r.spec.meta && !r.spec.input).map((r) => `${r.method} ${r.path}`);
    console.log(`handlers without schema validation: ${unvalidated.length} of ${routes.length}`);
    expect(unvalidated).toEqual([]);
  });
});

describe('policy({ input }) on routes outside the builder', () => {
  test('unknown body keys, bad params and stray query strings are refused with 400', async () => {
    const login = await request(app as never)
      .post('/api/v1/auth/login')
      .send({ identifier: 'someone@test.invalid', secret: 'x', role: 'admin' });
    expect(login.status).toBe(400);
    expect(login.body.error.code).toBe('VALIDATION_FAILED');
    const logout = await request(app as never)
      .post('/api/v1/auth/logout?next=evil')
      .send({});
    expect(logout.body.error.code).toBe('VALIDATION_FAILED');
    // Anonymous callers of guarded routes still get 401 first.
    expect((await request(app as never).delete('/api/v1/auth/sessions/not-a-uuid')).status).toBe(401);
  });
});

describe('anonymous → 401 on every non-public route', () => {
  test('all of them', async () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const r of routes) {
      if (r.spec.public !== undefined) continue;
      const res = await call(r, A, null);
      checked++;
      if (res.status !== 401) offenders.push(`${r.method} ${r.path} → ${res.status}`);
    }
    console.log(`anonymous checks: ${checked} (public routes: ${routes.length - checked})`);
    expect(offenders).toEqual([]);
  }, 300_000);
});

describe('each wrong role → 403 (§8.1)', () => {
  test('all policed routes × all roles', async () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const r of routes) {
      const action = r.spec.action;
      if (!action) continue;
      for (const role of ALL_ROLES) {
        if (!roleLacksGrant(role, action)) continue;
        const res = await call(r, A, A.users[role]);
        checked++;
        if (res.status !== 403)
          offenders.push(`${role} ${r.method} ${r.path} → ${res.status} ${res.body?.error?.code ?? ''}`);
      }
    }
    console.log(`wrong-role checks: ${checked}`);
    expect(offenders).toEqual([]);
  }, 600_000);
});

describe('tenant swap → 404', () => {
  test('hospital-A users with hospital-B resource ids', async () => {
    const TENANT_KINDS = new Set([
      'hospital',
      'appointment',
      'prescription',
      'consultation_note',
      'invoice',
      'lab_order',
      'lab_report',
      'bed',
      'ward',
      'pharmacy_item',
      'insurance_claim',
      'department',
      'doctor_invite',
      'staff',
      'doctor',
      'rating',
      'break_glass',
      'encounter',
      'diet_plan',
      'rehab_plan',
      'psych_treatment_plan',
      'psych_safety_plan',
      'derm_lesion',
    ]);
    const offenders: string[] = [];
    let checked = 0;
    for (const r of routes) {
      const action = r.spec.action;
      const res = r.spec.resource;
      if (!action || !Array.isArray(res) || !TENANT_KINDS.has(res[0])) continue;
      const role = STAFF.find((x) => !roleLacksGrant(x, action));
      if (!role) continue;
      const { path, body, query } = fill(r, B);
      let req = send(r.method, path)
        .query(query)
        .set('Cookie', A.users[role].cookie)
        .set('X-CSRF-Token', A.users[role].csrf);
      if (r.method !== 'GET') req = req.send(body);
      const out = await req;
      checked++;
      if (out.status !== 404)
        offenders.push(`${role} ${r.method} ${r.path} → ${out.status} ${out.body?.error?.code ?? ''}`);
    }
    console.log(`tenant-swap checks: ${checked}`);
    expect(offenders).toEqual([]);
  }, 300_000);
});

describe('consent lifecycle (B-06, B-39)', () => {
  test('before grant 403 → grant 200 → revoke 403 → re-grant 200, revocation kept in history', async () => {
    const doctor = A.users.doctor;
    const patient = A.users.patient;
    const summary = () =>
      request(app as never)
        .get(`/api/v1/consents/summary/${A.ids.patient}`)
        .set('Cookie', doctor.cookie);
    expect((await summary()).status).toBe(403);

    const grant = await request(app as never)
      .post('/api/v1/consents')
      .set('Cookie', patient.cookie)
      .set('X-CSRF-Token', patient.csrf)
      .set('Idempotency-Key', randomBytes(12).toString('hex'))
      .send({ doctorId: A.ids.doctor });
    expect(grant.status).toBe(201);
    expect((await summary()).status).toBe(200);

    const revoke = await request(app as never)
      .post(`/api/v1/consents/${grant.body.data.id}/revoke`)
      .set('Cookie', patient.cookie)
      .set('X-CSRF-Token', patient.csrf)
      .send({});
    expect(revoke.status).toBe(200);
    expect((await summary()).status).toBe(403);

    const regrant = await request(app as never)
      .post('/api/v1/consents')
      .set('Cookie', patient.cookie)
      .set('X-CSRF-Token', patient.csrf)
      .set('Idempotency-Key', randomBytes(12).toString('hex'))
      .send({ doctorId: A.ids.doctor });
    expect(regrant.status).toBe(201);
    expect(regrant.body.data.id).not.toBe(grant.body.data.id);
    expect((await summary()).status).toBe(200);

    const history = await db.su.consentGrant.findMany({
      where: { patientId: A.ids.patient, granteeUserId: doctor.userId },
      orderBy: { grantedAt: 'asc' },
    });
    expect(history.map((g) => !!g.revokedAt)).toEqual([true, false]);
    const events = await db.su.consentEvent.findMany({ where: { patientId: A.ids.patient }, select: { type: true } });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['GRANTED', 'REVOKED', 'GRANTED']));
    // Clean up so later tests start without consent.
    await request(app as never)
      .post(`/api/v1/consents/${regrant.body.data.id}/revoke`)
      .set('Cookie', patient.cookie)
      .set('X-CSRF-Token', patient.csrf)
      .send({});
  });
});

describe('IDOR and mass assignment', () => {
  test("another doctor's patient and prescription lists → 404", async () => {
    const doctor = A.users.doctor;
    // The authorization layer must answer (code NOT_FOUND), not a missing route (ROUTE_NOT_FOUND).
    for (const path of [
      `/api/v1/doctors/${A.ids.otherDoctor}/patients`,
      `/api/v1/prescriptions/doctor/${A.ids.otherDoctor}`,
    ]) {
      const res = await request(app as never)
        .get(path)
        .set('Cookie', doctor.cookie);
      expect(res.status, path).toBe(404);
      expect(res.body.error.code, path).toBe('NOT_FOUND');
    }
  });

  test('userId / role / hospitalId / status / professionType in bodies are rejected (strict schemas)', async () => {
    const doctor = A.users.doctor;
    const put = (body: object) =>
      request(app as never)
        .put('/api/v1/doctors/me')
        .set('Cookie', doctor.cookie)
        .set('X-CSRF-Token', doctor.csrf)
        .send(body);
    const before = await db.su.doctor.findUniqueOrThrow({ where: { id: A.ids.doctor } });
    for (const extra of [
      { userId: 'MV-EVIL' },
      { role: 'super_admin' },
      { hospitalId: B.ids.hospital },
      { status: 'suspended' },
      { professionType: 'DIETITIAN' },
    ]) {
      const res = await put({ bio: 'synthetic bio', version: before.version, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    }
    const ok = await put({ bio: 'synthetic bio', version: before.version });
    expect(ok.status).toBe(200);
    const row = await db.su.doctor.findUniqueOrThrow({ where: { id: A.ids.doctor } });
    expect(row).toMatchObject({
      bio: 'synthetic bio',
      userId: doctor.userId,
      hospitalId: A.ids.hospital,
      status: 'approved',
      professionType: 'MEDICAL_PRACTITIONER',
    });

    const fresh = await db.su.user.create({
      data: { userId: 'MV-TEST-FRESH1', role: 'patient', email: 'fresh@test.invalid', pinHash: 'x'.repeat(60) },
    });
    const s = await sessionFor(db.su, fresh.userId, 'patient', null);
    const register = (body: object) =>
      request(app as never)
        .post('/api/v1/patients/register')
        .set('Cookie', s.cookie)
        .set('X-CSRF-Token', s.csrf)
        .set('Idempotency-Key', randomBytes(12).toString('hex'))
        .send(body);
    expect(
      (await register({ userId: A.ids.patientUser, fullName: 'Synthetic Fresh', phone: '+919876543210' })).status,
    ).toBe(400);
    const reg = await register({ fullName: 'Synthetic Fresh', phone: '+919876543210' });
    expect(reg.status).toBe(201);
    const created = await db.su.patient.findUniqueOrThrow({ where: { id: reg.body.data.id } });
    expect(created.userId).toBe(fresh.userId);

    const user = await db.su.user.findUniqueOrThrow({ where: { userId: doctor.userId } });
    expect(user.role).toBe('doctor');
  });
});

describe('access audit (B-21)', () => {
  test('PHI reads are recorded with their basis and denials are recorded too', async () => {
    const allowed = await db.su.accessAudit.count({
      where: { decision: 'ALLOW', basis: 'CONSENT', patientId: A.ids.patient },
    });
    const denied = await db.su.accessAudit.count({ where: { decision: 'DENY', patientId: A.ids.patient } });
    expect(allowed).toBeGreaterThan(0);
    expect(denied).toBeGreaterThan(0);
  });

  test("what counts as settled is the database's clock, not the API host's", async () => {
    const row = await db.su.accessAudit.create({
      data: { actorRole: 'doctor', resourceType: 'probe', action: 'READ', basis: 'NONE', decision: 'ALLOW' },
    });
    // This process's clock an hour ahead: by its clock the row would long be settled.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_000 });
    try {
      await db.su.$transaction((tx) => sealBatch(tx, 'access_audit', 100_000, 30_000));
    } finally {
      vi.useRealTimers();
    }
    expect((await db.su.accessAudit.findUniqueOrThrow({ where: { id: row.id } })).sealedAt).toBeNull();
  });

  test('sealed chain verifies; a manual UPDATE is detected', async () => {
    await db.su.$transaction((tx) => sealBatch(tx, 'access_audit', 100_000, 0));
    expect(await db.su.$transaction((tx) => verifyChain(tx, 'access_audit'))).toMatchObject({ ok: true });
    const target = await db.su.accessAudit.findFirstOrThrow({
      where: { sealedAt: { not: null } },
      orderBy: { seq: 'asc' },
      skip: 1,
    });
    await db.su.$executeRawUnsafe('ALTER TABLE access_audit DISABLE TRIGGER USER');
    await db.su.$executeRawUnsafe(`UPDATE access_audit SET "resourceType" = 'tampered' WHERE id = '${target.id}'`);
    await db.su.$executeRawUnsafe('ALTER TABLE access_audit ENABLE TRIGGER USER');
    const result = await db.su.$transaction((tx) => verifyChain(tx, 'access_audit'));
    expect(result).toMatchObject({ ok: false, brokenAtSeq: String(target.seq) });
  });
});

describe('break-glass (§3.4) end to end', () => {
  test('nurse opens emergency access → reads → admin alerted → reviewed → patient sees it', async () => {
    const nurse = A.users.nurse;
    const reports = () =>
      request(app as never)
        .get(`/api/v1/lab/reports/patient/${A.ids.patient}`)
        .set('Cookie', nurse.cookie);
    expect((await reports()).status).toBe(403);

    const short = await request(app as never)
      .post('/api/v1/break-glass')
      .set('Cookie', nurse.cookie)
      .set('X-CSRF-Token', nurse.csrf)
      .send({ patientId: A.ids.patient, reasonCode: 'PATIENT_UNCONSCIOUS', reasonText: 'too short' });
    expect(short.status).toBe(400);

    const open = await request(app as never)
      .post('/api/v1/break-glass')
      .set('Cookie', nurse.cookie)
      .set('X-CSRF-Token', nurse.csrf)
      .send({
        patientId: A.ids.patient,
        reasonCode: 'PATIENT_UNCONSCIOUS',
        reasonText: 'Unconscious in the emergency room, need allergy and lab history',
      });
    expect(open.status).toBe(201);
    const id = open.body.data.id;
    expect((await reports()).status).toBe(200);
    expect(await db.su.accessAudit.count({ where: { breakGlassId: id, basis: 'BREAK_GLASS' } })).toBeGreaterThanOrEqual(
      2,
    );

    // Alerts are outbox rows committed with the session (delivered by the worker).
    const alerted = (userId: string) =>
      db.su.outboxEvent.count({
        where: {
          topic: 'notification',
          AND: [
            { payload: { path: ['userId'], equals: userId } },
            { payload: { path: ['metadata', 'breakGlassId'], equals: id } },
          ],
        },
      });
    expect(await alerted(A.users.hospital_admin.userId)).toBe(1);
    expect(await alerted(A.users.patient.userId)).toBe(1);

    const pharmacist = A.users.pharmacist;
    expect(
      (
        await request(app as never)
          .post('/api/v1/break-glass')
          .set('Cookie', pharmacist.cookie)
          .set('X-CSRF-Token', pharmacist.csrf)
          .send({
            patientId: A.ids.patient,
            reasonCode: 'OTHER',
            reasonText: 'pharmacists may not use emergency access at all',
          })
      ).status,
    ).toBe(403);

    const admin = A.users.hospital_admin;
    const queue = await request(app as never)
      .get('/api/v1/break-glass/reviews')
      .set('Cookie', admin.cookie);
    expect(queue.body.data.map((s: { id: string }) => s.id)).toContain(id);
    const review = await request(app as never)
      .post(`/api/v1/break-glass/${id}/review`)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrf)
      .send({ outcome: 'JUSTIFIED', notes: 'Verified with the ER duty log' });
    expect(review.status).toBe(200);

    const end = await request(app as never)
      .post(`/api/v1/break-glass/${id}/end`)
      .set('Cookie', nurse.cookie)
      .set('X-CSRF-Token', nurse.csrf)
      .send({});
    expect(end.status).toBe(200);
    expect((await reports()).status).toBe(403);

    const log = await request(app as never)
      .get('/api/v1/me/access-log')
      .set('Cookie', A.users.patient.cookie);
    expect(log.status).toBe(200);
    expect(
      log.body.data.some(
        (row: { how: string; role: string }) => row.how === 'emergency access' && row.role === 'nurse',
      ),
    ).toBe(true);
  });
});

describe('"who opened chart X"', () => {
  test('the investigation script lists the actors', () => {
    const out = execFileSync(process.execPath, ['scripts/who-opened.mts', A.ids.patient ?? ''], {
      cwd: backendDir,
      // Explicit URLs win over any developer .env (dotenv never overrides set variables).
      env: {
        PATH: process.env.PATH ?? '',
        MIGRATION_DATABASE_URL: db.superUrl,
        AUDIT_SEALER_DATABASE_URL: db.superUrl,
      },
      encoding: 'utf8',
    });
    expect(out).toContain(A.users.nurse.userId);
    expect(out).toContain('BREAK_GLASS');
    expect(out).toContain(A.users.doctor.userId);
    expect(out).toContain('REFUSED');
  });
});
