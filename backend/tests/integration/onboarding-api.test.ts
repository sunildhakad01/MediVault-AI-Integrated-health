// Phase 10f: clinician onboarding → workspace routing (brief §7.0.1) and application documents
// (N-32) through the API on mv_app: the seeded specialty → workspace map (platform admins edit it
// with step-up, audited; unmapped specialties fail closed to GENERAL and are listed); a doctor the
// hospital registers is pending until they complete the first-login wizard and the hospital
// verifies it (step-up, consistency of profession and workspace); unverified doctors do no
// clinical work; specialty endpoints check the doctor's workspace; documents are stored in the
// file store, withdrawn never deleted, read by the reviewing admins only.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import request from 'supertest';
import sharp from 'sharp';
import { startTestDb, type TestDb } from './helpers/db.ts';
import { buildTenant, sessionFor, type Session, type Tenant } from './helpers/world.ts';
import { grantConsent } from '../../src/platform/consent/grants.ts';

process.env.MV_KEK = randomBytes(32).toString('base64');
process.env.REDIS_URL = ''; // empty = unset; Prisma's .env loading only fills missing variables
const require = createRequire(import.meta.url);

// A stand-in clamd that finds every upload clean (the scanner itself is tested in file-store).
let clamd: Server;
const startClamd = (): Promise<number> => {
  clamd = createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length >= 4 && buf.subarray(-4).readUInt32BE(0) === 0) socket.end('stream: OK\0');
    });
  });
  return new Promise((resolve) =>
    clamd.listen(0, '127.0.0.1', () => resolve((clamd.address() as { port: number }).port)),
  );
};

let db: TestDb;
let A: Tenant;
let B: Tenant;
let app: unknown;

const as = (who: Session, method: 'get' | 'post' | 'put', path: string) => {
  const agent = request(app as never);
  return agent[method](path)
    .set('Cookie', who.cookie)
    .set('X-CSRF-Token', who.csrf)
    .set('Idempotency-Key', randomUUID());
};
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj << /Title (${text}) >> endobj\n%%EOF\n`);
const png = () =>
  sharp({ create: { width: 300, height: 100, channels: 3, background: '#ffffff' } })
    .png()
    .toBuffer();

let doctorId = '';
let doctorUser = '';
let doctor: Session;

beforeAll(async () => {
  process.env.CLAMAV_HOST = '127.0.0.1';
  process.env.CLAMAV_PORT = String(await startClamd());
  process.env.CLAMAV_TIMEOUT_MS = '3000';
  db = await startTestDb();
  process.env.DATABASE_URL = db.urlFor('mv_app');
  A = await buildTenant(db.su, 'A');
  B = await buildTenant(db.su, 'B');
  app = require('../../src/app.js');
}, 300_000);

afterAll(async () => {
  await db?.stop();
  clamd?.close();
});

describe('specialty → workspace map', () => {
  test('seeded by the brief’s rule; unmapped specialties are listed and fail closed to GENERAL', async () => {
    await db.su.doctor.update({ where: { id: A.ids.otherDoctor as string }, data: { specialization: 'Trichology' } });
    const res = await as(A.users.platform_admin, 'get', '/api/v1/platform/specialties');
    expect(res.status).toBe(200);
    const ws = (name: string) =>
      res.body.data.mappings.find((m: { specialty: string }) => m.specialty === name)?.workspace;
    expect([
      ws('Clinical Nutrition'),
      ws('Dermatology, Venereology & Leprosy'),
      ws('Oral & Maxillofacial Surgery'),
      ws('Counselling Psychology'),
      ws('Psychiatry'),
      ws('Sports Physiotherapy'),
    ]).toEqual(['NUTRITION', 'DERMATOLOGY', 'DENTISTRY', 'PSYCHOLOGY', 'GENERAL', 'PHYSIOTHERAPY']);
    expect(res.body.data.unmapped).toEqual(
      expect.arrayContaining([{ specialty: 'Trichology', doctors: 1, suggested: 'GENERAL' }]),
    );
    // Hospital staff cannot read or change it.
    expect((await as(A.users.hospital_admin, 'get', '/api/v1/platform/specialties')).status).toBe(403);
  });

  test('platform admins map a specialty (step-up, audited); the doctor’s workspace follows at once', async () => {
    const stale = await sessionFor(db.su, A.users.platform_admin.userId, 'platform_admin', null, false);
    const refused = await as(stale, 'post', '/api/v1/platform/specialties').send({
      specialty: 'Trichology',
      workspace: 'DERMATOLOGY',
    });
    expect(refused.body.error.code).toBe('STEP_UP_REQUIRED');
    const added = await as(A.users.platform_admin, 'post', '/api/v1/platform/specialties').send({
      specialty: 'Trichology',
      workspace: 'DERMATOLOGY',
    });
    expect(added.status).toBe(201);
    expect(added.body.data).toMatchObject({
      specialty: 'Trichology',
      workspace: 'DERMATOLOGY',
      doctors: 1,
      seeded: false,
    });
    const remap = await as(A.users.platform_admin, 'put', `/api/v1/platform/specialties/${added.body.data.id}`).send({
      version: 1,
      workspace: 'GENERAL',
      reason: 'Trichology is seen in general clinics here',
    });
    expect(remap.body.data).toMatchObject({ workspace: 'GENERAL', version: 2 });
    expect(await db.su.adminAudit.count({ where: { action: { in: ['specialty.map', 'specialty.remap'] } } })).toBe(2);
    const other = await sessionFor(db.su, A.ids.otherDoctorUser as string, 'doctor', A.hospitalId);
    expect((await as(other, 'get', '/api/v1/auth/me')).body.data.user.workspace).toBe('GENERAL');
  });
});

describe('onboarding: register → wizard → verification', () => {
  test('a doctor the hospital registers is pending; accepting the invitation gives no clinical access yet', async () => {
    const tag = randomUUID().slice(0, 6);
    const reg = await as(A.users.hospital_admin, 'post', '/api/v1/hospitals/me/doctors').send({
      fullName: 'Synthetic Onboarding Doctor',
      email: `onb.${tag}@test.invalid`,
      phone: `+9198${String(Date.now()).slice(-8)}`,
      medicalCouncil: 'Synthetic Medical Council',
      medicalCouncilRegNo: `SMC-${tag}`,
      degree: 'MBBS, MD',
      specialization: 'General Medicine',
      consultationFeePaise: 60000,
      department: 'Medicine',
    });
    expect(reg.status, JSON.stringify(reg.body.error)).toBe(201);
    expect(reg.body.data).toMatchObject({ status: 'pending_hospital', professionType: 'MEDICAL_PRACTITIONER' });
    doctorId = reg.body.data.id;
    // The invitation is accepted (as /invites/accept does): account, membership, profile linked.
    const user = await db.su.user.create({
      data: { userId: `MV-ONB-${tag}`, role: 'doctor', email: `onb.${tag}@test.invalid`, isEmailVerified: true },
    });
    doctorUser = user.userId;
    await db.su.hospitalMembership.create({ data: { userId: doctorUser, hospitalId: A.hospitalId, role: 'doctor' } });
    await db.su.doctor.update({ where: { id: doctorId }, data: { userId: doctorUser } });
    doctor = await sessionFor(db.su, doctorUser, 'doctor', A.hospitalId);
    await grantConsent(db.su, {
      patientId: A.ids.patient as string,
      granteeUserId: doctorUser,
      actorUserId: A.ids.patientUser as string,
    });

    const me = (await as(doctor, 'get', '/api/v1/auth/me')).body.data.user;
    expect(me).toMatchObject({ clinicianVerified: false, workspace: 'GENERAL' });
    const appt = await db.su.appointment.create({
      data: {
        patientId: A.ids.patient as string,
        doctorId,
        hospitalId: A.hospitalId,
        startsAt: new Date('2026-10-20T04:00:00Z'),
        endsAt: new Date('2026-10-20T04:30:00Z'),
        status: 'confirmed',
      },
    });
    const enc = await as(doctor, 'post', '/api/v1/encounters').send({ appointmentId: appt.id });
    expect(enc.body.error.code).toBe('DOCTOR_NOT_VERIFIED');
  });

  test('the wizard: controlled specialty, the workspace it opens, what is missing; documents and signature', async () => {
    let w = (await as(doctor, 'get', '/api/v1/doctors/me/onboarding')).body.data;
    expect(w).toMatchObject({
      status: 'pending_hospital',
      editable: true,
      hospital: { id: A.hospitalId, independent: false },
    });
    expect(w.missing).toEqual([
      'Specialty from the list',
      'Signature image',
      'Council registration certificate (upload)',
    ]);
    const base = {
      fullName: 'Synthetic Onboarding Doctor',
      degree: 'MBBS, MD',
      medicalCouncil: 'Synthetic Medical Council',
      medicalCouncilRegNo: w.profile.medicalCouncilRegNo,
      hprId: '71-1234-5678-9012',
      department: 'Medicine',
      experienceYears: 6,
      languagesSpoken: ['Hindi', 'English'],
      consultationModes: ['IN_PERSON', 'TELE'],
      consultationFeePaise: 60000,
      bio: 'Synthetic profile',
    };
    const offList = await as(doctor, 'put', '/api/v1/doctors/me/onboarding').send({
      ...base,
      version: w.version,
      specialization: 'Space Medicine',
    });
    expect(offList.body.error.message).toBe('Choose the specialty from the list');
    // Dentistry for a medical practitioner: saved, but the consistency problem is shown now.
    const dental = await as(doctor, 'put', '/api/v1/doctors/me/onboarding').send({
      ...base,
      version: w.version,
      specialization: 'dentistry',
    });
    expect(dental.status, JSON.stringify(dental.body.error)).toBe(200);
    w = dental.body.data;
    expect(w.profile.specialization).toBe('Dentistry');
    expect(w.workspace).toMatchObject({ workspace: 'DENTISTRY', mapped: true });
    expect(w.workspace.problem).toMatch(
      /needs a dental surgeon; this clinician is registered as a medical practitioner/,
    );
    const early = await as(doctor, 'post', '/api/v1/doctors/me/onboarding/submit').send({ version: w.version });
    expect(early.body.error).toMatchObject({
      code: 'ONBOARDING_INCOMPLETE',
      details: { missing: ['Signature image', 'Council registration certificate (upload)'] },
    });

    const sig = await as(doctor, 'post', '/api/v1/doctors/me/signature').attach('file', await png(), 'signature.png');
    expect(sig.status, JSON.stringify(sig.body.error)).toBe(200);
    const notReg = await as(doctor, 'post', '/api/v1/doctors/me/documents')
      .field('kind', 'DEGREE_CERTIFICATE')
      .attach('file', pdf('degree'), 'degree.pdf');
    expect(notReg.status).toBe(201);
    const wrong = await as(doctor, 'post', '/api/v1/doctors/me/documents')
      .field('kind', 'REGISTRATION_CERTIFICATE')
      .attach('file', pdf('wrong'), 'wrong.pdf');
    const withdrawn = await as(doctor, 'post', `/api/v1/doctors/me/documents/${wrong.body.data.id}/withdraw`).send({
      version: 1,
    });
    expect(withdrawn.body.data.withdrawnAt).toEqual(expect.any(String));
    await expect(db.su.applicationDocument.delete({ where: { id: wrong.body.data.id } })).rejects.toThrow(
      /never deleted/,
    );
    const reg = await as(doctor, 'post', '/api/v1/doctors/me/documents')
      .field('kind', 'REGISTRATION_CERTIFICATE')
      .attach('file', pdf('registration'), 'smc.pdf');
    expect(reg.body.data).toMatchObject({
      kind: 'REGISTRATION_CERTIFICATE',
      label: 'Council registration certificate',
      mimeType: 'application/pdf',
    });
    w = (await as(doctor, 'get', '/api/v1/doctors/me/onboarding')).body.data;
    expect(w.missing).toEqual([]);
    expect(w.documents.map((d: { kind: string }) => d.kind)).toEqual([
      'DEGREE_CERTIFICATE',
      'REGISTRATION_CERTIFICATE',
    ]);
    const submitted = await as(doctor, 'post', '/api/v1/doctors/me/onboarding/submit').send({ version: w.version });
    expect(submitted.body.data).toMatchObject({ status: 'pending_hospital', submittedAt: expect.any(String) });
    // The file is in the encrypted store, not the doctor row.
    const row = await db.su.doctor.findUniqueOrThrow({ where: { id: doctorId } });
    expect(row.signatureFileId).toEqual(expect.any(String));
    expect(row.digitalSignatureUrl).toBeNull();
  });

  test('verification: step-up, profession / workspace consistency, then clinical work in that workspace only', async () => {
    const admin = A.users.hospital_admin;
    const review = (await as(admin, 'get', `/api/v1/hospitals/me/doctors/${doctorId}/onboarding`)).body.data;
    expect(review).toMatchObject({ hasSignature: true, workspace: { workspace: 'DENTISTRY' } });
    const docId = review.documents.find((d: { kind: string }) => d.kind === 'REGISTRATION_CERTIFICATE').id;
    const file = await as(admin, 'get', `/api/v1/hospitals/me/doctors/${doctorId}/documents/${docId}/file`).buffer(
      true,
    );
    expect(file.status).toBe(200);
    expect(String(file.body)).toContain('registration');
    // Another hospital cannot reach the doctor or the document.
    expect(
      (await as(B.users.hospital_admin, 'get', `/api/v1/hospitals/me/doctors/${doctorId}/onboarding`)).status,
    ).toBe(404);

    const stale = await sessionFor(db.su, admin.userId, 'hospital_admin', A.hospitalId, false);
    expect(
      (await as(stale, 'post', `/api/v1/hospitals/me/doctors/${doctorId}/verify`).send({ decision: 'approve' })).body
        .error.code,
    ).toBe('STEP_UP_REQUIRED');
    const mismatch = await as(admin, 'post', `/api/v1/hospitals/me/doctors/${doctorId}/verify`).send({
      decision: 'approve',
    });
    expect(mismatch.body.error).toMatchObject({
      code: 'PROFESSION_WORKSPACE_MISMATCH',
      details: { workspace: 'DENTISTRY' },
    });
    const rejected = await as(admin, 'post', `/api/v1/hospitals/me/doctors/${doctorId}/verify`).send({
      decision: 'reject',
      reason: 'Specialty does not match the registration — correct it',
    });
    expect(rejected.body.data.status).toBe('rejected');

    // The doctor corrects the specialty and submits again.
    let w = (await as(doctor, 'get', '/api/v1/doctors/me/onboarding')).body.data;
    expect(w).toMatchObject({
      status: 'rejected',
      editable: true,
      rejectionReason: 'Specialty does not match the registration — correct it',
    });
    w = (
      await as(doctor, 'put', '/api/v1/doctors/me/onboarding').send({
        ...w.profile,
        version: w.version,
        specialization: 'Dermatology',
        professionType: undefined,
        hprId: w.profile.hprId,
        subspecialty: null,
      })
    ).body.data;
    expect(w.workspace).toMatchObject({ workspace: 'DERMATOLOGY', problem: null });
    expect(
      (await as(doctor, 'post', '/api/v1/doctors/me/onboarding/submit').send({ version: w.version })).body.data.status,
    ).toBe('pending_hospital');
    const ok = await as(admin, 'post', `/api/v1/hospitals/me/doctors/${doctorId}/verify`).send({ decision: 'approve' });
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
    expect(ok.body.data.status).toBe('approved');
    // Registration and both decisions are in the admin audit, by the hospital administrator, with the reason.
    expect(
      await db.su.adminAudit.findMany({
        where: { targetType: 'doctor', targetId: doctorId },
        orderBy: { seq: 'asc' },
        select: { action: true, actorUserId: true, actingHospitalId: true, reason: true },
      }),
    ).toEqual([
      { action: 'doctor.register', actorUserId: admin.userId, actingHospitalId: A.hospitalId, reason: null },
      {
        action: 'doctor.reject',
        actorUserId: admin.userId,
        actingHospitalId: A.hospitalId,
        reason: 'Specialty does not match the registration — correct it',
      },
      { action: 'doctor.approve', actorUserId: admin.userId, actingHospitalId: A.hospitalId, reason: null },
    ]);
    // Registration details are now changed by the hospital only.
    const late = (await as(doctor, 'get', '/api/v1/doctors/me/onboarding')).body.data;
    expect(late.editable).toBe(false);
    expect(
      (
        await as(doctor, 'put', '/api/v1/doctors/me/onboarding').send({
          ...late.profile,
          version: late.version,
          professionType: undefined,
        })
      ).body.error.code,
    ).toBe('ONBOARDING_CLOSED');

    // Clinical work now, in the Dermatology workspace only.
    expect((await as(doctor, 'get', '/api/v1/auth/me')).body.data.user).toMatchObject({
      clinicianVerified: true,
      workspace: 'DERMATOLOGY',
    });
    const appt = await db.su.appointment.findFirstOrThrow({ where: { doctorId } });
    const enc = await as(doctor, 'post', '/api/v1/encounters').send({ appointmentId: appt.id });
    expect(enc.status, JSON.stringify(enc.body.error)).toBe(201);
    expect(enc.body.data).toMatchObject({ workspace: 'DERMATOLOGY', form: { id: 'derm.encounter' } });
    expect((await as(doctor, 'get', `/api/v1/derm/encounters/${enc.body.data.id}/lesions`)).status).toBe(200);
    const other = await as(doctor, 'get', `/api/v1/dental/encounters/${enc.body.data.id}/odontogram`);
    expect(other.body.error).toMatchObject({
      code: 'WORKSPACE_MISMATCH',
      message: 'This is done in the Dentistry workspace',
    });
  });
});

describe('platform approval', () => {
  test('a platform administrator cannot approve a profession that does not fit the workspace', async () => {
    const user = await db.su.user.create({
      data: { email: `solo.${randomUUID()}@test.mv`, role: 'doctor', isEmailVerified: true },
    });
    const solo = await db.su.doctor.create({
      data: {
        userId: user.userId,
        fullName: 'Synthetic Solo Dentist',
        email: user.email as string,
        specialization: 'Dentistry',
        professionType: 'MEDICAL_PRACTITIONER',
        status: 'pending_admin',
      },
    });
    const path = `/api/v1/platform/doctors/${solo.id}/decision`;
    const refused = await as(A.users.platform_admin, 'post', path).send({ decision: 'approve' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({
      code: 'PROFESSION_WORKSPACE_MISMATCH',
      message: 'The Dentistry workspace needs a dental surgeon; this clinician is registered as a medical practitioner',
    });
    expect((await db.su.doctor.findUniqueOrThrow({ where: { id: solo.id } })).status).toBe('pending_admin');
    await db.su.doctor.update({ where: { id: solo.id }, data: { professionType: 'DENTAL_SURGEON' } });
    const ok = await as(A.users.platform_admin, 'post', path).send({ decision: 'approve' });
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
    expect(ok.body.data.status).toBe('approved');
  });
});

describe('application documents (N-32)', () => {
  test('a hospital files documents; the platform reviews them; nobody else reads them', async () => {
    const admin = A.users.hospital_admin;
    const up = await as(admin, 'post', '/api/v1/hospitals/me/documents')
      .field('kind', 'ESTABLISHMENT_REGISTRATION')
      .attach('file', pdf('establishment'), 'cea.pdf');
    expect(up.status, JSON.stringify(up.body.error)).toBe(201);
    expect(
      (await as(admin, 'get', '/api/v1/hospitals/me/documents')).body.data.map((d: { id: string }) => d.id),
    ).toEqual([up.body.data.id]);
    expect((await as(B.users.hospital_admin, 'get', '/api/v1/hospitals/me/documents')).body.data).toEqual([]);

    const list = (await as(A.users.platform_admin, 'get', `/api/v1/platform/hospitals/${A.hospitalId}/documents`)).body
      .data;
    expect(list.map((d: { owner: string; kind: string }) => [d.owner, d.kind])).toEqual(
      expect.arrayContaining([
        ['HOSPITAL', 'ESTABLISHMENT_REGISTRATION'],
        ['DOCTOR', 'REGISTRATION_CERTIFICATE'],
      ]),
    );
    const file = await as(
      A.users.platform_admin,
      'get',
      `/api/v1/platform/hospitals/${A.hospitalId}/documents/${up.body.data.id}/file`,
    ).buffer(true);
    expect(file.status).toBe(200);
    expect(String(file.body)).toContain('establishment');
    expect((await as(A.users.doctor, 'get', `/api/v1/platform/hospitals/${A.hospitalId}/documents`)).status).toBe(403);
    // Platform roles read application files only — not clinical files.
    const imageFile = await db.su.clinicalImage.findUniqueOrThrow({ where: { id: A.ids.clinical_image as string } });
    expect((await as(A.users.platform_admin, 'get', `/api/v1/clinical-images/${imageFile.id}/file`)).status).toBe(403);
  });
});
