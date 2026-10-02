const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  // Administrators are created with `npm run admin:bootstrap` (password + TOTP), never seeded.

  // Seed default specializations
  const specs = [
    'General Medicine', 'Internal Medicine', 'Cardiology', 'Neurology', 'Orthopaedics',
    'Gynaecology & Obstetrics', 'Paediatrics', 'Ophthalmology', 'ENT', 'Dermatology',
    'Psychiatry', 'Oncology', 'Urology', 'Nephrology', 'Gastroenterology', 'Pulmonology',
    'Endocrinology', 'Rheumatology', 'Haematology', 'Radiology', 'Pathology',
    'Anaesthesiology', 'Emergency Medicine', 'Dental / BDS', 'Ayurveda / BAMS', 'Homoeopathy / BHMS',
  ];
  await prisma.specialization.createMany({
    data: specs.map(name => ({ name })),
    skipDuplicates: true,
  });
  console.log(`Specializations seeded (${specs.length})`);

  // Seed system config defaults
  await prisma.systemConfig.createMany({
    data: [
      { key: 'default_slot_duration', value: '30',  updatedBy: 'system' },
      { key: 'platform_fee_percent',  value: '5',   updatedBy: 'system' },
      { key: 'gst_percent',           value: '18',  updatedBy: 'system' },
    ],
    skipDuplicates: true,
  });
  console.log('System config seeded');
}

main()
  .catch(e => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
