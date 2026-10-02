/* Seeds deterministic E2E test users/data directly via Prisma. Idempotent. */
require('dotenv').config({ path: __dirname + '/../.env' });
const prisma = require('../src/config/prisma');
const { hashPin } = require('../src/utils/hash.util');

(async () => {
  const pinHash = await hashPin('123456');

  const upsertUser = (email, userType, extra = {}) =>
    prisma.user.upsert({
      where: { email },
      update: { pinHash, isActive: true, isBlocked: false },
      create: { email, isEmailVerified: true, pinHash, pinSalt: 'bcrypt', pinLength: '6', userType, ...extra },
    });

  const pUser = await upsertUser('e2e.patient@test.mv', 'patient');
  const dUser = await upsertUser('e2e.doctor@test.mv', 'doctor');
  const aUser = await upsertUser('e2e.admin@test.mv', 'admin', { firstName: 'E2E', lastName: 'Admin' });

  let patient = await prisma.patient.findFirst({ where: { userId: pUser.userId } });
  if (!patient) {
    patient = await prisma.patient.create({
      data: {
        userId: pUser.userId, fullName: 'E2E Patient',
        phone: '+919812345670', gender: 'female', bloodGroup: 'B+', city: 'Indore', state: 'MP',
        healthInfo: { allergies: ['penicillin'], currentMedications: ['warfarin'], chronicConditions: ['hypertension'] },
      },
    });
  } else {
    patient = await prisma.patient.update({
      where: { id: patient.id },
      data: { healthInfo: { allergies: ['penicillin'], currentMedications: ['warfarin'], chronicConditions: ['hypertension'] } },
    });
  }

  const hospital = await prisma.hospital.upsert({
    where: { registrationNumber: 'E2E-HOSP-0001' },
    update: { status: 'approved', isActive: true },
    create: {
      name: 'E2E Test Hospital (synthetic)', email: 'e2e.hospital@test.mv', registrationNumber: 'E2E-HOSP-0001',
      city: 'Indore', state: 'MP', pincode: '452001', phone: '+917312345670', status: 'approved', isActive: true,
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
  } else if (doctor.hospitalId !== hospital.id) {
    doctor = await prisma.doctor.update({ where: { id: doctor.id }, data: { hospitalId: hospital.id } });
  }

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
    doctorUserId: dUser.userId, doctorId: doctor.id,
    adminUserId: aUser.userId, appointmentId: appt.id,
  }));
  await prisma.$disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
