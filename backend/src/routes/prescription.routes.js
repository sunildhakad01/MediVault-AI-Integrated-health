const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const prisma = require('../config/prisma');
const { authenticate } = require('../middlewares/auth.middleware');
const { requireStepUp } = require('../platform/auth/http.ts');
const { submitFabric } = require('../services/fabricQueue.service');
const { notify } = require('../services/notification.service');
const { generatePrescriptionPDF } = require('../services/pdf.service');
const logger = require('../utils/logger.util');
const { toDateOnly } = require('../platform/time/zoned.ts');
const crypto = require('crypto');

// POST /api/prescriptions — issuing needs a fresh re-authentication (brief §3.3 step-up)
router.post('/', authenticate, requireStepUp, async (req, res) => {
  try {
    const { patientId, appointmentId, medicines, specialInstructions, followUpDate, handwrittenImage } = req.body;
    const hasMedicines = Array.isArray(medicines) && medicines.length > 0;
    if (!patientId || (!hasMedicines && !handwrittenImage)) {
      return res.status(400).json({ success: false, error: 'patientId and either medicines or a handwritten prescription are required' });
    }

    const doctor = await prisma.doctor.findFirst({ where: { userId: req.user.userId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor profile not found' });
    if (doctor.status !== 'approved') return res.status(403).json({ success: false, error: 'Doctor must be approved to issue prescriptions' });

    // The form sends the human-readable uniquePatientId (e.g. PAT-20260612-WVJFH),
    // but the prescription FK references the patient's internal CUID id. Resolve
    // either form automatically so the FK is satisfied; fail clearly (404) if the
    // patient doesn't exist instead of crashing with a 500 foreign-key error.
    const patient = await prisma.patient.findFirst({
      where: { OR: [{ id: patientId }, { uniquePatientId: patientId }, { legacyPatientId: patientId }] },
    });
    if (!patient) {
      return res.status(404).json({ success: false, error: `Patient not found: ${patientId}` });
    }

    // Prescribe-time safety: allergy + known-interaction check against the
    // patient's declared health info. Doctor can override explicitly.
    if (hasMedicines && !req.body.overrideSafetyWarnings) {
      const { checkPrescriptionSafety } = require('../utils/drugSafety.util');
      const health = patient.healthInfo || {};
      const asList = (v) => Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? v.split(',').map(s => s.trim()) : []);
      const { warnings } = checkPrescriptionSafety(medicines, asList(health.allergies), asList(health.currentMedications));
      if (warnings.length > 0) {
        return res.status(409).json({
          success: false, code: 'SAFETY_WARNINGS', warnings,
          error: 'Safety warnings found. Review and resubmit with overrideSafetyWarnings:true to proceed.',
        });
      }
    }

    // Tenant: the appointment's hospital (which must be this doctor's appointment with this
    // patient), otherwise the doctor's own hospital. Never taken from the request.
    let hospitalId = doctor.hospitalId;
    if (appointmentId) {
      const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, select: { doctorId: true, patientId: true, hospitalId: true } });
      if (!appt || appt.doctorId !== doctor.id || appt.patientId !== patient.id)
        return res.status(404).json({ success: false, error: 'Appointment not found for this doctor and patient' });
      hospitalId = appt.hospitalId;
    }
    if (!hospitalId) return res.status(409).json({ success: false, error: 'Doctor is not attached to a hospital' });

    const id = 'RX-' + uuidv4().substring(0, 8).toUpperCase();

    // Handwritten (e-pen) prescription: upload the PNG to IPFS, keep CID + hash
    let handwrittenCid = null, handwrittenUrl = null;
    if (handwrittenImage) {
      const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(String(handwrittenImage));
      if (!m) return res.status(400).json({ success: false, error: 'handwrittenImage must be a base64 PNG/JPEG data URL' });
      const buffer = Buffer.from(m[2], 'base64');
      if (buffer.length > 5 * 1024 * 1024)
        return res.status(400).json({ success: false, error: 'Handwritten image too large (max 5MB)' });
      try {
        const { uploadMedicalDocument } = require('../services/fileUpload.service');
        const up = await uploadMedicalDocument(buffer, `${id}-handwritten.${m[1]}`, `image/${m[1]}`, { type: 'handwritten_prescription', prescriptionId: id });
        handwrittenCid = up.cid; handwrittenUrl = up.url;
      } catch (upErr) {
        logger.error(`Handwritten Rx upload failed: ${upErr.message}`);
        if (upErr.code === 'UPLOAD_UNAVAILABLE') return res.status(503).json({ success: false, code: upErr.code, error: 'Handwritten prescriptions are temporarily unavailable. Use typed mode.' });
        return res.status(502).json({ success: false, error: 'Failed to store handwritten prescription. Try again or use typed mode.' });
      }
    }

    const medicineHash = crypto.createHash('sha256')
      .update(handwrittenCid || JSON.stringify(medicines)).digest('hex');

    const parsedFollowUpDate = toDateOnly(followUpDate);

    const prescription = await prisma.prescription.create({
      data: {
        id, appointmentId: appointmentId || null, patientId: patient.id,
        doctorId: doctor.id, hospitalId,
        medicines: hasMedicines ? medicines : null,
        specialInstructions: specialInstructions || null,
        followUpDate: parsedFollowUpDate,
        handwrittenCid, handwrittenUrl,
      },
    });

    const fabricResult = await submitFabric({
      chaincode: 'healthcare', functionName: 'IssuePrescription',
      args: [
        id, doctor.id, patient.id,
        JSON.stringify(hasMedicines ? medicines : { handwrittenCid, sha256: medicineHash }),
        specialInstructions || '', '365',
      ],
      initiatedById: req.user.userId, initiatedByRole: 'doctor',
    });
    if (fabricResult?.txId) {
      await prisma.prescription.update({ where: { id }, data: { fabricTxId: fabricResult.txId } });
    }

    {
      notify({
        userId: patient.userId, userType: 'patient', type: 'prescription',
        title: 'New Prescription',
        message: `Dr. ${doctor.fullName} has issued a prescription with ${medicines.length} medicine(s). Prescription ID: ${id}`,
        sendSmsFlag: true, phone: patient.phone,
        emailSubject: 'New Prescription from MediVault',
        emailBody: `<p>Dear Patient,</p><p>Dr. <strong>${doctor.fullName}</strong> has issued you a prescription (ID: <strong>${id}</strong>) with ${medicines.length} medicine(s).</p>`,
        sendEmailFlag: !!patient.email, email: patient.email,
        metadata: { prescriptionId: id, doctorId: doctor.id, doctorName: doctor.fullName },
      }).catch(() => {});
    }

    res.status(201).json({ success: true, data: prescription, message: 'Prescription created' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to create prescription' });
  }
});

// GET /api/prescriptions/doctor/:doctorId — must be before /:id
router.get('/doctor/:doctorId', authenticate, async (req, res) => {
  try {
    const prescriptions = await prisma.prescription.findMany({
      where: { doctorId: req.params.doctorId },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: prescriptions });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch prescriptions' });
  }
});

// GET /api/prescriptions/:id/pdf
router.get('/:id/pdf', authenticate, async (req, res) => {
  try {
    const prescription = await prisma.prescription.findUnique({ where: { id: req.params.id } });
    if (!prescription) return res.status(404).json({ success: false, error: 'Prescription not found' });

    const [requestorDoctor, requestorPatient] = await Promise.all([
      prisma.doctor.findFirst({ where: { userId: req.user.userId } }),
      prisma.patient.findFirst({ where: { userId: req.user.userId } }),
    ]);

    const isOwnerDoctor  = requestorDoctor  && requestorDoctor.id  === prescription.doctorId;
    const isOwnerPatient = requestorPatient && requestorPatient.id === prescription.patientId;
    if (!isOwnerDoctor && !isOwnerPatient && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    const [doctor, patient] = await Promise.all([
      prescription.doctorId  ? prisma.doctor.findUnique({ where: { id: prescription.doctorId } })  : null,
      prescription.patientId ? prisma.patient.findUnique({ where: { id: prescription.patientId } }) : null,
    ]);

    const pdfBuffer = await generatePrescriptionPDF({
      prescription,
      doctorName:           doctor ? doctor.fullName             : '—',
      doctorRegNo:          doctor ? doctor.medicalCouncilRegNo  : '—',
      doctorSpecialization: doctor ? doctor.specialization       : '—',
      patientName:          patient ? patient.fullName           : null,
      signatureDataUrl:     doctor ? doctor.digitalSignatureUrl  : null,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Prescription-${req.params.id}.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.end(pdfBuffer);
  } catch (err) {
    logger.error('PDF generation failed:', err);
    res.status(500).json({ success: false, error: 'Failed to generate PDF' });
  }
});

// GET /api/prescriptions/:id
router.get('/:id', authenticate, async (req, res) => {
  try {
    const prescription = await prisma.prescription.findUnique({ where: { id: req.params.id } });
    if (!prescription) return res.status(404).json({ success: false, error: 'Prescription not found' });

    const doctor = prescription.doctorId
      ? await prisma.doctor.findUnique({ where: { id: prescription.doctorId }, select: { fullName: true } })
      : null;

    res.json({ success: true, data: { ...prescription, doctorName: doctor?.fullName || null } });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch prescription' });
  }
});

module.exports = router;
