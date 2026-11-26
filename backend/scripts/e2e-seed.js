/* Seeds deterministic E2E test users/data directly via Prisma. Idempotent.
 * Credentials come from SEED_USER_PIN (patient) and SEED_USER_PASSWORD (doctor,
 * admin) and are never printed. Staff confirm a new browser with the e-mailed code (Mailpit). */
require('dotenv').config({ path: __dirname + '/../.env' });
// Fixtures span tenants: use the owner connection (the API runs as mv_app under RLS).
if (process.env.MIGRATION_DATABASE_URL) process.env.DATABASE_URL = process.env.MIGRATION_DATABASE_URL;
const prisma = require('../src/config/prisma');
const { hashSecret, passwordProblem, pinProblem } = require('../src/platform/auth/credentials.ts');

(async () => {
  const pin = process.env.SEED_USER_PIN || '';
  const password = process.env.SEED_USER_PASSWORD || '';
  if (pinProblem(pin) || passwordProblem(password)) throw new Error('Set SEED_USER_PIN and SEED_USER_PASSWORD (see docs/generated/env.md)');
  const pinHash = await hashSecret(pin);
  const passwordHash = await hashSecret(password);

  const upsertUser = (email, role, extra = {}) => {
    const credential = role === 'patient' ? { pinHash, pinLength: '6', mustResetPin: false } : { passwordHash, passwordChangedAt: new Date(), sessionPinHash: null };
    return prisma.user.upsert({
      where: { email },
      update: { ...credential, isActive: true, isBlocked: false, failedLoginAttempts: 0, lockedUntil: null },
      create: { email, isEmailVerified: true, role, ...credential, ...extra },
    });
  };

  const pUser = await upsertUser('e2e.patient@test.mv', 'patient');
  const dUser = await upsertUser('e2e.doctor@test.mv', 'doctor');
  const aUser = await upsertUser('e2e.admin@test.mv', 'super_admin', { firstName: 'E2E', lastName: 'Admin' });
  const hUser = await upsertUser('e2e.hadmin@test.mv', 'hospital_admin', { firstName: 'E2E', lastName: 'Hospital Admin' });
  // A synthetic dietitian: encounters open in the NUTRITION workspace (Phase 10a).
  const nUser = await upsertUser('e2e.dietitian@test.mv', 'doctor');
  // A synthetic physiotherapist: encounters open in the PHYSIOTHERAPY workspace (Phase 10b).
  const tUser = await upsertUser('e2e.physio@test.mv', 'doctor');
  // A synthetic clinical psychologist: encounters open in the PSYCHOLOGY workspace (Phase 10c).
  const yUser = await upsertUser('e2e.psych@test.mv', 'doctor');
  // A synthetic dermatologist: encounters open in the DERMATOLOGY workspace (Phase 10d).
  const mUser = await upsertUser('e2e.derm@test.mv', 'doctor');
  // A synthetic dental surgeon: encounters open in the DENTISTRY workspace (Phase 10e).
  const oUser = await upsertUser('e2e.dentist@test.mv', 'doctor');
  // A doctor the hospital registered who has not completed onboarding (Phase 10f journey).
  const wUser = await upsertUser('e2e.newdoc@test.mv', 'doctor');
  // Hospital staff for the Phase 13 operations journeys (walk-in, vitals, billing).
  const rUser = await upsertUser('e2e.reception@test.mv', 'receptionist', { firstName: 'E2E', lastName: 'Reception' });
  const sUser = await upsertUser('e2e.nurse@test.mv', 'nurse', { firstName: 'E2E', lastName: 'Nurse' });
  const bUser = await upsertUser('e2e.billing@test.mv', 'billing_staff', { firstName: 'E2E', lastName: 'Billing' });
  const staffIds = [dUser.userId, aUser.userId, hUser.userId, nUser.userId, tUser.userId, yUser.userId, mUser.userId, oUser.userId, wUser.userId, rUser.userId, sUser.userId, bUser.userId];
  // Authenticator factors are no longer used at sign-in (DECISIONS 2026-11-25); old rows stay switched off.
  await prisma.mfaFactor.updateMany({ where: { userId: { in: staffIds }, disabledAt: null }, data: { disabledAt: new Date() } });
  await prisma.recoveryCode.updateMany({ where: { userId: { in: staffIds }, usedAt: null }, data: { usedAt: new Date() } });

  let patient = await prisma.patient.findFirst({ where: { userId: pUser.userId } });
  if (!patient) {
    patient = await prisma.patient.create({
      data: {
        userId: pUser.userId, fullName: 'E2E Patient', dob: new Date('1986-03-01'),
        phone: '+919812345670', gender: 'female', bloodGroup: 'B+', city: 'Indore', state: 'MP',
        healthInfo: { allergies: ['penicillin'], currentMedications: ['warfarin'], chronicConditions: ['hypertension'] },
      },
    });
  } else {
    patient = await prisma.patient.update({
      where: { id: patient.id },
      data: { dob: new Date('1986-03-01'), healthInfo: { allergies: ['penicillin'], currentMedications: ['warfarin'], chronicConditions: ['hypertension'] } },
    });
  }

  const hospital = await prisma.hospital.upsert({
    where: { registrationNumber: 'E2E-HOSP-0001' },
    update: { status: 'approved', isActive: true, emergencyAvailable: true },
    create: {
      emergencyAvailable: true,
      name: 'E2E Test Hospital (synthetic)', email: 'e2e.hospital@test.mv', registrationNumber: 'E2E-HOSP-0001',
      city: 'Indore', state: 'MP', pincode: '452001', phone: '+917312345670', status: 'approved', isActive: true,
    },
  });

  await prisma.hospitalMembership.upsert({
    where: { userId_hospitalId: { userId: dUser.userId, hospitalId: hospital.id } },
    update: { status: 'ACTIVE', role: 'doctor' },
    create: { userId: dUser.userId, hospitalId: hospital.id, role: 'doctor' },
  });

  await prisma.hospitalMembership.upsert({
    where: { userId_hospitalId: { userId: hUser.userId, hospitalId: hospital.id } },
    update: { status: 'ACTIVE', role: 'hospital_admin' },
    create: { userId: hUser.userId, hospitalId: hospital.id, role: 'hospital_admin' },
  });

  for (const [u, role] of [[rUser, 'receptionist'], [sUser, 'nurse'], [bUser, 'billing_staff']]) {
    await prisma.hospitalMembership.upsert({
      where: { userId_hospitalId: { userId: u.userId, hospitalId: hospital.id } },
      update: { status: 'ACTIVE', role },
      create: { userId: u.userId, hospitalId: hospital.id, role },
    });
  }

  await prisma.hospitalMembership.upsert({
    where: { userId_hospitalId: { userId: nUser.userId, hospitalId: hospital.id } },
    update: { status: 'ACTIVE', role: 'doctor' },
    create: { userId: nUser.userId, hospitalId: hospital.id, role: 'doctor' },
  });
  await prisma.hospitalMembership.upsert({
    where: { userId_hospitalId: { userId: tUser.userId, hospitalId: hospital.id } },
    update: { status: 'ACTIVE', role: 'doctor' },
    create: { userId: tUser.userId, hospitalId: hospital.id, role: 'doctor' },
  });
  await prisma.hospitalMembership.upsert({
    where: { userId_hospitalId: { userId: yUser.userId, hospitalId: hospital.id } },
    update: { status: 'ACTIVE', role: 'doctor' },
    create: { userId: yUser.userId, hospitalId: hospital.id, role: 'doctor' },
  });
  await prisma.hospitalMembership.upsert({
    where: { userId_hospitalId: { userId: mUser.userId, hospitalId: hospital.id } },
    update: { status: 'ACTIVE', role: 'doctor' },
    create: { userId: mUser.userId, hospitalId: hospital.id, role: 'doctor' },
  });
  await prisma.hospitalMembership.upsert({
    where: { userId_hospitalId: { userId: oUser.userId, hospitalId: hospital.id } },
    update: { status: 'ACTIVE', role: 'doctor' },
    create: { userId: oUser.userId, hospitalId: hospital.id, role: 'doctor' },
  });
  const dentist = await prisma.doctor.upsert({
    where: { userId: oUser.userId },
    update: { hospitalId: hospital.id, specialization: 'Dentistry', professionType: 'DENTAL_SURGEON', status: 'approved', isApproved: true },
    create: {
      userId: oUser.userId, fullName: 'E2E Dentist', email: 'e2e.dentist@test.mv', degree: 'BDS',
      specialization: 'Dentistry', professionType: 'DENTAL_SURGEON', status: 'approved', isApproved: true, hospitalId: hospital.id,
      languagesSpoken: ['hindi', 'english'],
    },
  });
  await prisma.hospitalMembership.upsert({
    where: { userId_hospitalId: { userId: wUser.userId, hospitalId: hospital.id } },
    update: { status: 'ACTIVE', role: 'doctor' },
    create: { userId: wUser.userId, hospitalId: hospital.id, role: 'doctor' },
  });
  // Reset to "registered, onboarding not submitted": a medical practitioner who picked Dentistry
  // (the journey shows the mismatch, then corrects it). Documents are withdrawn, never deleted.
  const onboarding = {
    hospitalId: hospital.id, specialization: 'Dentistry', professionType: 'MEDICAL_PRACTITIONER', degree: 'MBBS, MD',
    medicalCouncil: 'E2E Medical Council', medicalCouncilRegNo: 'E2E-NEWDOC-001', department: 'Medicine',
    status: 'pending_hospital', isApproved: false, onboardingSubmittedAt: null, signatureFileId: null,
    rejectionReason: null, verifiedBy: null, verifiedById: null, verifiedAt: null, accountCreatedBy: 'hospital_direct',
    consultationModes: ['IN_PERSON'],
  };
  const newDoc = await prisma.doctor.upsert({
    where: { userId: wUser.userId },
    update: onboarding,
    create: { userId: wUser.userId, fullName: 'E2E New Doctor', email: 'e2e.newdoc@test.mv', doctorType: 'hospital', ...onboarding },
  });
  await prisma.applicationDocument.updateMany({
    where: { doctorId: newDoc.id, withdrawnAt: null },
    data: { withdrawnAt: new Date(), withdrawnBy: 'e2e-seed' },
  });
  await prisma.user.update({ where: { userId: wUser.userId }, data: { metadata: { firstLoginCompleted: false } } });
  const derm = await prisma.doctor.upsert({
    where: { userId: mUser.userId },
    update: { hospitalId: hospital.id, specialization: 'Dermatology', professionType: 'MEDICAL_PRACTITIONER', status: 'approved', isApproved: true },
    create: {
      userId: mUser.userId, fullName: 'E2E Dermatologist', email: 'e2e.derm@test.mv', degree: 'MBBS, MD Dermatology',
      specialization: 'Dermatology', professionType: 'MEDICAL_PRACTITIONER', status: 'approved', isApproved: true, hospitalId: hospital.id,
      languagesSpoken: ['hindi', 'english'],
    },
  });
  const psych = await prisma.doctor.upsert({
    where: { userId: yUser.userId },
    update: { hospitalId: hospital.id, specialization: 'Clinical Psychology', professionType: 'CLINICAL_PSYCHOLOGIST', status: 'approved', isApproved: true },
    create: {
      userId: yUser.userId, fullName: 'E2E Psychologist', email: 'e2e.psych@test.mv', degree: 'MPhil Clinical Psychology',
      specialization: 'Clinical Psychology', professionType: 'CLINICAL_PSYCHOLOGIST', status: 'approved', isApproved: true, hospitalId: hospital.id,
      languagesSpoken: ['hindi', 'english'],
    },
  });
  const physio = await prisma.doctor.upsert({
    where: { userId: tUser.userId },
    update: { hospitalId: hospital.id, specialization: 'Physiotherapy', professionType: 'PHYSIOTHERAPIST', status: 'approved', isApproved: true },
    create: {
      userId: tUser.userId, fullName: 'E2E Physiotherapist', email: 'e2e.physio@test.mv', degree: 'BPT',
      specialization: 'Physiotherapy', professionType: 'PHYSIOTHERAPIST', status: 'approved', isApproved: true, hospitalId: hospital.id,
      languagesSpoken: ['hindi', 'english'],
    },
  });
  const dietitian = await prisma.doctor.upsert({
    where: { userId: nUser.userId },
    update: { hospitalId: hospital.id, specialization: 'Clinical Nutrition', professionType: 'DIETITIAN', status: 'approved', isApproved: true },
    create: {
      userId: nUser.userId, fullName: 'E2E Dietitian', email: 'e2e.dietitian@test.mv', degree: 'MSc Clinical Nutrition',
      specialization: 'Clinical Nutrition', professionType: 'DIETITIAN', status: 'approved', isApproved: true, hospitalId: hospital.id,
      languagesSpoken: ['hindi', 'english'],
    },
  });

  let doctor = await prisma.doctor.findFirst({ where: { userId: dUser.userId } });
  if (!doctor) {
    doctor = await prisma.doctor.create({
      data: {
        userId: dUser.userId, fullName: 'E2E Doctor', email: 'e2e.doctor@test.mv',
        specialization: 'cardiology', status: 'approved', isApproved: true,
        consultationFeePaise: 50000, clinicCity: 'Indore', clinicState: 'MP', hospitalId: hospital.id,
        languagesSpoken: ['hindi', 'english'], offersOnlineConsult: true,
      },
    });
  }
  // Synthetic medical practitioner (prescribing is derived from professionType, §3.7).
  doctor = await prisma.doctor.update({
    where: { id: doctor.id },
    data: { hospitalId: hospital.id, degree: 'MBBS, MD', professionType: 'MEDICAL_PRACTITIONER' },
  });

  let appt = await prisma.appointment.findFirst({ where: { patientId: patient.id, doctorId: doctor.id, hospitalId: hospital.id } });
  if (!appt) {
    appt = await prisma.appointment.create({
      data: {
        patientId: patient.id, doctorId: doctor.id, hospitalId: hospital.id,
        startsAt: new Date('2026-07-17T04:30:00.000Z'), endsAt: new Date('2026-07-17T05:00:00.000Z'), // 10:00-10:30 IST
        status: 'completed', consultationType: 'online', reason: 'E2E checkup',
      },
    });
  }

  console.log(JSON.stringify({
    patientUserId: pUser.userId, patientId: patient.id,
    doctorUserId: dUser.userId, doctorId: doctor.id, dietitianUserId: nUser.userId, dietitianId: dietitian.id, physioUserId: tUser.userId, physioId: physio.id, psychUserId: yUser.userId, psychId: psych.id, dermUserId: mUser.userId, dermId: derm.id, dentistUserId: oUser.userId, dentistId: dentist.id, newDoctorId: newDoc.id,
    adminUserId: aUser.userId, hospitalAdminUserId: hUser.userId, hospitalId: hospital.id, appointmentId: appt.id,
    receptionUserId: rUser.userId, nurseUserId: sUser.userId, billingUserId: bUser.userId,
  }));
  await prisma.$disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
