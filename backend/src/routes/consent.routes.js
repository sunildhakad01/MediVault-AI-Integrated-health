const router = require('express').Router();
const prisma = require('../config/prisma');
const { authenticate, authorize } = require('../middlewares/auth.middleware');
const { recordConsent } = require('../services/fabric.service');
const { notify } = require('../services/notification.service');
const logger = require('../utils/logger.util');

const ownPatient = (req) => prisma.patient.findFirst({ where: { userId: req.user.userId } });

// GET /api/consents — patient's own consent list (with doctor names)
router.get('/', authenticate, authorize('patient'), async (req, res) => {
  try {
    const me = await ownPatient(req);
    if (!me) return res.status(404).json({ success: false, error: 'Patient profile not found' });

    const consents = await prisma.consent.findMany({
      where: { patientId: me.id },
      orderBy: { createdAt: 'desc' },
    });
    const doctorIds = [...new Set(consents.map(c => c.grantedTo))];
    const doctors = await prisma.doctor.findMany({
      where: { id: { in: doctorIds } },
      select: { id: true, fullName: true, specialization: true },
    });
    const byId = Object.fromEntries(doctors.map(d => [d.id, d]));
    res.json({ success: true, data: consents.map(c => ({ ...c, doctor: byId[c.grantedTo] || null })) });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch consents' });
  }
});

// POST /api/consents — patient grants consent to a doctor
router.post('/', authenticate, authorize('patient'), async (req, res) => {
  try {
    const { doctorId, consentType = 'data_sharing', expiresAt } = req.body;
    if (!doctorId) return res.status(400).json({ success: false, error: 'doctorId required' });

    const me = await ownPatient(req);
    if (!me) return res.status(404).json({ success: false, error: 'Patient profile not found' });

    const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });

    const consent = await prisma.consent.upsert({
      where: { patientId_grantedTo_consentType: { patientId: me.id, grantedTo: doctorId, consentType } },
      update: { status: 'active', revokedAt: null, grantedAt: new Date(), expiresAt: expiresAt ? new Date(expiresAt) : null },
      create: { patientId: me.id, grantedTo: doctorId, consentType, expiresAt: expiresAt ? new Date(expiresAt) : null },
    });

    // Anchor on Fabric consent channel (async via pending queue on failure)
    recordConsent(me.id, consentType, doctorId, new Date().toISOString(), false, req.user.userId)
      .catch(e => logger.error(`Consent Fabric anchor failed: ${e.message}`));

    if (doctor.userId) {
      notify({
        userId: doctor.userId, userType: 'doctor', type: 'consent',
        title: 'Patient granted access',
        message: `${me.fullName} granted you access to their medical records.`,
        metadata: { consentId: consent.id, patientId: me.id },
      }).catch(() => {});
    }

    res.status(201).json({ success: true, data: consent, message: 'Consent granted' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to grant consent' });
  }
});

// PUT /api/consents/:id/revoke — patient revokes
router.put('/:id/revoke', authenticate, authorize('patient'), async (req, res) => {
  try {
    const me = await ownPatient(req);
    if (!me) return res.status(404).json({ success: false, error: 'Patient profile not found' });

    const consent = await prisma.consent.findUnique({ where: { id: req.params.id } });
    if (!consent || consent.patientId !== me.id)
      return res.status(404).json({ success: false, error: 'Consent not found' });
    if (consent.status === 'revoked')
      return res.status(400).json({ success: false, error: 'Consent already revoked' });

    const updated = await prisma.consent.update({
      where: { id: consent.id },
      data: { status: 'revoked', revokedAt: new Date() },
    });

    recordConsent(me.id, consent.consentType, consent.grantedTo, new Date().toISOString(), true, req.user.userId)
      .catch(e => logger.error(`Consent revoke Fabric anchor failed: ${e.message}`));

    res.json({ success: true, data: updated, message: 'Consent revoked' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to revoke consent' });
  }
});

// GET /api/consents/check/:patientId — doctor checks own consent state for a patient
router.get('/check/:patientId', authenticate, authorize('doctor'), async (req, res) => {
  try {
    const doctor = await prisma.doctor.findFirst({ where: { userId: req.user.userId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor profile not found' });

    const consent = await prisma.consent.findFirst({
      where: {
        patientId: req.params.patientId, grantedTo: doctor.id, status: 'active',
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
    res.json({ success: true, data: { hasConsent: !!consent, consent } });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to check consent' });
  }
});

// GET /api/consents/summary/:patientId — clinical summary with flags for the
// treating doctor, available immediately after the patient grants consent.
const { requireConsent } = require('../middlewares/consent.middleware');
router.get('/summary/:patientId', authenticate, authorize('doctor'), requireConsent('patientId'), async (req, res) => {
  try {
    const patientId = req.params.patientId;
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

    // Audit the PHI access on the audit channel
    const { submitFabric } = require('../services/fabricQueue.service');
    submitFabric({
      functionName: 'logAccess',
      args: [req.user.userId, patientId, 'clinical_summary_view', req.consent?.id || '', new Date().toISOString()],
      initiatedById: req.user.userId, initiatedByRole: 'doctor',
    }).catch(() => {});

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
