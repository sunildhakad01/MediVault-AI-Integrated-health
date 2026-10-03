const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma  = require('../config/prisma');
const { grantConsent } = require('../platform/consent/grants.ts');

const selfRead = policy({ action: 'self.read', resource: 'self' });
const selfWrite = policy({ action: 'self.write', resource: 'self' });
const ownAccount = policy({ action: 'account.self', resource: 'none' });
const { submitFabric }  = require('../services/fabricQueue.service');
const { notify }        = require('../services/notification.service');
const logger = require('../utils/logger.util');

const { hhmmToMinutes, isCalendarDate, toDateOnly, zonedToInstant } = require('../platform/time/zoned.ts');

// POST /api/patient/register
router.post('/register', policy({ action: 'self.write', resource: 'none' }), async (req, res) => {
  try {
    const { userId } = req.user;
    const { fullName, phone, dob, gender, bloodGroup, email, address, city, state, pincode, aadhaarLast4, emergencyContact } = req.body;
    if (!fullName || !phone)
      return res.status(400).json({ success: false, error: 'Missing required fields (fullName, phone)' });
    if (!/^\+91[2-9]\d{9}$/.test(phone))
      return res.status(400).json({ success: false, error: 'Invalid phone number' });

    const existing = await prisma.patient.findFirst({ where: { userId } });
    if (existing) return res.status(409).json({ success: false, error: 'Patient profile already exists' });

    const patient = await prisma.patient.create({
      data: {
        userId, fullName, phone, dob: toDateOnly(dob), gender,
        bloodGroup, email, address, city, state, pincode,
        aadhaarLast4: aadhaarLast4 ? String(aadhaarLast4).slice(-4) : null,
        emergencyContact: emergencyContact || {},
      },
    });

    res.status(201).json({ success: true, data: { id: patient.id, uniquePatientId: patient.uniquePatientId }, message: 'Patient registered' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Registration failed' });
  }
});

// GET /api/patient/profile
router.get('/profile', selfRead, async (req, res) => {
  try {
    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient profile not found' });
    const user = await prisma.user.findUnique({
      where: { userId: req.user.userId },
      select: { abhaId: true, abhaVerified: true },
    });
    res.json({ success: true, data: { ...patient, abhaId: user?.abhaId || null, abhaVerified: user?.abhaVerified || false } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch profile' });
  }
});

// PUT /api/patient/profile
router.put('/profile', selfWrite, async (req, res) => {
  try {
    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient profile not found' });
    const allowed = ['fullName', 'dob', 'gender', 'bloodGroup', 'alternatePhone', 'email', 'address', 'city', 'state', 'pincode', 'profilePhotoUrl', 'emergencyContact', 'healthInfo'];
    const data = {};
    for (const f of allowed) { if (req.body[f] !== undefined) data[f] = req.body[f]; }
    if (data.dob !== undefined) data.dob = toDateOnly(data.dob);
    const updated = await prisma.patient.update({ where: { id: patient.id }, data });
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Update failed' });
  }
});

// POST /api/patient/abha/link — ABHA/Aadhaar linkage (verification via ABDM sandbox in Phase 2)
router.post('/abha/link', selfWrite, async (req, res) => {
  try {
    const { abhaId, aadhaarLast4 } = req.body;
    if (!abhaId || !/^\d{14}$/.test(String(abhaId).replace(/-/g, '')))
      return res.status(400).json({ success: false, error: 'ABHA ID must be 14 digits' });
    if (aadhaarLast4 && !/^\d{4}$/.test(String(aadhaarLast4)))
      return res.status(400).json({ success: false, error: 'aadhaarLast4 must be exactly 4 digits' });

    const cleanAbha = String(abhaId).replace(/-/g, '');
    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient profile not found' });

    const existing = await prisma.user.findFirst({ where: { abhaId: cleanAbha, NOT: { userId: req.user.userId } } });
    if (existing) return res.status(409).json({ success: false, error: 'This ABHA ID is already linked to another account' });

    // abhaVerified stays false until the ABDM sandbox verification flow (Phase 2)
    await prisma.user.update({ where: { userId: req.user.userId }, data: { abhaId: cleanAbha, abhaVerified: false } });
    if (aadhaarLast4) await prisma.patient.update({ where: { id: patient.id }, data: { aadhaarLast4 } });

    res.json({
      success: true,
      data: { abhaId: cleanAbha, abhaVerified: false },
      message: 'ABHA ID linked. Verification with ABDM will complete in the next phase.',
    });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'ABHA linkage failed' });
  }
});

// POST /api/patient/abha/verify — verify the linked ABHA against the ABDM sandbox.
// Requires ABDM_CLIENT_ID/SECRET in env; returns 501 with guidance otherwise.
router.post('/abha/verify', selfWrite, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { userId: req.user.userId }, select: { abhaId: true, abhaVerified: true } });
    if (!user?.abhaId) return res.status(400).json({ success: false, error: 'Link an ABHA ID first' });
    if (user.abhaVerified) return res.json({ success: true, data: { abhaVerified: true }, message: 'Already verified' });

    if (!process.env.ABDM_CLIENT_ID || !process.env.ABDM_CLIENT_SECRET) {
      return res.status(501).json({
        success: false, code: 'ABDM_NOT_CONFIGURED',
        error: 'ABDM sandbox credentials not configured. Set ABDM_CLIENT_ID and ABDM_CLIENT_SECRET (register at https://sandbox.abdm.gov.in).',
      });
    }

    const axios = require('axios');
    const base = process.env.ABDM_BASE_URL || 'https://dev.abdm.gov.in';
    // Step 1: gateway session (proves credentials + connectivity)
    const session = await axios.post(`${base}/gateway/v0.5/sessions`, {
      clientId: process.env.ABDM_CLIENT_ID,
      clientSecret: process.env.ABDM_CLIENT_SECRET,
    }, { timeout: 15000 });
    const accessToken = session.data?.accessToken;
    if (!accessToken) throw new Error('ABDM session did not return an access token');

    // Step 2: verify the ABHA number exists via account search
    const search = await axios.post(`${base}/gateway/v1/registration/aadhaar/searchByHealthId`, {
      healthId: user.abhaId,
    }, { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 15000, validateStatus: () => true });

    const found = search.status === 200;
    if (found) {
      await prisma.user.update({ where: { userId: req.user.userId }, data: { abhaVerified: true } });
    }
    res.json({
      success: true,
      data: { abhaVerified: found },
      message: found ? 'ABHA verified with ABDM' : 'ABHA number not found in ABDM records',
    });
  } catch (err) {
    logger.error(`ABDM verify failed: ${err.message}`);
    res.status(502).json({ success: false, error: 'ABDM verification failed: ' + err.message });
  }
});

// GET /api/patient/appointments
router.get('/appointments', selfRead, async (req, res) => {
  try {
    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient not found' });
    const appointments = await prisma.appointment.findMany({
      where: { patientId: patient.id },
      orderBy: { startsAt: 'desc' },
      include: {
        doctor: { select: { id: true, fullName: true, specialization: true } },
        rating: { select: { id: true, stars: true } },
      },
    });
    res.json({ success: true, data: appointments });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch appointments' });
  }
});

// POST /api/patient/appointments
router.post('/appointments', policy({ action: 'appointment.write', resource: ['doctor', 'body.doctorId'] }), async (req, res) => {
  try {
    const { doctorId, appointmentDate, slotStart, slotEnd, reason, consultationType = 'in_person' } = req.body;
    if (!doctorId || !appointmentDate || !slotStart || !slotEnd)
      return res.status(400).json({ success: false, error: 'Missing required fields' });
    if (!['in_person', 'online'].includes(consultationType))
      return res.status(400).json({ success: false, error: 'consultationType must be in_person or online' });
    const startMinute = hhmmToMinutes(slotStart);
    const endMinute = hhmmToMinutes(slotEnd);
    if (!isCalendarDate(appointmentDate) || startMinute === null || endMinute === null || endMinute <= startMinute)
      return res.status(400).json({ success: false, error: 'appointmentDate must be YYYY-MM-DD and slots HH:MM with end after start' });

    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient profile not found. Please complete profile first.' });

    // The tenant comes from the doctor, never from the request (brief §3.4).
    const doctor = await prisma.doctor.findUnique({
      where: { id: doctorId },
      select: { offersOnlineConsult: true, hospitalId: true, hospital: { select: { timeZone: true, status: true } } },
    });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });
    if (!doctor.hospitalId || doctor.hospital?.status !== 'approved')
      return res.status(409).json({ success: false, code: 'DOCTOR_NOT_BOOKABLE', error: 'This doctor is not yet attached to an approved hospital or clinic' });
    if (consultationType === 'online' && !doctor.offersOnlineConsult)
      return res.status(400).json({ success: false, error: 'This doctor does not offer online consultations' });

    const startsAt = zonedToInstant(appointmentDate, startMinute, doctor.hospital.timeZone);
    const endsAt = zonedToInstant(appointmentDate, endMinute, doctor.hospital.timeZone);
    let appointment;
    try {
      appointment = await prisma.appointment.create({
        data: { patientId: patient.id, doctorId, hospitalId: doctor.hospitalId, startsAt, endsAt, reason, consultationType, status: 'scheduled' },
      });
    } catch (e) {
      // appointments_active_slot_key: one active booking per doctor per start instant (B-30)
      if (e.code === 'P2002') return res.status(409).json({ success: false, code: 'SLOT_TAKEN', error: 'This slot has just been booked. Please pick another.' });
      throw e;
    }

    // Consent default (brief §3.4): booking grants the appointment's clinician TREATMENT
    // access to everything except psychotherapy process notes, from now until 30 days
    // after the appointment. The booking screen shows this; the patient can decline
    // (consentToClinician: false) and can narrow, extend or revoke it later.
    let consentGrantId = null;
    if (req.body.consentToClinician !== false) {
      const clinician = await prisma.doctor.findUnique({ where: { id: doctorId }, select: { userId: true } });
      if (clinician?.userId) {
        const grant = await grantConsent(prisma, {
          patientId: patient.id,
          granteeUserId: clinician.userId,
          purpose: 'TREATMENT',
          validUntil: new Date(endsAt.getTime() + 30 * 24 * 3600 * 1000),
          sourceAppointmentId: appointment.id,
          actorUserId: req.user.userId,
          source: 'booking',
        });
        consentGrantId = grant.id;
      }
    }

    submitFabric({
      chaincode: 'healthcare', functionName: 'BookAppointment',
      args: [appointment.id, doctorId, patient.id, appointmentDate, `${slotStart}-${slotEnd}`, reason || ''],
      initiatedById: req.user.userId, initiatedByRole: 'patient',
    }).catch(() => {});

    notify({
      userId: req.user.userId, userType: 'patient', type: 'appointment',
      title: 'Appointment Booked',
      message: `Your appointment on ${appointmentDate} at ${slotStart} has been booked. ID: ${appointment.id}`,
      metadata: { appointmentId: appointment.id, doctorId, appointmentDate, slotStart },
    }).catch(() => {});

    res.status(201).json({ success: true, data: { ...appointment, consentGrantId } });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Booking failed' });
  }
});

// PUT /api/patient/appointments/:id/cancel
router.put('/appointments/:id/cancel', policy({ action: 'appointment.write', resource: ['appointment', 'params.id'] }), async (req, res) => {
  try {
    const { reason } = req.body;
    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    const appt    = await prisma.appointment.findFirst({ where: { id: req.params.id, patientId: patient?.id } });
    if (!appt) return res.status(404).json({ success: false, error: 'Appointment not found' });

    const updated = await prisma.appointment.update({
      where: { id: appt.id },
      data: { status: 'cancelled', cancelledBy: req.user.userId, cancellationReason: reason },
    });

    submitFabric({
      channel: 'appointments', functionName: 'logAppointmentEvent',
      args: [appt.id, appt.patientId, appt.doctorId, appt.hospitalId || '', 'cancelled', req.user.userId, new Date().toISOString()],
      initiatedById: req.user.userId, initiatedByRole: 'patient',
    }).catch(() => {});

    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Cancellation failed' });
  }
});

// GET /api/patient/prescriptions
router.get('/prescriptions', selfRead, async (req, res) => {
  try {
    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient not found' });

    submitFabric({ channel: 'access-logs', functionName: 'logAccess', args: [patient.id, 'prescriptions', req.user.userId, 'patient', 'prescription_list', new Date().toISOString()], initiatedById: req.user.userId, initiatedByRole: 'patient' }).catch(() => {});

    const prescriptions = await prisma.prescription.findMany({
      where: { patientId: patient.id },
      orderBy: { createdAt: 'desc' },
    });

    const doctorIds = [...new Set(prescriptions.map(p => p.doctorId).filter(Boolean))];
    const doctors   = doctorIds.length ? await prisma.doctor.findMany({ where: { id: { in: doctorIds } }, select: { id: true, fullName: true } }) : [];
    const doctorMap = Object.fromEntries(doctors.map(d => [d.id, d.fullName]));

    res.json({ success: true, data: prescriptions.map(p => ({ ...p, doctorName: doctorMap[p.doctorId] || null })) });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch prescriptions' });
  }
});

// GET /api/patient/lab-reports
router.get('/lab-reports', selfRead, async (req, res) => {
  try {
    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient not found' });
    submitFabric({ channel: 'access-logs', functionName: 'logAccess', args: [patient.id, 'lab-reports', req.user.userId, 'patient', 'lab_report_list', new Date().toISOString()], initiatedById: req.user.userId, initiatedByRole: 'patient' }).catch(() => {});
    const reports = await prisma.labReport.findMany({ where: { patientId: patient.id }, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: reports });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch lab reports' });
  }
});

// GET /api/patient/invoices
router.get('/invoices', selfRead, async (req, res) => {
  try {
    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient not found' });
    const invoices = await prisma.invoice.findMany({ where: { patientId: patient.id }, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: invoices });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch invoices' });
  }
});

// GET /api/patient/notifications
router.get('/notifications', ownAccount, async (req, res) => {
  try {
    const notifs = await prisma.notification.findMany({ where: { userId: req.user.userId }, orderBy: { createdAt: 'desc' }, take: 50 });
    res.json({ success: true, data: notifs });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch notifications' });
  }
});

// PUT /api/patient/notifications/read-all
router.put('/notifications/read-all', ownAccount, async (req, res) => {
  try {
    await prisma.notification.updateMany({ where: { userId: req.user.userId, read: false }, data: { read: true } });
    res.json({ success: true, message: 'All notifications marked as read' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to update notifications' });
  }
});

// GET /api/patient/medication-reminders
router.get('/medication-reminders', selfRead, async (req, res) => {
  try {
    const reminders = await prisma.medicationReminder.findMany({ where: { patientUserId: req.user.userId }, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: reminders });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch medication reminders' });
  }
});

// POST /api/patient/medication-reminders
router.post('/medication-reminders', selfWrite, async (req, res) => {
  try {
    const { prescriptionId, medicineName, frequency, reminderTimes, note } = req.body;
    if (!prescriptionId || !medicineName || !Array.isArray(reminderTimes) || reminderTimes.length === 0)
      return res.status(400).json({ success: false, error: 'prescriptionId, medicineName, and at least one reminderTime are required' });

    const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    for (const t of reminderTimes) {
      if (!timeRegex.test(t)) return res.status(400).json({ success: false, error: `Invalid time format: ${t}. Use HH:MM` });
    }

    const patient = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient not found' });

    const prescription = await prisma.prescription.findFirst({ where: { id: prescriptionId, patientId: patient.id } });
    if (!prescription) return res.status(404).json({ success: false, error: 'Prescription not found for this patient' });

    const existing = await prisma.medicationReminder.findFirst({ where: { patientUserId: req.user.userId, prescriptionId, medicineName } });
    let reminder, created;
    if (existing) {
      reminder = await prisma.medicationReminder.update({ where: { id: existing.id }, data: { reminderTimes, frequency: frequency || existing.frequency, note: note !== undefined ? note : existing.note, active: true } });
      created = false;
    } else {
      reminder = await prisma.medicationReminder.create({ data: { patientUserId: req.user.userId, patientId: patient.id, prescriptionId, medicineName, frequency: frequency || 'OD', reminderTimes, note: note || null, active: true } });
      created = true;
    }

    res.status(created ? 201 : 200).json({ success: true, data: reminder, message: created ? 'Reminder created' : 'Reminder updated' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to save medication reminder' });
  }
});

// DELETE /api/patient/medication-reminders/:id
router.delete('/medication-reminders/:id', policy({ action: 'self.write', resource: ['medication_reminder', 'params.id'] }), async (req, res) => {
  try {
    const reminder = await prisma.medicationReminder.findFirst({ where: { id: req.params.id, patientUserId: req.user.userId } });
    if (!reminder) return res.status(404).json({ success: false, error: 'Reminder not found' });
    await prisma.medicationReminder.update({ where: { id: reminder.id }, data: { active: false } });
    res.json({ success: true, message: 'Reminder deactivated' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to delete reminder' });
  }
});

// PUT /api/patient/medication-reminders/:id/toggle
router.put('/medication-reminders/:id/toggle', policy({ action: 'self.write', resource: ['medication_reminder', 'params.id'] }), async (req, res) => {
  try {
    const reminder = await prisma.medicationReminder.findFirst({ where: { id: req.params.id, patientUserId: req.user.userId } });
    if (!reminder) return res.status(404).json({ success: false, error: 'Reminder not found' });
    const updated = await prisma.medicationReminder.update({ where: { id: reminder.id }, data: { active: !reminder.active } });
    res.json({ success: true, data: updated, message: `Reminder ${updated.active ? 'activated' : 'deactivated'}` });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to toggle reminder' });
  }
});

module.exports = router;
