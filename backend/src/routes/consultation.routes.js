const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const prisma  = require('../config/prisma');
const { authenticate } = require('../middlewares/auth.middleware');
const { submitFabric }  = require('../services/fabricQueue.service');
const logger = require('../utils/logger.util');

// POST /api/consultations
router.post('/', authenticate, async (req, res) => {
  try {
    let { appointmentId, patientId, chiefComplaint, examinationFindings, diagnosis, treatmentPlan, followUpDate, referral, note } = req.body;
    if (!appointmentId) return res.status(400).json({ success: false, error: 'appointmentId required' });

    const doctor = await prisma.doctor.findFirst({ where: { userId: req.user.userId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });

    // Resolve patientId from the appointment when not supplied (e.g. in-call notes)
    if (!patientId) {
      const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, select: { patientId: true, doctorId: true } });
      if (!appt) return res.status(404).json({ success: false, error: 'Appointment not found' });
      if (appt.doctorId !== doctor.id) return res.status(403).json({ success: false, error: 'Not your appointment' });
      patientId = appt.patientId;
    }
    // Plain in-call note maps onto examination findings unless provided explicitly
    if (note && !examinationFindings) examinationFindings = String(note);

    const consultationNote = await prisma.consultationNote.create({
      data: { appointmentId, patientId, doctorId: doctor.id, chiefComplaint, examinationFindings, diagnosis, treatmentPlan, followUpDate, referral },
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
