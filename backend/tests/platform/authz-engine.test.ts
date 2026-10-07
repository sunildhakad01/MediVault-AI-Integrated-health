// Policy engine decisions (brief §3.4, §8.1). The database lookups the engine
// makes (consent grant, break-glass, care relationship) are stubbed; the real
// definer functions are exercised by tests/integration/adversarial.test.ts.
import { describe, expect, test, vi } from 'vitest';
import type { PrismaClient, Role } from '@prisma/client';
import { authorize, type ActorContext, type Resource } from '../../src/platform/authz/engine.ts';

interface Lookups {
  consent?: string | null;
  breakGlass?: string | null;
  related?: boolean;
}

function dbWith(l: Lookups = {}) {
  const $queryRaw = vi.fn(async (strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    if (sql.includes('mv_consent_lookup')) return [{ id: l.consent ?? null }];
    if (sql.includes('mv_active_break_glass')) return [{ id: l.breakGlass ?? null }];
    if (sql.includes('mv_patient_at_hospital')) return [{ ok: l.related ?? false }];
    throw new Error(`unexpected query ${sql}`);
  });
  return { $queryRaw } as unknown as PrismaClient;
}

const actor = (role: Role, over: Partial<ActorContext> = {}): ActorContext => ({
  userId: `U-${role}`,
  role,
  sessionId: 'S1',
  activeHospitalId: role === 'patient' || role === 'platform_admin' || role === 'super_admin' ? null : 'H1',
  memberships: role === 'patient' || role === 'platform_admin' || role === 'super_admin' ? [] : ['H1'],
  patientId: role === 'patient' ? 'P1' : null,
  doctorId: role === 'doctor' ? 'D1' : null,
  canPrescribe: role === 'doctor',
  ownedPracticeId: null,
  stepUpFresh: false,
  workspace: role === 'doctor' ? 'GENERAL' : null,
  clinicianVerified: role === 'doctor',
  ...over,
});

const res = (over: Partial<Resource> = {}): Resource => ({
  kind: 'appointment',
  id: 'A1',
  hospitalId: 'H1',
  hospitalStatus: 'approved',
  patientId: 'P1',
  doctorId: 'D1',
  ownerUserId: null,
  extra: null,
  ...over,
});

describe('patients', () => {
  test('own record → allowed as SELF with their patient context', async () => {
    const d = await authorize(dbWith(), actor('patient'), 'prescription.read', res({ kind: 'prescription' }));
    expect(d).toMatchObject({ allow: true, basis: 'SELF', context: { patientId: 'P1' } });
  });
  test("someone else's record → 404 (existence not revealed)", async () => {
    const d = await authorize(dbWith(), actor('patient'), 'prescription.read', res({ patientId: 'P2' }));
    expect(d).toMatchObject({ allow: false, status: 404 });
  });
  test('cannot use clinician-only capabilities', async () => {
    expect(await authorize(dbWith(), actor('patient'), 'prescription.issue', res())).toMatchObject({
      allow: false,
      status: 403,
    });
  });
});

describe('role permissions (§8.1)', () => {
  test('platform admins never reach clinical PHI', async () => {
    const d = await authorize(dbWith({ consent: 'G1' }), actor('platform_admin'), 'encounter.read', res());
    expect(d).toMatchObject({ allow: false, status: 403 });
  });
  test('platform admins administer tenants (with step-up for platform_admin)', async () => {
    expect(
      await authorize(
        dbWith(),
        actor('platform_admin'),
        'platform.tenants',
        res({ kind: 'hospital', patientId: null }),
      ),
    ).toMatchObject({ allow: false, code: 'STEP_UP_REQUIRED' });
    expect(
      await authorize(
        dbWith(),
        actor('platform_admin', { stepUpFresh: true }),
        'platform.tenants',
        res({ kind: 'hospital', patientId: null }),
      ),
    ).toMatchObject({ allow: true });
  });
  test('billing staff have no clinical access', async () => {
    expect(await authorize(dbWith({ consent: 'G1' }), actor('billing_staff'), 'encounter.read', res())).toMatchObject({
      allow: false,
      status: 403,
    });
  });
  test('hospital admins only read pharmacy stock', async () => {
    const r = res({ kind: 'pharmacy_item', patientId: null, doctorId: null });
    expect(await authorize(dbWith(), actor('hospital_admin'), 'pharmacy.read', r)).toMatchObject({ allow: true });
    expect(await authorize(dbWith(), actor('hospital_admin'), 'pharmacy.write', r)).toMatchObject({
      allow: false,
      status: 403,
    });
  });
  test('lab orders are for doctors, lab results for lab technicians', async () => {
    expect(await authorize(dbWith({ consent: 'G1' }), actor('nurse'), 'lab.order', res())).toMatchObject({
      allow: false,
      status: 403,
    });
    expect(await authorize(dbWith({ consent: 'G1' }), actor('lab_technician'), 'lab.result', res())).toMatchObject({
      allow: true,
      basis: 'CONSENT',
    });
  });
  test('prescribing needs a prescribing profession', async () => {
    const d = await authorize(
      dbWith({ consent: 'G1' }),
      actor('doctor', { canPrescribe: false }),
      'prescription.issue',
      res(),
    );
    expect(d).toMatchObject({ allow: false, code: 'NOT_A_PRESCRIBER' });
  });
  test('staff management needs a fresh step-up', async () => {
    const r = res({ kind: 'hospital', patientId: null, doctorId: null });
    expect(await authorize(dbWith(), actor('hospital_admin'), 'staff.manage', r)).toMatchObject({
      allow: false,
      code: 'STEP_UP_REQUIRED',
    });
    expect(await authorize(dbWith(), actor('hospital_admin', { stepUpFresh: true }), 'staff.manage', r)).toMatchObject({
      allow: true,
    });
  });
});

describe('tenancy', () => {
  test('a resource of a hospital the actor does not belong to → 404', async () => {
    const d = await authorize(dbWith({ consent: 'G1' }), actor('doctor'), 'encounter.read', res({ hospitalId: 'H2' }));
    expect(d).toMatchObject({ allow: false, status: 404 });
  });
  test('member of two hospitals working in the other one → 409 switch hospital', async () => {
    const d = await authorize(
      dbWith({ consent: 'G1' }),
      actor('doctor', { memberships: ['H1', 'H2'], activeHospitalId: 'H2' }),
      'encounter.read',
      res(),
    );
    expect(d).toMatchObject({ allow: false, code: 'HOSPITAL_NOT_ACTIVE' });
  });
  test('pending hospitals: only application status / resubmission', async () => {
    const r = res({ kind: 'hospital', hospitalStatus: 'pending', patientId: null, doctorId: null });
    expect(await authorize(dbWith(), actor('hospital_admin'), 'beds.read', r)).toMatchObject({
      allow: false,
      code: 'HOSPITAL_NOT_APPROVED',
    });
    expect(await authorize(dbWith(), actor('hospital_admin'), 'hospital.read', r)).toMatchObject({ allow: true });
  });
  test("a doctor's own-schedule grant does not reach another doctor's appointment", async () => {
    const d = await authorize(dbWith(), actor('doctor'), 'appointment.write', res({ doctorId: 'D9' }));
    expect(d).toMatchObject({ allow: false, status: 404 });
  });
  test('own-hospital grants (audit reports) mean the actor’s active hospital, nothing else', async () => {
    const hospital = res({ kind: 'hospital', id: 'H1', patientId: null, doctorId: null });
    expect(await authorize(dbWith(), actor('hospital_admin'), 'audit.report', hospital)).toMatchObject({ allow: true });
    const other = res({ kind: 'hospital', id: 'H2', hospitalId: 'H2', patientId: null, doctorId: null });
    expect(await authorize(dbWith(), actor('hospital_admin'), 'audit.report', other)).toMatchObject({
      allow: false,
      status: 404,
    });
    expect(await authorize(dbWith(), actor('nurse'), 'audit.report', hospital)).toMatchObject({
      allow: false,
      status: 403,
    });
  });
  test('the RLS context carries the active hospital', async () => {
    const d = await authorize(dbWith({ consent: 'G1' }), actor('doctor'), 'encounter.read', res());
    expect(d).toMatchObject({ allow: true, context: { hospitalId: 'H1', authorizedPatientId: 'P1' } });
  });
});

describe('consent and break-glass', () => {
  test('clinical PHI with a covering grant → CONSENT, grant id recorded', async () => {
    const d = await authorize(dbWith({ consent: 'G1' }), actor('doctor'), 'encounter.read', res());
    expect(d).toMatchObject({ allow: true, basis: 'CONSENT', consentGrantId: 'G1' });
  });
  test('no grant → 403 CONSENT_REQUIRED', async () => {
    expect(await authorize(dbWith(), actor('doctor'), 'encounter.read', res())).toMatchObject({
      allow: false,
      code: 'CONSENT_REQUIRED',
    });
  });
  test('no grant but an open break-glass session → BREAK_GLASS', async () => {
    const d = await authorize(dbWith({ breakGlass: 'BG1' }), actor('nurse'), 'encounter.read', res());
    expect(d).toMatchObject({ allow: true, basis: 'BREAK_GLASS', breakGlassId: 'BG1' });
  });
  test('break-glass is not available to pharmacists', async () => {
    expect(
      await authorize(dbWith({ breakGlass: 'BG1' }), actor('pharmacist'), 'prescription.read', res()),
    ).toMatchObject({ allow: false, code: 'CONSENT_REQUIRED' });
  });
  test('non-clinical patient data needs a care relationship with the hospital', async () => {
    const r = res({ kind: 'patient', hospitalId: null, doctorId: null, hospitalStatus: null });
    expect(await authorize(dbWith({ related: false }), actor('receptionist'), 'patient.read', r)).toMatchObject({
      allow: false,
      status: 404,
    });
    expect(await authorize(dbWith({ related: true }), actor('receptionist'), 'patient.read', r)).toMatchObject({
      allow: true,
    });
  });
});

describe('independent practice owner (decision 2026-10-06)', () => {
  const practice = res({ kind: 'hospital', patientId: null, doctorId: null, hospitalId: 'H1' });
  const owner = (over: Partial<ActorContext> = {}) => actor('doctor', { ownedPracticeId: 'H1', ...over });

  test('administers their own practice (profile, staff) with a fresh step-up for changes', async () => {
    expect(await authorize(dbWith(), owner(), 'staff.manage', practice)).toMatchObject({
      allow: false,
      code: 'STEP_UP_REQUIRED',
    });
    for (const action of ['staff.manage', 'staff.read', 'hospital.write', 'hospital.resubmit'] as const)
      expect(await authorize(dbWith(), owner({ stepUpFresh: true }), action, practice)).toMatchObject({ allow: true });
  });
  test('never manages clinicians, even at their own practice', async () => {
    expect(await authorize(dbWith(), owner({ stepUpFresh: true }), 'clinician.manage', practice)).toMatchObject({
      allow: false,
      status: 403,
    });
    expect(await authorize(dbWith(), owner({ stepUpFresh: true }), 'clinician.verify', practice)).toMatchObject({
      allow: false,
      status: 403,
    });
  });
  test('has no administrative rights at another tenant, and ordinary doctors have none', async () => {
    const elsewhere = actor('doctor', {
      ownedPracticeId: 'H9',
      stepUpFresh: true,
      memberships: ['H1', 'H9'],
    });
    expect(await authorize(dbWith(), elsewhere, 'staff.manage', practice)).toMatchObject({ allow: false, status: 403 });
    expect(await authorize(dbWith(), actor('doctor', { stepUpFresh: true }), 'hospital.write', practice)).toMatchObject(
      { allow: false, status: 403 },
    );
  });
  test('ownership does not lift the tenant checks', async () => {
    const pending = res({ kind: 'hospital', patientId: null, doctorId: null, hospitalStatus: 'pending' });
    expect(await authorize(dbWith(), owner({ stepUpFresh: true }), 'staff.manage', pending)).toMatchObject({
      allow: false,
      code: 'HOSPITAL_NOT_APPROVED',
    });
    expect(
      await authorize(dbWith(), owner({ stepUpFresh: true, memberships: [] }), 'staff.manage', practice),
    ).toMatchObject({ allow: false, status: 404 });
  });
});

describe('clinician verification and workspace (§7.0.1)', () => {
  const consented = () => dbWith({ consent: 'G1' });
  test('a doctor awaiting verification does no clinical work, but keeps their own account', async () => {
    const pending = actor('doctor', { clinicianVerified: false });
    expect(await authorize(consented(), pending, 'encounter.write', res({ kind: 'encounter' }))).toMatchObject({
      allow: false,
      status: 403,
      code: 'DOCTOR_NOT_VERIFIED',
    });
    expect(await authorize(consented(), pending, 'prescription.issue', res({ kind: 'prescription' }))).toMatchObject({
      code: 'DOCTOR_NOT_VERIFIED',
    });
    expect(
      await authorize(dbWith(), pending, 'clinician.profile', res({ kind: 'none', hospitalId: null, patientId: null })),
    ).toMatchObject({ allow: true });
  });
  test('specialty actions need the doctor’s own workspace; another tenant is still "not found"', async () => {
    const general = actor('doctor');
    const derm = actor('doctor', { workspace: 'DERMATOLOGY' });
    const enc = res({ kind: 'encounter' });
    expect(await authorize(consented(), general, 'derm.write', enc)).toMatchObject({
      allow: false,
      status: 403,
      code: 'WORKSPACE_MISMATCH',
      message: 'This is done in the Dermatology workspace',
    });
    expect(await authorize(consented(), derm, 'derm.write', enc)).toMatchObject({ allow: true });
    expect(await authorize(consented(), derm, 'dental.write', enc)).toMatchObject({ code: 'WORKSPACE_MISMATCH' });
    // Reads that patients and other clinicians share are not workspace-bound.
    expect(await authorize(consented(), general, 'derm.read', res({ kind: 'patient' }))).toMatchObject({ allow: true });
    expect(
      await authorize(consented(), general, 'derm.write', res({ kind: 'encounter', hospitalId: 'H9' })),
    ).toMatchObject({
      status: 404,
    });
  });
});
