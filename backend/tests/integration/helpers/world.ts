// Synthetic two-hospital world for the adversarial suite: one user of every
// role per hospital (with sessions), and one resource of every kind the policy
// engine resolves. All data is synthetic.
import { randomBytes, randomUUID } from 'node:crypto';
import { seal } from '../../../src/platform/crypto/secretbox.ts';
import type { PrismaClient, Role } from '@prisma/client';
import { createSession, type SessionView } from '../../../src/platform/auth/sessions.ts';
import { csrfFor } from '../../../src/platform/auth/http.ts';

export const STAFF: readonly Role[] = [
  'doctor',
  'nurse',
  'receptionist',
  'billing_staff',
  'pharmacist',
  'lab_technician',
  'hospital_admin',
];
export const ALL_ROLES: readonly Role[] = ['patient', ...STAFF, 'platform_admin', 'super_admin'];

export interface Session {
  userId: string;
  role: Role;
  cookie: string;
  csrf: string;
  session: SessionView;
}

export interface Tenant {
  tag: string;
  hospitalId: string;
  users: Record<Role, Session>;
  ids: Record<string, string>;
}

const uid = (tag: string) => `MV-T${tag}-${randomUUID().slice(0, 6)}`.toUpperCase();

export async function sessionFor(
  su: PrismaClient,
  userId: string,
  role: Role,
  hospitalId: string | null,
  stepUp = true,
): Promise<Session> {
  const { token, session } = await createSession(su, {
    userId,
    role,
    stage: 'ACTIVE',
    stepUp,
    activeHospitalId: hospitalId,
  });
  return { userId, role, session, cookie: `__Host-mv_sid=${token}`, csrf: csrfFor(session.tokenHash) };
}

async function user(su: PrismaClient, role: Role, tag: string) {
  return su.user.create({
    data: {
      userId: uid(tag),
      role,
      email: `${role}.${tag.toLowerCase()}.${randomUUID().slice(0, 4)}@test.invalid`,
      passwordHash: 'x'.repeat(60),
    },
  });
}

export async function buildTenant(su: PrismaClient, tag: string): Promise<Tenant> {
  const hospital = await su.hospital.create({
    data: {
      name: `Synthetic Hospital ${tag}`,
      email: `h${tag.toLowerCase()}@test.invalid`,
      registrationNumber: `ADV-${tag}`,
      status: 'approved',
      emergencyAvailable: true,
    },
  });
  const users = {} as Record<Role, Session>;
  const ids: Record<string, string> = { hospital: hospital.id };

  for (const role of STAFF) {
    const u = await user(su, role, tag);
    await su.hospitalMembership.create({ data: { userId: u.userId, hospitalId: hospital.id, role } });
    users[role] = await sessionFor(su, u.userId, role, hospital.id);
  }
  const doctor = await su.doctor.create({
    data: {
      userId: users.doctor.userId,
      fullName: `Synthetic Doctor ${tag}`,
      email: `doc${tag}@test.invalid`,
      hospitalId: hospital.id,
      status: 'approved',
      degree: 'MBBS',
      professionType: 'MEDICAL_PRACTITIONER',
      specialization: 'General Medicine',
    },
  });
  // A second doctor at the same hospital (IDOR target).
  const otherDocUser = await user(su, 'doctor', tag);
  await su.hospitalMembership.create({
    data: { userId: otherDocUser.userId, hospitalId: hospital.id, role: 'doctor' },
  });
  const otherDoctor = await su.doctor.create({
    data: {
      userId: otherDocUser.userId,
      fullName: `Other Doctor ${tag}`,
      email: `doc2${tag}@test.invalid`,
      hospitalId: hospital.id,
      status: 'approved',
      professionType: 'MEDICAL_PRACTITIONER',
    },
  });
  ids.doctor = doctor.id;
  ids.otherDoctor = otherDoctor.id;
  ids.otherDoctorUser = otherDocUser.userId;
  ids.doctorUser = users.doctor.userId;

  const pu = await su.user.create({
    data: {
      userId: uid(tag),
      role: 'patient',
      email: `patient.${tag.toLowerCase()}@test.invalid`,
      pinHash: 'x'.repeat(60),
    },
  });
  const patient = await su.patient.create({
    data: { userId: pu.userId, fullName: `Synthetic Patient ${tag}`, phone: '+919800000000', healthInfo: {} },
  });
  users.patient = await sessionFor(su, pu.userId, 'patient', null);
  ids.patient = patient.id;
  ids.patientUser = pu.userId;

  for (const role of ['platform_admin', 'super_admin'] as const) {
    const u = await user(su, role, tag);
    users[role] = await sessionFor(su, u.userId, role, null);
  }

  const appt = await su.appointment.create({
    data: {
      patientId: patient.id,
      doctorId: doctor.id,
      hospitalId: hospital.id,
      startsAt: new Date('2026-11-02T04:00:00Z'),
      endsAt: new Date('2026-11-02T04:30:00Z'),
      status: 'completed',
    },
  });
  ids.appointment = appt.id;
  ids.prescription = (
    await su.prescription.create({ data: { patientId: patient.id, doctorId: doctor.id, hospitalId: hospital.id } })
  ).id;
  ids.consultation_note = (
    await su.consultationNote.create({
      data: { appointmentId: appt.id, patientId: patient.id, doctorId: doctor.id, hospitalId: hospital.id },
    })
  ).id;
  ids.invoice = (
    await su.invoice.create({
      data: {
        patientId: patient.id,
        doctorId: doctor.id,
        hospitalId: hospital.id,
        financialYear: '2026-27',
        invoiceNumber: `ADV-${tag}-1`,
        status: 'sent',
      },
    })
  ).id;
  ids.lab_order = (
    await su.labOrder.create({
      data: { id: `LAB-ADV${tag}`, patientId: patient.id, doctorId: doctor.id, hospitalId: hospital.id, tests: [] },
    })
  ).id;
  ids.lab_report = (
    await su.labReport.create({
      data: {
        id: `RPT-ADV${tag}`,
        patientId: patient.id,
        hospitalId: hospital.id,
        labOrderId: ids.lab_order,
        testName: 'CBC',
      },
    })
  ).id;
  const ward = await su.ward.create({
    data: { hospitalId: hospital.id, name: `Ward ${tag}`, type: 'general', totalBeds: 1 },
  });
  ids.ward = ward.id;
  ids.bed = (await su.bed.create({ data: { wardId: ward.id, hospitalId: hospital.id, bedNumber: `${tag}-001` } })).id;
  ids.pharmacy_item = (await su.pharmacyItem.create({ data: { hospitalId: hospital.id, name: 'Synthetic item' } })).id;
  ids.insurance_claim = (
    await su.insuranceClaim.create({ data: { hospitalId: hospital.id, tpaName: 'TPA', policyNumber: `P-${tag}` } })
  ).id;
  ids.department = (await su.hospitalDepartment.create({ data: { hospitalId: hospital.id, name: `Dept ${tag}` } })).id;
  ids.doctor_invite = (
    await su.doctorInvite.create({
      data: {
        hospitalId: hospital.id,
        fullName: 'Invitee',
        email: `inv${tag}@test.invalid`,
        phone: '+919811111111',
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    })
  ).id;
  ids.staff = (
    await su.hospitalStaff.create({
      data: { hospitalId: hospital.id, fullName: 'Staff', role: 'nurse', phone: '+919822222222' },
    })
  ).id;
  ids.medical_record = (
    await su.medicalRecord.create({
      data: { patientId: patient.id, title: 'Doc', sha256: '0'.repeat(64), legacyDocumentUnavailable: true },
    })
  ).id;
  // Empty encrypted files (a real data key, no chunks) behind the Phase 6 records.
  const fixtureFile = (n: number, parentId?: string) => {
    const publicId = `f_fx${tag}${n}${randomUUID().slice(0, 8)}`;
    const wrapped = seal(randomBytes(32), `file-dek:${publicId}`);
    return su.fileObject.create({
      data: {
        publicId,
        hospitalId: hospital.id,
        patientId: patient.id,
        filename: 'fixture.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 0n,
        sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        chunkCount: 0,
        dekCiphertext: new Uint8Array(wrapped.ciphertext),
        kekId: wrapped.keyId,
        scanStatus: 'CLEAN',
        createdBy: pu.userId,
        ...(parentId && { kind: 'THUMBNAIL' as const, parentId }),
      },
    });
  };
  ids.clinical_document = (
    await su.clinicalDocument.create({
      data: {
        patientId: patient.id,
        hospitalId: hospital.id,
        fileId: (await fixtureFile(1)).id,
        source: 'CLINICIAN_UPLOAD',
        title: 'Fixture document',
        createdBy: users.doctor.userId,
      },
    })
  ).id;
  const imageFile = await fixtureFile(2);
  ids.clinical_image = (
    await su.clinicalImage.create({
      data: {
        patientId: patient.id,
        hospitalId: hospital.id,
        appointmentId: appt.id,
        fileId: imageFile.id,
        thumbnailFileId: (await fixtureFile(3, imageFile.id)).id,
        region: 'Left forearm',
        laterality: 'LEFT',
        imageType: 'OVERVIEW',
        capturedAt: new Date('2026-11-02T04:10:00Z'),
        photographerUserId: users.doctor.userId,
      },
    })
  ).id;
  ids.erasure_request = (
    await su.erasureRequest.create({
      data: {
        patientId: patient.id,
        hospitalId: hospital.id,
        requestedBy: pu.userId,
        scope: 'Fixture scope text',
        reason: 'Fixture reason text',
        status: 'WITHDRAWN',
      },
    })
  ).id;
  ids.medication_reminder = (
    await su.medicationReminder.create({
      data: { patientUserId: pu.userId, patientId: patient.id, medicineName: 'Synthetic', frequency: 'OD' },
    })
  ).id;
  ids.rating = (
    await su.rating.create({
      data: { patientId: patient.id, doctorId: doctor.id, appointmentId: appt.id, hospitalId: hospital.id, stars: 5 },
    })
  ).id;
  // One clock reading: separate Date.now() calls made the session a millisecond longer than
  // the 60-minute cap (break_glass_sessions_expiry_chk) whenever the clock ticked between them.
  const now = Date.now();
  ids.break_glass = (
    await su.breakGlassSession.create({
      data: {
        hospitalId: hospital.id,
        actorUserId: users.nurse.userId,
        patientId: patient.id,
        reasonCode: 'OTHER',
        reasonText: 'synthetic fixture session for tests',
        startedAt: new Date(now - 7_200_000),
        expiresAt: new Date(now - 3_600_000),
        endedAt: new Date(now - 3_600_000),
        reviewDueAt: new Date(now + 86_400_000),
      },
    })
  ).id;
  ids.consent_grant = (
    await su.consentGrant.create({
      data: {
        patientId: patient.id,
        granteeUserId: otherDocUser.userId,
        categories: ['ENCOUNTERS'],
        purpose: 'TREATMENT',
        grantedBy: pu.userId,
      },
    })
  ).id;
  ids.user = otherDocUser.userId;
  // Phase 9 clinical core.
  const encounter = await su.encounter.create({
    data: {
      hospitalId: hospital.id,
      patientId: patient.id,
      clinicianId: doctor.id,
      appointmentId: appt.id,
      workspace: 'GENERAL',
      type: 'NEW',
      formDefinitionId: 'general.encounter',
      formDefinitionVersion: 1,
      createdBy: users.doctor.userId,
    },
  });
  ids.encounter = encounter.id;
  ids.follow_up = (
    await su.followUp.create({
      data: {
        hospitalId: hospital.id,
        patientId: patient.id,
        encounterId: encounter.id,
        workspace: 'GENERAL',
        dueDate: new Date('2026-12-01T00:00:00Z'),
        purpose: 'Synthetic follow-up',
        createdBy: users.doctor.userId,
      },
    })
  ).id;
  ids.patient_allergy = (
    await su.patientAllergy.create({
      data: {
        patientId: patient.id,
        hospitalId: hospital.id,
        substanceText: 'Synthetic substance',
        recordedBy: users.doctor.userId,
      },
    })
  ).id;
  ids.diet_plan = (
    await su.nutritionDietPlan.create({
      data: { hospitalId: hospital.id, patientId: patient.id, createdBy: users.doctor.userId },
    })
  ).id;
  ids.rehab_plan = (
    await su.physioRehabPlan.create({
      data: { hospitalId: hospital.id, patientId: patient.id, createdBy: users.doctor.userId },
    })
  ).id;
  ids.psych_treatment_plan = (
    await su.psychTreatmentPlan.create({
      data: { hospitalId: hospital.id, patientId: patient.id, createdBy: users.doctor.userId },
    })
  ).id;
  ids.psych_safety_plan = (
    await su.psychSafetyPlan.create({
      data: { hospitalId: hospital.id, patientId: patient.id, createdBy: users.doctor.userId },
    })
  ).id;
  ids.derm_lesion = (
    await su.dermLesion.create({
      data: {
        hospitalId: hospital.id,
        patientId: patient.id,
        label: 'L1',
        region: 'forearm',
        side: 'LEFT',
        firstEncounterId: encounter.id,
        createdBy: users.doctor.userId,
      },
    })
  ).id;
  return { tag, hospitalId: hospital.id, users, ids };
}
