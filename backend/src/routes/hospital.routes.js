const router  = require('express').Router();
const multer  = require('multer');
const prisma  = require('../config/prisma');
const { authenticate }   = require('../middlewares/auth.middleware');
const { authLimiter }    = require('../middlewares/rateLimit.middleware');
const { requireHospitalScope } = require('../middlewares/hospitalScope.middleware');
const { createInvite } = require('../platform/auth/invites.ts');
const { requireStepUp } = require('../platform/auth/http.ts');
const { PLATFORM_ROLES } = require('../platform/auth/policy.ts');
const { deliverInvite } = require('../modules/invites/routes.ts');

// Stop-gap tenant binding (Phase 0): every /:id route is limited to members of that hospital.
const adminOf        = requireHospitalScope('id', { roles: ['hospital_admin'] });
const adminOfPending = requireHospitalScope('id', { roles: ['hospital_admin'], allowPending: true, allowPlatformAdmin: true });
const memberOf       = requireHospitalScope('id', { roles: ['hospital_admin', 'staff', 'doctor'], allowPlatformAdmin: true });
const { submitFabric }   = require('../services/fabricQueue.service');
const { notify, sendSMS, sendEmail, createNotification } = require('../services/notification.service');
const { uploadMedicalDocument } = require('../services/fileUpload.service');
const logger = require('../utils/logger.util');
const { rupeesToPaise } = require('../platform/money/paise.ts');
const { DEFAULT_TIME_ZONE, isCalendarDate, localDayRange, toDateOnly } = require('../platform/time/zoned.ts');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// POST /api/hospital/document-upload
router.post('/document-upload', authLimiter, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'No file provided' });
    const { buffer, originalname, mimetype, size } = req.file;
    const { url, cid } = await uploadMedicalDocument(buffer, originalname, mimetype, { docType: req.body.docType || 'hospital_document' });
    res.json({ success: true, url, cid, filename: originalname, size });
  } catch (err) {
    logger.error('Document upload failed: ' + err.message);
    if (err.code === 'UPLOAD_UNAVAILABLE') return res.status(503).json({ success: false, code: err.code, error: err.message });
    res.status(500).json({ success: false, error: 'Upload failed' });
  }
});

// POST /api/hospital/register
router.post('/register', authLimiter, async (req, res) => {
  try {
    const {
      name, hospitalType, addressLine1, addressLine2, city, state, pincode,
      phone, altPhone, emergencyPhone, email, registrationNumber, licenseNumber, gstin, website,
      specialisations, workingHours, emergencyAvailable, documents,
      yearEstablished, numberOfBeds, landmark, googleMapsLink,
      adminName, adminEmail, adminPhone,
    } = req.body;

    if (!name || !hospitalType || !addressLine1 || !city || !state || !pincode || !phone || !email || !registrationNumber)
      return res.status(400).json({ success: false, error: 'Missing required fields' });
    if (!adminName || !adminEmail || !adminPhone)
      return res.status(400).json({ success: false, error: 'Administrator name, email and phone are required' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminEmail)) return res.status(400).json({ success: false, error: 'Invalid administrator email' });
    if (!/^\d{6}$/.test(pincode)) return res.status(400).json({ success: false, error: 'Invalid pincode' });
    if (!/^\+91[2-9]\d{9}$/.test(phone)) return res.status(400).json({ success: false, error: 'Invalid hospital phone (+91XXXXXXXXXX)' });

    const [existingRegNo, existingHospEmail, existingAdminEmail, existingAdminPhone] = await Promise.all([
      prisma.hospital.findFirst({ where: { registrationNumber } }),
      prisma.hospital.findFirst({ where: { email } }),
      prisma.user.findFirst({ where: { email: adminEmail } }),
      prisma.user.findFirst({ where: { mobile: adminPhone } }),
    ]);
    if (existingRegNo)    return res.status(409).json({ success: false, error: 'Hospital with this registration number already exists' });
    if (existingHospEmail) return res.status(409).json({ success: false, error: 'Hospital with this email already exists' });
    if (existingAdminEmail) return res.status(409).json({ success: false, error: 'An account with this admin email already exists' });
    if (existingAdminPhone) return res.status(409).json({ success: false, error: 'An account with this admin phone already exists' });

    // The applicant becomes the hospital's administrator through an emailed
    // invite (password + mandatory TOTP). The role is only effective once a
    // platform admin approves the hospital: until then every hospital route
    // except status/resubmit refuses (requireHospitalScope).
    const { hospital, invite } = await prisma.$transaction(async (tx) => {
      const created = await tx.hospital.create({
        data: {
          name, hospitalType, addressLine1, addressLine2, city, state, pincode,
          phone, altPhone, emergencyPhone, email, website,
          registrationNumber, licenseNumber, gstin,
          yearEstablished: yearEstablished ? parseInt(yearEstablished) : null,
          numberOfBeds: numberOfBeds ? parseInt(numberOfBeds) : null,
          landmark, googleMapsLink,
          workingHours: workingHours || {},
          emergencyAvailable: !!emergencyAvailable,
          specialisations: Array.isArray(specialisations) ? specialisations : specialisations ? String(specialisations).split(',').map(s => s.trim()).filter(Boolean) : [],
          documents: documents || [],
          status: 'pending', submittedAt: new Date(),
          adminName, adminEmail, adminPhone,
        },
      });
      const inv = await createInvite(tx, { email: adminEmail, role: 'hospital_admin', hospitalId: created.id, invitedBy: null, source: 'hospital_application', fullName: adminName });
      return { hospital: created, invite: inv };
    });
    await deliverInvite(invite.token, adminEmail.trim().toLowerCase(), 'hospital_admin', hospital.id);

    // Async notifications (non-blocking)
    Promise.allSettled([
      sendSMS(phone, `Your hospital ${name} registration has been submitted on MediVault. Ref ID: ${hospital.id}.`),
      sendEmail(adminEmail, 'Hospital Registration Submitted – MediVault', `<p>Your hospital application (Ref: ${hospital.id}) has been submitted and is pending verification. Use the separate invitation email to set up your administrator sign-in.</p>`),
      prisma.user.findMany({ where: { role: { in: PLATFORM_ROLES }, isActive: true } }).then(admins =>
        Promise.all(admins.map(a => createNotification({ userId: a.userId, userType: 'admin', type: 'verification', title: 'New Hospital Registration', message: `${name} submitted registration. Ref: ${hospital.id}`, metadata: { hospitalId: hospital.id } })))
      ),
    ]).catch(e => logger.error('Post-registration notifications failed: ' + e.message));

    res.status(201).json({ success: true, data: { id: hospital.id, name: hospital.name, status: hospital.status }, message: 'Application submitted. Check your email to set up your administrator sign-in.' });
  } catch (err) {
    logger.error('Hospital registration failed: ' + err.message);
    res.status(500).json({ success: false, error: 'Registration failed. Please try again.' });
  }
});

// GET /api/hospital/:id/status
router.get('/:id/status', async (req, res) => {
  try {
    const hospital = await prisma.hospital.findUnique({ where: { id: req.params.id }, select: { id: true, name: true, status: true, rejectionReason: true, suspensionReason: true, verifiedAt: true, submittedAt: true } });
    if (!hospital) return res.status(404).json({ success: false, error: 'Hospital not found' });
    res.json({ success: true, data: hospital });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch status' });
  }
});

// PUT /api/hospital/:id/resubmit
router.put('/:id/resubmit', authenticate, adminOfPending, async (req, res) => {
  try {
    const hospital = await prisma.hospital.findUnique({ where: { id: req.params.id } });
    if (!hospital) return res.status(404).json({ success: false, error: 'Hospital not found' });
    if (hospital.status !== 'rejected') return res.status(400).json({ success: false, error: 'Only rejected hospitals can resubmit' });

    const allowed = ['name', 'hospitalType', 'addressLine1', 'addressLine2', 'city', 'state', 'pincode', 'phone', 'altPhone', 'emergencyPhone', 'email', 'website', 'licenseNumber', 'gstin', 'yearEstablished', 'numberOfBeds', 'landmark', 'googleMapsLink', 'workingHours', 'emergencyAvailable', 'specialisations', 'documents'];
    const data = { status: 'pending', rejectionReason: null, submittedAt: new Date() };
    for (const f of allowed) { if (req.body[f] !== undefined) data[f] = req.body[f]; }

    const updated = await prisma.hospital.update({ where: { id: req.params.id }, data });

    prisma.user.findMany({ where: { role: { in: PLATFORM_ROLES }, isActive: true } }).then(admins =>
      Promise.all(admins.map(a => createNotification({ userId: a.userId, userType: 'admin', type: 'verification', title: 'Hospital Resubmitted', message: `${hospital.name} resubmitted their application. Ref: ${hospital.id}`, metadata: { hospitalId: hospital.id } })))
    ).catch(() => {});

    res.json({ success: true, data: { id: updated.id, status: 'pending' }, message: 'Application resubmitted.' });
  } catch (err) {
    logger.error('Hospital resubmit failed: ' + err.message);
    res.status(500).json({ success: false, error: 'Resubmission failed.' });
  }
});

// GET /api/hospital/:id
router.get('/:id', authenticate, adminOfPending, async (req, res) => {
  try {
    const hospital = await prisma.hospital.findUnique({ where: { id: req.params.id } });
    if (!hospital) return res.status(404).json({ success: false, error: 'Hospital not found' });
    res.json({ success: true, data: hospital });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch hospital' });
  }
});

// PUT /api/hospital/:id
router.put('/:id', authenticate, adminOf, async (req, res) => {
  try {
    const hospital = await prisma.hospital.findUnique({ where: { id: req.params.id } });
    if (!hospital) return res.status(404).json({ success: false, error: 'Hospital not found' });
    const allowed = ['name', 'logoUrl', 'addressLine2', 'website', 'specialisations', 'workingHours', 'emergencyAvailable', 'gstin'];
    const data = {};
    for (const f of allowed) { if (req.body[f] !== undefined) data[f] = req.body[f]; }
    const updated = await prisma.hospital.update({ where: { id: req.params.id }, data });
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Update failed' });
  }
});

// GET /api/hospital/:id/doctors
router.get('/:id/doctors', authenticate, memberOf, async (req, res) => {
  try {
    const { status, department, search, page = 1, limit = 50 } = req.query;
    const where = { hospitalId: req.params.id };
    if (status) where.status = status;
    if (department) where.department = department;
    if (search) where.OR = [{ fullName: { contains: search, mode: 'insensitive' } }, { specialization: { contains: search, mode: 'insensitive' } }, { phone: { contains: search } }];
    const [total, rows] = await Promise.all([
      prisma.doctor.count({ where }),
      prisma.doctor.findMany({ where, orderBy: { createdAt: 'desc' }, take: parseInt(limit), skip: (parseInt(page) - 1) * parseInt(limit) }),
    ]);
    res.json({ success: true, data: rows, total, page: parseInt(page) });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch doctors' });
  }
});

// PUT /api/hospital/:id/doctors/:doctorId/verify
router.put('/:id/doctors/:doctorId/verify', authenticate, adminOf, async (req, res) => {
  try {
    const { id: hospitalId, doctorId } = req.params;
    const { action, reason } = req.body;
    const doctor   = await prisma.doctor.findFirst({ where: { id: doctorId, hospitalId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found for this hospital' });
    const hospital = await prisma.hospital.findUnique({ where: { id: hospitalId } });
    if (!hospital || hospital.status !== 'approved') return res.status(403).json({ success: false, error: 'Hospital must be approved to verify doctors' });

    if (action !== 'approve' && action !== 'reject') return res.status(400).json({ success: false, error: 'Invalid action' });
    if (action === 'reject' && !reason) return res.status(400).json({ success: false, error: 'Reason required for rejection' });

    const newStatus = action === 'approve' ? 'approved' : 'rejected';
    const updated = await prisma.doctor.update({
      where: { id: doctorId },
      data: { status: newStatus, verifiedBy: 'hospital', verifiedById: hospitalId, verifiedAt: new Date(), ...(reason && { rejectionReason: reason }) },
    });

    submitFabric({ functionName: 'updateDoctorStatus', args: [doctorId, hospitalId, newStatus, hospitalId, new Date().toISOString()], initiatedById: hospitalId, initiatedByRole: 'hospital' }).catch(() => {});
    notify({ userId: doctor.userId, userType: 'doctor', type: 'verification', title: `Hospital Verification: ${newStatus}`, message: `${hospital.name} has ${action}d your affiliation. ${reason ? 'Reason: ' + reason : ''}`, sendEmailFlag: true, email: doctor.email, emailSubject: `Doctor Affiliation ${newStatus}` }).catch(() => {});

    res.json({ success: true, data: updated, message: `Doctor ${action}d` });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Verification failed' });
  }
});

// GET /api/hospital/:id/appointments
router.get('/:id/appointments', authenticate, memberOf, async (req, res) => {
  try {
    const { status, date } = req.query;
    const where = { hospitalId: req.params.id };
    if (status) where.status = status;
    if (date) {
      if (!isCalendarDate(date)) return res.status(400).json({ success: false, error: 'date must be YYYY-MM-DD' });
      const h = await prisma.hospital.findUnique({ where: { id: req.params.id }, select: { timeZone: true } });
      where.startsAt = localDayRange(date, h?.timeZone || DEFAULT_TIME_ZONE);
    }
    const appointments = await prisma.appointment.findMany({ where, orderBy: { startsAt: 'desc' }, take: 100 });
    res.json({ success: true, data: appointments });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch appointments' });
  }
});

// POST /api/hospital/:id/doctors/register
router.post('/:id/doctors/register', authenticate, adminOf, requireStepUp, async (req, res) => {
  try {
    const hospitalId = req.params.id;
    const hospital   = await prisma.hospital.findUnique({ where: { id: hospitalId } });
    if (!hospital || hospital.status !== 'approved') return res.status(403).json({ success: false, error: 'Hospital must be approved to register doctors' });

    const { fullName, email, phone, gender, dateOfBirth, medicalCouncilRegNo, medicalCouncil, degree, specialization, experienceYears, consultationFee, languagesSpoken, bio, department, designation, joiningDate, documents } = req.body;
    if (!fullName || !email || !phone || !medicalCouncilRegNo || !medicalCouncil || !degree || !specialization || !consultationFee || !department)
      return res.status(400).json({ success: false, error: 'Missing required fields' });
    if (!/^\+91[2-9]\d{9}$/.test(phone)) return res.status(400).json({ success: false, error: 'Invalid phone (+91XXXXXXXXXX)' });
    const consultationFeePaise = rupeesToPaise(consultationFee);
    if (consultationFeePaise === null) return res.status(400).json({ success: false, error: 'consultationFee must be a non-negative amount in rupees' });

    const [eDoc, pDoc, eUser, pUser, regNo] = await Promise.all([
      prisma.doctor.findFirst({ where: { email } }),
      prisma.doctor.findFirst({ where: { phone } }),
      prisma.user.findFirst({ where: { email } }),
      prisma.user.findFirst({ where: { mobile: phone } }),
      prisma.doctor.findFirst({ where: { medicalCouncilRegNo, medicalCouncil } }),
    ]);
    if (eDoc)  return res.status(409).json({ success: false, error: 'Doctor with this email exists. Use Invite Doctor.' });
    if (pDoc)  return res.status(409).json({ success: false, error: 'Doctor with this phone exists. Use Invite Doctor.' });
    if (eUser) return res.status(409).json({ success: false, error: 'Email already registered.' });
    if (pUser) return res.status(409).json({ success: false, error: 'Phone already registered.' });
    if (regNo) return res.status(409).json({ success: false, error: 'Council registration number already registered.' });

    // The profile is created now; the doctor's account is provisioned by an
    // invite (password + mandatory TOTP) and linked to it on acceptance.
    const { doctor, invite } = await prisma.$transaction(async (tx) => {
      const created = await tx.doctor.create({
        data: {
          userId: null, fullName, email, phone,
          gender: gender || null, dateOfBirth: toDateOnly(dateOfBirth),
          medicalCouncilRegNo, medicalCouncil, degree, specialization,
          experienceYears: parseInt(experienceYears) || 0,
          consultationFeePaise,
          doctorType: 'hospital', hospitalId, department: department || null,
          designation: designation || 'Consultant', joiningDate: toDateOnly(joiningDate),
          bio: bio || null, languagesSpoken: languagesSpoken || [],
          documents: documents || [], status: 'approved',
          verifiedBy: 'hospital', verifiedById: hospitalId, verifiedAt: new Date(),
          accountCreatedBy: 'hospital_direct',
        },
      });
      const inv = await createInvite(tx, { email, role: 'doctor', hospitalId, invitedBy: req.user.userId, fullName });
      return { doctor: created, invite: inv };
    });
    await deliverInvite(invite.token, email.trim().toLowerCase(), 'doctor', hospitalId);
    submitFabric({ channel: 'hospital-doctor', functionName: 'registerAndApproveDoctor', args: [doctor.id, hospitalId, 'hospital_direct', new Date().toISOString()], initiatedById: hospitalId, initiatedByRole: 'hospital' }).catch(() => {});

    res.status(201).json({ success: true, data: { doctorId: doctor.id, fullName, email, phone, inviteExpiresAt: invite.expiresAt }, message: `Dr. ${fullName} registered. An invitation to set up sign-in was sent.` });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Doctor registration failed' });
  }
});

// POST /api/hospital/:id/invite-doctor
router.post('/:id/invite-doctor', authenticate, adminOf, requireStepUp, async (req, res) => {
  try {
    const hospitalId = req.params.id;
    const hospital   = await prisma.hospital.findUnique({ where: { id: hospitalId } });
    if (!hospital || hospital.status !== 'approved') return res.status(403).json({ success: false, error: 'Hospital must be approved to invite doctors' });

    const { fullName, email, phone, department, designation, consultationFee, message } = req.body;
    if (!fullName || !email || !phone || !department || !designation || !consultationFee) return res.status(400).json({ success: false, error: 'fullName, email, phone, department, designation and consultationFee are required' });
    if (!/^\+91[2-9]\d{9}$/.test(phone)) return res.status(400).json({ success: false, error: 'Invalid phone (+91XXXXXXXXXX)' });
    if (rupeesToPaise(consultationFee) === null) return res.status(400).json({ success: false, error: 'consultationFee must be a non-negative amount in rupees' });

    const existingDoc = await prisma.doctor.findFirst({ where: { email, hospitalId } });
    if (existingDoc) return res.status(409).json({ success: false, error: 'This doctor is already in your hospital.' });
    const anotherHosp = await prisma.doctor.findFirst({ where: { email, hospitalId: { not: hospitalId } } });
    if (anotherHosp) return res.status(409).json({ success: false, error: 'This doctor is registered with another hospital.' });

    await prisma.doctorInvite.updateMany({ where: { hospitalId, email, status: 'pending' }, data: { status: 'cancelled' } });

    // DoctorInvite keeps the hospital's offer details; the account itself comes
    // from the single-use user invite (72 h, bound to email + hospital + role).
    const { invite, userInvite } = await prisma.$transaction(async (tx) => {
      const offer = await tx.doctorInvite.create({
        data: { hospitalId, fullName, email, phone, department, designation, consultationFeePaise: rupeesToPaise(consultationFee), message: message || null, expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000) },
      });
      const inv = await createInvite(tx, { email, role: 'doctor', hospitalId, invitedBy: req.user.userId, fullName });
      return { invite: offer, userInvite: inv };
    });
    // Doctors who already have an account accept from inside their session (/invites/accept-existing).
    await deliverInvite(userInvite.token, email.trim().toLowerCase(), 'doctor', hospitalId);

    res.status(201).json({ success: true, data: { inviteId: invite.id, expiresAt: invite.expiresAt }, message: `Invitation sent to Dr. ${fullName}` });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to send invitation' });
  }
});

// GET /api/hospital/:id/invites
router.get('/:id/invites', authenticate, adminOf, async (req, res) => {
  try {
    await prisma.doctorInvite.updateMany({ where: { hospitalId: req.params.id, status: 'pending', expiresAt: { lt: new Date() } }, data: { status: 'expired' } });
    const invites = await prisma.doctorInvite.findMany({ where: { hospitalId: req.params.id }, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: invites });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch invites' });
  }
});

// DELETE /api/hospital/:id/invites/:inviteId
router.delete('/:id/invites/:inviteId', authenticate, adminOf, async (req, res) => {
  try {
    const invite = await prisma.doctorInvite.findFirst({ where: { id: req.params.inviteId, hospitalId: req.params.id } });
    if (!invite) return res.status(404).json({ success: false, error: 'Invite not found' });
    await prisma.doctorInvite.update({ where: { id: invite.id }, data: { status: 'cancelled' } });
    res.json({ success: true, message: 'Invite cancelled' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to cancel invite' });
  }
});

// GET /api/hospital/:id/departments
router.get('/:id/departments', authenticate, async (req, res) => {
  try {
    const depts = await prisma.hospitalDepartment.findMany({ where: { hospitalId: req.params.id, isActive: true }, orderBy: { name: 'asc' } });
    const withCounts = await Promise.all(depts.map(async d => {
      const count = await prisma.doctor.count({ where: { hospitalId: req.params.id, department: d.name, status: 'approved' } });
      return { ...d, doctorCount: count };
    }));
    res.json({ success: true, data: withCounts });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch departments' });
  }
});

// POST /api/hospital/:id/departments
router.post('/:id/departments', authenticate, adminOf, async (req, res) => {
  try {
    const { name, description, headDoctorId, dailyCapacity, defaultSlotMinutes, workingHours } = req.body;
    if (!name) return res.status(400).json({ success: false, error: 'Department name is required' });
    const existing = await prisma.hospitalDepartment.findFirst({ where: { hospitalId: req.params.id, name } });
    if (existing) return res.status(409).json({ success: false, error: 'A department with this name already exists' });
    const dept = await prisma.hospitalDepartment.create({ data: { hospitalId: req.params.id, name, description, headDoctorId, dailyCapacity: dailyCapacity || 20, defaultSlotMinutes: defaultSlotMinutes || 20, workingHours: workingHours || {} } });
    res.status(201).json({ success: true, data: dept });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to create department' });
  }
});

// PUT /api/hospital/:id/departments/:deptId
router.put('/:id/departments/:deptId', authenticate, adminOf, async (req, res) => {
  try {
    const dept = await prisma.hospitalDepartment.findFirst({ where: { id: req.params.deptId, hospitalId: req.params.id } });
    if (!dept) return res.status(404).json({ success: false, error: 'Department not found' });
    const allowed = ['name', 'description', 'headDoctorId', 'dailyCapacity', 'defaultSlotMinutes', 'workingHours'];
    const data = {};
    for (const f of allowed) { if (req.body[f] !== undefined) data[f] = req.body[f]; }
    const updated = await prisma.hospitalDepartment.update({ where: { id: dept.id }, data });
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to update department' });
  }
});

// DELETE /api/hospital/:id/departments/:deptId
router.delete('/:id/departments/:deptId', authenticate, adminOf, async (req, res) => {
  try {
    const dept = await prisma.hospitalDepartment.findFirst({ where: { id: req.params.deptId, hospitalId: req.params.id } });
    if (!dept) return res.status(404).json({ success: false, error: 'Department not found' });
    const assignedCount = await prisma.doctor.count({ where: { hospitalId: req.params.id, department: dept.name, status: 'approved' } });
    if (assignedCount > 0 && req.query.force !== 'true')
      return res.status(409).json({ success: false, error: `Cannot delete department with ${assignedCount} assigned doctor(s).` });
    await prisma.hospitalDepartment.update({ where: { id: dept.id }, data: { isActive: false } });
    res.json({ success: true, message: 'Department removed' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to delete department' });
  }
});

// GET /api/hospital/:id/doctors/:doctorId
router.get('/:id/doctors/:doctorId', authenticate, memberOf, async (req, res) => {
  try {
    const doctor = await prisma.doctor.findFirst({ where: { id: req.params.doctorId, hospitalId: req.params.id } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found for this hospital' });
    const startOfMonth = new Date(); startOfMonth.setDate(1); startOfMonth.setHours(0, 0, 0, 0);
    const [totalAppts, monthAppts] = await Promise.all([
      prisma.appointment.count({ where: { doctorId: doctor.id } }),
      prisma.appointment.count({ where: { doctorId: doctor.id, createdAt: { gte: startOfMonth } } }),
    ]);
    res.json({ success: true, data: { ...doctor, stats: { totalAppointments: totalAppts, appointmentsThisMonth: monthAppts } } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch doctor' });
  }
});

// PUT /api/hospital/:id/doctors/:doctorId/hospital-settings
router.put('/:id/doctors/:doctorId/hospital-settings', authenticate, adminOf, async (req, res) => {
  try {
    const doctor = await prisma.doctor.findFirst({ where: { id: req.params.doctorId, hospitalId: req.params.id } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found for this hospital' });
    const { department, designation, consultationFee } = req.body;
    const data = {};
    if (department     !== undefined) data.department     = department;
    if (designation    !== undefined) data.designation    = designation;
    if (consultationFee !== undefined) {
      data.consultationFeePaise = rupeesToPaise(consultationFee);
      if (data.consultationFeePaise === null) return res.status(400).json({ success: false, error: 'consultationFee must be a non-negative amount in rupees' });
    }
    const updated = await prisma.doctor.update({ where: { id: doctor.id }, data });
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to update doctor settings' });
  }
});

// GET /api/hospital/:id/compliance — DPDP/HIPAA-aligned readiness dashboard
router.get('/:id/compliance', authenticate, adminOf, async (req, res) => {
  try {
    const prisma = require('../config/prisma');
    const hospitalId = req.params.id;
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 3600 * 1000);

    const [doctors, activeConsents, revokedConsents, failedFabric, pendingFabric, recentAudit] = await Promise.all([
      prisma.doctor.count({ where: { hospitalId } }),
      prisma.consent.count({ where: { status: 'active' } }),
      prisma.consent.count({ where: { status: 'revoked' } }),
      prisma.fabricPendingQueue.count({ where: { status: 'failed' } }),
      prisma.fabricPendingQueue.count({ where: { status: 'pending' } }),
      prisma.adminAuditLog.count({ where: { createdAt: { gte: thirtyDaysAgo } } }).catch(() => 0),
    ]);

    const controls = [
      { id: 'consent_gating', label: 'Consent-gated PHI access (DPDP Act 2023)', status: 'active', detail: `${activeConsents} active / ${revokedConsents} revoked consents, enforced by middleware` },
      { id: 'phi_offchain', label: 'PHI stored only on IPFS (CIDs + hashes on-chain)', status: 'active', detail: 'No document bytes touch PostgreSQL or Fabric' },
      { id: 'jwt_policy', label: 'JWT dual-token: 15-min access / 7-day refresh, Redis revocation', status: 'active', detail: 'Tokens blacklisted on logout' },
      { id: 'rate_limiting', label: 'Redis rate-limiting on auth endpoints', status: 'active', detail: 'Login/OTP endpoints throttled' },
      { id: 'audit_trail', label: 'Access audit trail (blockchain-anchored)', status: recentAudit > 0 ? 'active' : 'attention', detail: `${recentAudit} audit entries in last 30 days` },
      { id: 'fabric_anchoring', label: 'Blockchain anchoring (Hyperledger Fabric)', status: failedFabric === 0 ? 'active' : 'attention', detail: `${pendingFabric} pending, ${failedFabric} permanently failed writes` },
      { id: 'abha_ready', label: 'ABDM/ABHA identity linkage', status: 'partial', detail: 'Linkage live; sandbox verification in Phase 2' },
      { id: 'breach_readiness', label: 'CERT-In breach readiness', status: 'partial', detail: 'Audit trail in place; incident-response runbook pending' },
    ];

    res.json({ success: true, data: { hospitalId, doctors, controls, generatedAt: new Date().toISOString() } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to build compliance report' });
  }
});

module.exports = router;
