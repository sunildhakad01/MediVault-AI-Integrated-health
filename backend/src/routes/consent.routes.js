// Patient consent (brief §3.4): grants on consent_grants / consent_events.
// Response shape stays compatible with the legacy /api/consents screens
// (status, grantedTo = doctor id, doctor); new fields: categories, purpose,
// grantee hospital, validity window.
const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma = require('../config/prisma');
const { notify } = require('../services/notification.service');
const logger = require('../utils/logger.util');
const {
  ConsentInputError, PURPOSES, grantConsent, grantStatus, replaceConsent, revokeConsent, validateCategories,
} = require('../platform/consent/grants.ts');

const fail = (res, status, error) => res.status(status).json({ success: false, error });
const myPatientId = (req) => req.policyActor.patientId;

async function present(grants) {
  const userIds = [...new Set(grants.map((g) => g.granteeUserId).filter(Boolean))];
  const hospitalIds = [...new Set(grants.map((g) => g.granteeHospitalId).filter(Boolean))];
  const [doctors, hospitals] = await Promise.all([
    prisma.doctor.findMany({ where: { userId: { in: userIds } }, select: { id: true, userId: true, fullName: true, specialization: true } }),
    prisma.hospital.findMany({ where: { id: { in: hospitalIds } }, select: { id: true, name: true } }),
  ]);
  const byUser = Object.fromEntries(doctors.map((d) => [d.userId, d]));
  const byHospital = Object.fromEntries(hospitals.map((h) => [h.id, h]));
  return grants.map((g) => {
    const doctor = g.granteeUserId ? byUser[g.granteeUserId] || null : null;
    return {
      id: g.id,
      status: grantStatus(g),
      grantedTo: doctor?.id || g.granteeUserId || g.granteeHospitalId,
      grantedToType: g.granteeHospitalId ? 'hospital' : 'doctor',
      doctor: doctor ? { id: doctor.id, fullName: doctor.fullName, specialization: doctor.specialization } : null,
      hospital: g.granteeHospitalId ? byHospital[g.granteeHospitalId] || null : null,
      categories: g.categories,
      purpose: g.purpose,
      grantedAt: g.grantedAt,
      validFrom: g.validFrom,
      expiresAt: g.validUntil,
      revokedAt: g.revokedAt,
      revokeReason: g.revokeReason,
    };
  });
}

// GET /api/consents — the patient's grants, newest first (history included)
router.get('/', policy({ action: 'self.read', resource: 'self' }), async (req, res) => {
  try {
    if (!myPatientId(req)) return fail(res, 404, 'Patient profile not found');
    const grants = await prisma.consentGrant.findMany({ where: { patientId: myPatientId(req) }, orderBy: { grantedAt: 'desc' }, take: 200 });
    res.json({ success: true, data: await present(grants) });
  } catch (err) {
    logger.error(err);
    fail(res, 500, 'Failed to fetch consents');
  }
});

// GET /api/consents/events — append-only consent history
router.get('/events', policy({ action: 'self.read', resource: 'self' }), async (req, res) => {
  try {
    if (!myPatientId(req)) return fail(res, 404, 'Patient profile not found');
    const events = await prisma.consentEvent.findMany({ where: { patientId: myPatientId(req) }, orderBy: { occurredAt: 'desc' }, take: 500 });
    res.json({ success: true, data: events });
  } catch (err) {
    logger.error(err);
    fail(res, 500, 'Failed to fetch consent history');
  }
});

// POST /api/consents — grant a doctor (doctorId) or a hospital care team (hospitalId)
router.post('/', policy({ action: 'self.write', resource: 'self' }), async (req, res) => {
  try {
    const patientId = myPatientId(req);
    if (!patientId) return fail(res, 404, 'Patient profile not found');
    const { doctorId, hospitalId, expiresAt, purpose } = req.body;
    if (!doctorId === !hospitalId) return fail(res, 400, 'Give exactly one of doctorId or hospitalId');
    if (purpose !== undefined && !PURPOSES.includes(purpose)) return fail(res, 400, 'Unknown purpose');
    let granteeUserId = null;
    let doctor = null;
    if (doctorId) {
      doctor = await prisma.doctor.findUnique({ where: { id: doctorId }, select: { id: true, userId: true } });
      if (!doctor || !doctor.userId) return fail(res, 404, 'Doctor not found');
      granteeUserId = doctor.userId;
    } else {
      const hospital = await prisma.hospital.findUnique({ where: { id: hospitalId }, select: { status: true } });
      if (!hospital || hospital.status !== 'approved') return fail(res, 404, 'Hospital not found');
    }
    const validUntil = expiresAt ? new Date(expiresAt) : null;
    if (validUntil && Number.isNaN(validUntil.getTime())) return fail(res, 400, 'expiresAt must be a date');
    const grant = await grantConsent(prisma, {
      patientId,
      granteeUserId,
      granteeHospitalId: hospitalId || null,
      categories: validateCategories(req.body.categories),
      purpose: purpose || 'TREATMENT',
      validUntil,
      actorUserId: req.user.userId,
    });
    if (doctor?.userId) {
      notify({
        userId: doctor.userId, userType: 'doctor', type: 'consent',
        title: 'Patient granted access',
        message: 'A patient granted you access to their medical records.',
        metadata: { consentId: grant.id },
      }).catch((e) => logger.warn(`Consent notification failed: ${e.message}`));
    }
    const [shown] = await present([grant]);
    res.status(201).json({ success: true, data: shown, message: 'Consent granted' });
  } catch (err) {
    if (err instanceof ConsentInputError) return fail(res, 400, err.message);
    logger.error(err);
    fail(res, 500, 'Failed to grant consent');
  }
});

// PUT /api/consents/:id — narrow or extend (new grant; the old one is superseded)
router.put('/:id', policy({ action: 'self.write', resource: ['consent_grant', 'params.id'] }), async (req, res) => {
  try {
    const changes = {};
    if (req.body.categories !== undefined) changes.categories = validateCategories(req.body.categories);
    if (req.body.expiresAt !== undefined) {
      changes.validUntil = req.body.expiresAt === null ? null : new Date(req.body.expiresAt);
      if (changes.validUntil && Number.isNaN(changes.validUntil.getTime())) return fail(res, 400, 'expiresAt must be a date');
    }
    if (!Object.keys(changes).length) return fail(res, 400, 'Nothing to change');
    const next = await replaceConsent(prisma, req.params.id, myPatientId(req), req.user.userId, changes);
    if (!next) return fail(res, 404, 'Active consent not found');
    const [shown] = await present([next]);
    res.json({ success: true, data: shown, message: 'Consent updated' });
  } catch (err) {
    if (err instanceof ConsentInputError) return fail(res, 400, err.message);
    logger.error(err);
    fail(res, 500, 'Failed to update consent');
  }
});

// PUT /api/consents/:id/revoke — effective on the grantee's very next request
router.put('/:id/revoke', policy({ action: 'self.write', resource: ['consent_grant', 'params.id'] }), async (req, res) => {
  try {
    const reason = typeof req.body.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'revoked by patient';
    const revoked = await revokeConsent(prisma, req.params.id, myPatientId(req), req.user.userId, reason);
    if (!revoked) return fail(res, 400, 'Consent already revoked or not found');
    const [shown] = await present([revoked]);
    res.json({ success: true, data: shown, message: 'Consent revoked' });
  } catch (err) {
    logger.error(err);
    fail(res, 500, 'Failed to revoke consent');
  }
});

// GET /api/consents/check/:patientId — does the signed-in doctor hold consent? (yes/no only)
router.get('/check/:patientId', policy({ action: 'consent.check', resource: 'none' }), async (req, res) => {
  try {
    const actor = req.policyActor;
    const rows = await prisma.$queryRaw`
      SELECT mv_consent_lookup(${req.params.patientId}, ${actor.userId}, ${actor.activeHospitalId},
                               'ENCOUNTERS'::"ConsentCategory", ARRAY['TREATMENT','CARE_COORDINATION']::"ConsentPurpose"[]) AS id`;
    res.json({ success: true, data: { hasConsent: !!rows[0]?.id } });
  } catch (err) {
    logger.error(err);
    fail(res, 500, 'Failed to check consent');
  }
});

// GET /api/consents/summary/:patientId — clinical summary with flags for the
// treating doctor, available immediately after the patient grants consent.
router.get('/summary/:patientId', policy({ action: 'encounter.read', resource: ['patient', 'params.patientId'] }), async (req, res) => {
  try {
    const patientId = req.authz.resource.patientId;
    const [patient, appointments, prescriptions, labReports, records] = await Promise.all([
      prisma.patient.findUnique({ where: { id: patientId } }),
      prisma.appointment.findMany({
        where: { patientId }, orderBy: { createdAt: 'desc' }, take: 10,
        include: { doctor: { select: { fullName: true, specialization: true } } },
      }),
      prisma.prescription.findMany({ where: { patientId }, orderBy: { createdAt: 'desc' }, take: 10 }),
      prisma.labReport.findMany({ where: { patientId }, orderBy: { createdAt: 'desc' }, take: 10 }),
      prisma.medicalRecord.findMany({ where: { patientId }, orderBy: { createdAt: 'desc' }, take: 10 }),
    ]);
    if (!patient) return res.status(404).json({ success: false, error: 'Patient not found' });

    const health = patient.healthInfo || {};
    const asList = (v) => Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? v.split(',').map(s => s.trim()).filter(Boolean) : []);
    const allergies = asList(health.allergies);
    const chronic = asList(health.chronicConditions);
    const currentMeds = asList(health.currentMedications);

    // Clinical flags, highlighted for the doctor
    const flags = [];
    if (allergies.length) flags.push({ level: 'critical', label: `Allergies: ${allergies.join(', ')}` });
    if (chronic.length) flags.push({ level: 'warning', label: `Chronic conditions: ${chronic.join(', ')}` });
    if (currentMeds.length) flags.push({ level: 'info', label: `Currently taking: ${currentMeds.join(', ')}` });
    if (health.lifestyle?.smoking) flags.push({ level: 'warning', label: 'Smoker' });
    if (health.lifestyle?.alcohol) flags.push({ level: 'info', label: 'Consumes alcohol' });
    const noShows = appointments.filter(a => a.status === 'no_show').length;
    if (noShows >= 2) flags.push({ level: 'info', label: `${noShows} missed appointments` });

    // The access (with the consent grant used) is recorded by the policy layer in access_audit.

    res.json({
      success: true,
      data: {
        patient: {
          id: patient.id, fullName: patient.fullName, dob: patient.dob, gender: patient.gender,
          bloodGroup: patient.bloodGroup, city: patient.city, state: patient.state,
          height: health.height || null, weight: health.weight || null,
        },
        flags,
        allergies, chronicConditions: chronic, currentMedications: currentMeds,
        familyHistory: health.familyHistory || null,
        recentAppointments: appointments.map(a => ({
          id: a.id, date: a.appointmentDate, status: a.status, reason: a.reason,
          doctor: a.doctor?.fullName, specialization: a.doctor?.specialization,
          consultationType: a.consultationType,
        })),
        recentPrescriptions: prescriptions.map(p => ({
          id: p.id, createdAt: p.createdAt, medicines: p.medicines, handwrittenUrl: p.handwrittenUrl,
        })),
        recentLabReports: labReports.map(l => ({ id: l.id, testName: l.testName, status: l.status, createdAt: l.createdAt })),
        vaultRecords: records.map(r => ({ id: r.id, title: r.title, category: r.category, createdAt: r.createdAt })),
      },
    });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to build clinical summary' });
  }
});

module.exports = router;
