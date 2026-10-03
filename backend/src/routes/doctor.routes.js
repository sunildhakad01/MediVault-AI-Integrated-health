const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma  = require('../config/prisma');
const { professionFromDegree } = require('../platform/authz/profession.ts');

// Fields anyone may see on a doctor's public page (no contact details, documents or signature).
const PUBLIC_DOCTOR = {
  id: true, fullName: true, gender: true, specialization: true, degree: true, experienceYears: true,
  doctorType: true, hospitalId: true, department: true, designation: true, clinicName: true, clinicCity: true,
  clinicState: true, languagesSpoken: true, bio: true, profilePhotoUrl: true, status: true, averageRating: true,
  ratingCount: true, offersOnlineConsult: true, consultationFeePaise: true, availableForHomeVisits: true,
  professionType: true, hospital: { select: { id: true, name: true, city: true, state: true } },
};
const OWN_FIELDS = ['fullName', 'phone', 'email', 'profilePhotoUrl', 'bio', 'consultationFee', 'experienceYears', 'languagesSpoken', 'digitalSignatureUrl', 'clinicName', 'clinicAddress', 'clinicCity', 'clinicState', 'clinicPincode', 'clinicPhone'];
const { submitFabric }  = require('../services/fabricQueue.service');
const logger = require('../utils/logger.util');
const { rupeesToPaise } = require('../platform/money/paise.ts');
const { DEFAULT_TIME_ZONE, isCalendarDate, localDayRange } = require('../platform/time/zoned.ts');

// POST /api/doctor/register
router.post('/register', policy({ action: 'clinician.profile', resource: 'none' }), async (req, res) => {
  try {
    const { userId } = req.user;
    const {
      fullName, email, phone, medicalCouncilRegNo, medicalCouncil, degree,
      specialization, experienceYears, consultationFee, doctorType,
      hospitalId, clinicName, clinicAddress, clinicCity, clinicState, clinicPincode, clinicPhone,
      serviceAreas, availableForHomeVisits, languagesSpoken, documents,
    } = req.body;

    if (!fullName || !email || !phone || !medicalCouncilRegNo || !medicalCouncil || !degree || !specialization || !consultationFee || !doctorType)
      return res.status(400).json({ success: false, error: 'Missing required fields' });

    if (!/^\+91[2-9]\d{9}$/.test(phone))
      return res.status(400).json({ success: false, error: 'Invalid phone number' });
    const consultationFeePaise = rupeesToPaise(consultationFee);
    if (consultationFeePaise === null) return res.status(400).json({ success: false, error: 'consultationFee must be a non-negative amount in rupees' });

    const existing = await prisma.doctor.findFirst({ where: { userId } });
    if (existing) return res.status(409).json({ success: false, error: 'Doctor profile already exists for this user' });
    // A hospital doctor joins a hospital they are a member of (invitation), never one named by the client.
    if (doctorType === 'hospital' && !req.policyActor.memberships.includes(hospitalId)) {
      return res.status(403).json({ success: false, error: 'You are not a member of that hospital' });
    }

    const doctor = await prisma.doctor.create({
      data: {
        userId, fullName, email, phone, medicalCouncilRegNo, medicalCouncil, degree,
        specialization,
        professionType: professionFromDegree(degree),
        experienceYears: parseInt(experienceYears) || 0,
        consultationFeePaise,
        doctorType,
        hospitalId: doctorType === 'hospital' ? hospitalId : null,
        clinicName, clinicAddress, clinicCity, clinicState, clinicPincode, clinicPhone,
        serviceAreas: serviceAreas || [],
        availableForHomeVisits: !!availableForHomeVisits,
        languagesSpoken: languagesSpoken || [],
        documents: documents || [],
        status: doctorType === 'hospital' ? 'pending_hospital' : 'pending_admin',
      },
    });

    res.status(201).json({ success: true, data: { id: doctor.id, status: doctor.status }, message: 'Doctor registered successfully' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Registration failed' });
  }
});

// GET /api/doctor/search/available
router.get('/search/available', policy({ public: 'public doctor directory search (approved doctors only)' }), async (req, res) => {
  try {
    const { specialization, name, city, state, language, minRating, consultationType, page = 1, limit = 20 } = req.query;
    const where = { status: 'approved' };
    if (specialization) where.specialization = { contains: specialization, mode: 'insensitive' };
    if (name) where.fullName = { contains: name, mode: 'insensitive' };
    // City/state: match the doctor's clinic OR their hospital's location
    if (city) where.OR = [
      { clinicCity: { contains: city, mode: 'insensitive' } },
      { hospital: { city: { contains: city, mode: 'insensitive' } } },
    ];
    if (state) where.AND = [...(where.AND || []), {
      OR: [
        { clinicState: { contains: state, mode: 'insensitive' } },
        { hospital: { state: { contains: state, mode: 'insensitive' } } },
      ],
    }];
    if (language) where.languagesSpoken = { has: language };
    if (minRating) where.averageRating = { gte: parseFloat(minRating) };
    if (consultationType === 'online') where.offersOnlineConsult = true;

    const doctors = await prisma.doctor.findMany({
      where,
      select: PUBLIC_DOCTOR,
      orderBy: [{ averageRating: 'desc' }, { fullName: 'asc' }],
      take: parseInt(limit),
      skip: (parseInt(page) - 1) * parseInt(limit),
    });
    res.json({ success: true, data: doctors });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Search failed' });
  }
});

// GET /api/doctor/profile
router.get('/profile', policy({ action: 'clinician.profile', resource: 'none' }), async (req, res) => {
  try {
    const user   = await prisma.user.findFirst({ where: { userId: req.user.userId }, select: { userId: true, email: true, metadata: true } });
    const doctor = await prisma.doctor.findFirst({ where: { userId: req.user.userId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor profile not found' });
    res.json({ success: true, data: { ...doctor, metadata: user?.metadata } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch profile' });
  }
});

// PUT /api/doctor/profile — the signed-in doctor updates their own profile
router.put('/profile', policy({ action: 'clinician.profile', resource: 'none' }), async (req, res) => {
  try {
    const doctor = await prisma.doctor.findFirst({ where: { userId: req.user.userId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor profile not found' });
    const data = ownChanges(req.body);
    if (data.error) return res.status(400).json({ success: false, error: data.error });
    const updated = await prisma.doctor.update({ where: { id: doctor.id }, data: data.changes });
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Update failed' });
  }
});

function ownChanges(body) {
  const changes = {};
  for (const f of OWN_FIELDS) { if (body[f] !== undefined) changes[f] = body[f]; }
  if (changes.consultationFee !== undefined) {
    const paise = rupeesToPaise(changes.consultationFee);
    if (paise === null) return { error: 'consultationFee must be a non-negative amount in rupees' };
    delete changes.consultationFee;
    changes.consultationFeePaise = paise;
  }
  return { changes };
}

// GET /api/doctor/by-user/:userId — only your own
router.get('/by-user/:userId', policy({ action: 'account.self', resource: ['user', 'params.userId'] }), async (req, res) => {
  try {
    const doctor = await prisma.doctor.findFirst({ where: { userId: req.params.userId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor profile not found' });
    res.json({ success: true, data: doctor });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch doctor' });
  }
});

// GET /api/doctor/:id
router.get('/:id', policy({ public: 'doctor public profile page (public fields only)' }), async (req, res) => {
  try {
    const doctor = await prisma.doctor.findUnique({ where: { id: req.params.id }, select: PUBLIC_DOCTOR });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });
    res.json({ success: true, data: doctor });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch doctor' });
  }
});

// PUT /api/doctor/:id
router.put('/:id', policy({ action: 'clinician.profile', resource: ['doctor', 'params.id'] }), async (req, res) => {
  try {
    const data = ownChanges(req.body);
    if (data.error) return res.status(400).json({ success: false, error: data.error });
    const updated = await prisma.doctor.update({ where: { id: req.params.id }, data: data.changes });
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Update failed' });
  }
});

// GET /api/doctor/:id/appointments
router.get('/:id/appointments', policy({ action: 'clinician.records', resource: ['doctor', 'params.id'] }), async (req, res) => {
  try {
    const { date, status } = req.query;
    const where = { doctorId: req.params.id };
    if (date) {
      if (!isCalendarDate(date)) return res.status(400).json({ success: false, error: 'date must be YYYY-MM-DD' });
      const doc = await prisma.doctor.findUnique({ where: { id: req.params.id }, select: { hospital: { select: { timeZone: true } } } });
      where.startsAt = localDayRange(date, doc?.hospital?.timeZone || DEFAULT_TIME_ZONE);
    }
    if (status) where.status = status;
    const appointments = await prisma.appointment.findMany({ where, orderBy: { startsAt: 'asc' } });
    res.json({ success: true, data: appointments });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch appointments' });
  }
});

// GET /api/doctor/:id/patients — distinct patients this doctor has appointments with,
// including their human-readable uniquePatientId so the UI can auto-fill prescriptions.
router.get('/:id/patients', policy({ action: 'clinician.records', resource: ['doctor', 'params.id'] }), async (req, res) => {
  try {
    const appts = await prisma.appointment.findMany({
      where: { doctorId: req.params.id },
      select: { patientId: true },
      distinct: ['patientId'],
    });
    const ids = appts.map((a) => a.patientId).filter(Boolean);
    const patients = ids.length
      ? await prisma.patient.findMany({
          where: { id: { in: ids } },
          select: {
            id: true, uniquePatientId: true, fullName: true,
            gender: true, bloodGroup: true, dob: true, phone: true,
          },
          orderBy: { fullName: 'asc' },
        })
      : [];
    res.json({ success: true, data: patients });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch patients' });
  }
});

// PUT /api/doctor/appointments/:appointmentId/status
router.put('/appointments/:appointmentId/status', policy({ action: 'appointment.write', resource: ['appointment', 'params.appointmentId'] }), async (req, res) => {
  try {
    const { status, notes } = req.body;
    const appt = await prisma.appointment.findUnique({ where: { id: req.params.appointmentId } });
    if (!appt) return res.status(404).json({ success: false, error: 'Appointment not found' });

    const updated = await prisma.appointment.update({ where: { id: appt.id }, data: { status, ...(notes && { notes }) } });

    submitFabric({
      channel: 'appointments', functionName: 'logAppointmentEvent',
      args: [appt.id, appt.patientId, appt.doctorId, appt.hospitalId || '', status, req.user.userId, new Date().toISOString()],
      initiatedById: req.user.userId, initiatedByRole: 'doctor',
    }).catch(() => {});

    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Status update failed' });
  }
});

// POST /api/doctor/complete-first-login
router.post('/complete-first-login', policy({ action: 'account.self', resource: 'none' }), async (req, res) => {
  try {
    const user = await prisma.user.findFirst({ where: { userId: req.user.userId } });
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });
    const meta = { ...(user.metadata || {}), firstLoginCompleted: true, tempPinExpiresAt: null };
    await prisma.user.update({ where: { userId: req.user.userId }, data: { metadata: meta } });
    res.json({ success: true, message: 'First login completed' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to mark first login complete' });
  }
});

module.exports = router;
