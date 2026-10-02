// npm run seed:dev -w backend — synthetic development data (brief §6 Phase 2.7).
// Idempotent. Every person is synthetic (names combined from a fixed list; no real
// people). User PINs come from SEED_USER_PIN and are never printed.
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const PIN = process.env.SEED_USER_PIN ?? '';
if (!/^\d{6}$/.test(PIN) || /^(\d)\1{5}$/.test(PIN) || '0123456789876543210'.includes(PIN)) {
  console.error('Set SEED_USER_PIN to a 6-digit PIN without repeats or sequences.');
  process.exit(1);
}

const FIRST = [
  'Aarav',
  'Diya',
  'Kabir',
  'Meera',
  'Rohan',
  'Isha',
  'Vihaan',
  'Anaya',
  'Arjun',
  'Kavya',
  'Reyansh',
  'Saanvi',
  'Ishaan',
  'Myra',
  'Advik',
  'Tara',
  'Dhruv',
  'Nisha',
  'Yash',
  'Pihu',
];
const LAST = ['Sharma', 'Iyer', 'Khan', 'Patel', 'Reddy', 'Das', 'Menon', 'Gupta', 'Singh', 'Nair'];
const CLINICIANS: Array<{ specialization: string; degree: string }> = [
  { specialization: 'Nutrition & Dietetics', degree: 'M.Sc. Clinical Nutrition' },
  { specialization: 'Dermatology', degree: 'MD (DVL)' },
  { specialization: 'Dental / BDS', degree: 'BDS' },
  { specialization: 'Clinical Psychology', degree: 'M.Phil. Clinical Psychology' },
  { specialization: 'Physiotherapy', degree: 'MPT' },
  { specialization: 'General Medicine', degree: 'MBBS, MD' },
];
const STAFF_ROLES = ['receptionist', 'nurse', 'lab_technician', 'billing_staff', 'pharmacist'] as const;

const name = (i: number) => `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}`;

async function user(
  email: string,
  userType: 'patient' | 'doctor' | 'hospital_admin' | 'staff',
  pinHash: string,
  extra = {},
) {
  return prisma.user.upsert({
    where: { email },
    update: {},
    create: { email, isEmailVerified: true, pinHash, pinSalt: 'bcrypt', pinLength: '6', userType, ...extra },
  });
}

async function main() {
  const pinHash = await bcrypt.hash(PIN, 12);
  for (const s of [...CLINICIANS.map((c) => c.specialization)]) {
    await prisma.specialization.upsert({ where: { name: s }, update: {}, create: { name: s } });
  }

  const hospitals = [];
  for (const [i, city] of ['Indore', 'Pune'].entries()) {
    const code = `SEED-H${i + 1}`;
    const admin = await user(`admin.h${i + 1}@seed.medivault.test`, 'hospital_admin', pinHash, {
      firstName: 'Seed',
      lastName: `Admin H${i + 1}`,
    });
    const h = await prisma.hospital.upsert({
      where: { registrationNumber: code },
      update: {},
      create: {
        name: `Seed General Hospital ${i + 1} (synthetic)`,
        email: `h${i + 1}@seed.medivault.test`,
        registrationNumber: code,
        city,
        state: i ? 'MH' : 'MP',
        pincode: i ? '411001' : '452001',
        phone: `+9173100000${i + 1}0`,
        status: 'approved',
        isActive: true,
        adminUserId: admin.userId,
        emergencyAvailable: true,
      },
    });
    hospitals.push(h);

    for (const [r, role] of STAFF_ROLES.entries()) {
      const u = await user(`${role}.h${i + 1}@seed.medivault.test`, 'staff', pinHash);
      const exists = await prisma.hospitalStaff.findFirst({ where: { userId: u.userId, hospitalId: h.id } });
      if (!exists) {
        await prisma.hospitalStaff.create({
          data: {
            hospitalId: h.id,
            userId: u.userId,
            fullName: name(40 + i * 5 + r),
            role,
            phone: `+9198000${i}${r}000`,
            email: u.email ?? undefined,
            shiftStartMinute: 540,
            shiftEndMinute: 1020,
          },
        });
      }
    }

    for (const [c, clin] of CLINICIANS.entries()) {
      const email = `${(clin.specialization.split(' ')[0] ?? 'clinician').toLowerCase()}.h${i + 1}@seed.medivault.test`;
      const u = await user(email, 'doctor', pinHash);
      const exists = await prisma.doctor.findFirst({ where: { userId: u.userId } });
      if (!exists) {
        const d = await prisma.doctor.create({
          data: {
            userId: u.userId,
            fullName: `Dr. ${name(60 + i * 6 + c)}`,
            email,
            phone: `+9197000${i}${c}000`,
            specialization: clin.specialization,
            degree: clin.degree,
            medicalCouncil: 'Synthetic Council',
            medicalCouncilRegNo: `SEED-${i + 1}-${c + 1}`,
            experienceYears: 5 + c,
            consultationFeePaise: 50000 + c * 10000,
            doctorType: 'hospital',
            hospitalId: h.id,
            status: 'approved',
            isApproved: true,
            clinicCity: city,
            offersOnlineConsult: c % 2 === 0,
            languagesSpoken: ['english', 'hindi'],
          },
        });
        await prisma.doctorAvailability.createMany({
          data: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
            doctorId: d.id,
            dayOfWeek,
            startMinute: 540,
            endMinute: 780,
            slotDurationMinutes: 30,
          })),
        });
      }
    }
  }

  const doctors = await prisma.doctor.findMany({
    where: { hospital: { registrationNumber: { startsWith: 'SEED-H' } } },
    orderBy: { email: 'asc' },
  });
  for (let p = 0; p < 20; p++) {
    const email = `patient${p + 1}@seed.medivault.test`;
    const u = await user(email, 'patient', pinHash);
    let patient = await prisma.patient.findFirst({ where: { userId: u.userId } });
    if (patient) continue;
    patient = await prisma.patient.create({
      data: {
        userId: u.userId,
        fullName: name(p),
        email,
        phone: `+9196${String(p + 1).padStart(8, '0')}`,
        dob: new Date(Date.UTC(1950 + ((p * 3) % 60), p % 12, 1 + (p % 27))),
        gender: p % 2 ? 'female' : 'male',
        bloodGroup: ['A+', 'B+', 'O+', 'AB+'][p % 4],
        city: p % 2 ? 'Pune' : 'Indore',
        healthInfo: {
          allergies: p % 5 === 0 ? ['penicillin'] : [],
          chronicConditions: p % 3 === 0 ? ['type 2 diabetes'] : [],
          currentMedications: [],
        },
      },
    });
    const doctor = doctors[p % doctors.length];
    if (!doctor?.hospitalId || !doctor.userId)
      throw new Error('seed doctors missing; run seed:dev on a migrated database');
    // Weekday 09:00 + p half-hours IST, in November 2026.
    const startsAt = new Date(Date.UTC(2026, 10, 2 + (p % 5), 3, 30 + 30 * (p % 8)));
    const appt = await prisma.appointment.create({
      data: {
        patientId: patient.id,
        doctorId: doctor.id,
        hospitalId: doctor.hospitalId,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 30 * 60_000),
        reason: 'Synthetic follow-up',
        status: p % 4 === 0 ? 'completed' : 'scheduled',
      },
    });
    await prisma.consentGrant.create({
      data: {
        patientId: patient.id,
        granteeUserId: doctor.userId,
        categories: ['ENCOUNTERS', 'DIAGNOSES', 'PRESCRIPTIONS', 'LAB', 'DOCUMENTS'],
        purpose: 'TREATMENT',
        validUntil: new Date(startsAt.getTime() + 30 * 86_400_000),
        sourceAppointmentId: appt.id,
        grantedBy: u.userId,
      },
    });
  }

  const counts = {
    hospitals: await prisma.hospital.count({ where: { registrationNumber: { startsWith: 'SEED-H' } } }),
    clinicians: doctors.length,
    staff: await prisma.hospitalStaff.count({ where: { email: { endsWith: '@seed.medivault.test' } } }),
    patients: await prisma.patient.count({ where: { email: { endsWith: '@seed.medivault.test' } } }),
  };
  console.log(`seed:dev complete ${JSON.stringify(counts)}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
