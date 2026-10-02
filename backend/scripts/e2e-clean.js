/* Removes the E2E test users and all their data. Run before production launch:
 *   node scripts/e2e-clean.js
 * (cascade deletes wipe patient/doctor rows, appointments, consents, ratings, records) */
require('dotenv').config({ path: __dirname + '/../.env' });
const prisma = require('../src/config/prisma');

const E2E_EMAILS = ['e2e.patient@test.mv', 'e2e.doctor@test.mv', 'e2e.admin@test.mv'];

(async () => {
  for (const email of E2E_EMAILS) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) { console.log(`- ${email}: not present`); continue; }

    // Doctor/Patient rows use onDelete: SetNull from User, so remove them first
    // (their own cascades then clear appointments, consents, ratings, records).
    const patient = await prisma.patient.findFirst({ where: { userId: user.userId } });
    if (patient) await prisma.patient.delete({ where: { id: patient.id } });
    const doctor = await prisma.doctor.findFirst({ where: { userId: user.userId } });
    if (doctor) await prisma.doctor.delete({ where: { id: doctor.id } });

    await prisma.user.delete({ where: { userId: user.userId } });
    console.log(`✓ removed ${email} and all associated data`);
  }
  await prisma.$disconnect();
  console.log('E2E cleanup complete.');
})().catch((e) => { console.error(e.message); process.exit(1); });
