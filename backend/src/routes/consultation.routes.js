const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const prisma  = require('../config/prisma');
const { authenticate } = require('../middlewares/auth.middleware');
const { submitFabric }  = require('../services/fabricQueue.service');
const logger = require('../utils/logger.util');
const { toDateOnly } = require('../platform/time/zoned.ts');

// POST /api/consultations
router.post('/', authenticate, async (req, res) => {
  try {
    const { appointmentId, chiefComplaint, diagnosis, treatmentPlan, followUpDate, referral, note } = req.body;
    let { examinationFindings } = req.body;
    if (!appointmentId) return res.status(400).json({ success: false, error: 'appointmentId required' });

    const doctor = await prisma.doctor.findFirst({ where: { userId: req.user.userId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });

    // Patient and tenant always come from the appointment, which must be this doctor's (N-18).
    const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, select: { patientId: true, doctorId: true, hospitalId: true } });
    if (!appt) return res.status(404).json({ success: false, error: 'Appointment not found' });
    if (appt.doctorId !== doctor.id) return res.status(403).json({ success: false, error: 'Not your appointment' });
    // Plain in-call note maps onto examination findings unless provided explicitly
    if (note && !examinationFindings) examinationFindings = String(note);

    const consultationNote = await prisma.consultationNote.create({
      data: {
        appointmentId, patientId: appt.patientId, doctorId: doctor.id, hospitalId: appt.hospitalId,
        chiefComplaint, examinationFindings, diagnosis, treatmentPlan, followUpDate: toDateOnly(followUpDate), referral,
      },
    });

    const fabricResult = await submitFabric({
      functionName: 'LogAction',
      args: [uuidv4(), doctor.id, 'UPDATE', appointmentId, 'Consultation', JSON.stringify({ diagnosis }), new Date().toISOString()],
      initiatedById: req.user.userId, initiatedByRole: 'doctor',
    });
    if (fabricResult.txId) {
      await prisma.consultationNote.update({ where: { id: consultationNote.id }, data: { fabricTxId: fabricResult.txId } });
    }

    res.status(201).json({ success: true, data: consultationNote });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to save consultation notes' });
  }
});

// GET /api/consultations/appointment/:appointmentId
router.get('/appointment/:appointmentId', authenticate, async (req, res) => {
  try {
    const note = await prisma.consultationNote.findFirst({ where: { appointmentId: req.params.appointmentId } });
    res.json({ success: true, data: note });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch consultation notes' });
  }
});

// POST /api/consultations/log-access
router.post('/log-access', authenticate, async (req, res) => {
  try {
    const { patientId, recordId, recordType } = req.body;
    await submitFabric({
      functionName: 'LogAction',
      args: [uuidv4(), req.user.userId, 'ACCESS', recordId || patientId, recordType || 'PatientRecord', '{}', new Date().toISOString()],
      initiatedById: req.user.userId, initiatedByRole: req.user.userType,
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to log access' });
  }
});

module.exports = router;
