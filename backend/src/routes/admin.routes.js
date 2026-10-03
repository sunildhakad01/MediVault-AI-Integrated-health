const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma  = require('../config/prisma');
const { recordAdmin, adminActorOf } = require('../platform/audit/admin.ts');
const { createInvite } = require('../platform/auth/invites.ts');
const { PLATFORM_ROLES } = require('../platform/auth/policy.ts');
const { revokeAllForUser } = require('../platform/auth/sessions.ts');
const { deliverInvite } = require('../modules/invites/routes.ts');
const { submitFabric }  = require('../services/fabricQueue.service');
const { notify }        = require('../services/notification.service');
const logger = require('../utils/logger.util');
const { paiseToRupees } = require('../platform/money/paise.ts');

// Platform administration (platform_admin / super_admin, role from the session row).
// Platform admins administer tenants, never clinical data (§3.4); changes need a
// fresh step-up where §8.1 says so, and every change goes to the hash-chained admin audit.
const readPlatform = policy({ action: 'platform.read', resource: 'none' });
const tenants = (resource = 'none') => policy({ action: 'platform.tenants', resource });
const admins = (resource = 'none') => policy({ action: 'platform.admins', resource });

// In the request transaction: if the audit row cannot be written, the change is rolled back.
const logAudit = (req, action, targetType, targetId, after, before) =>
  recordAdmin(prisma, adminActorOf(req), { action, targetType, targetId, before, after });

// GET /api/admin/stats
router.get('/stats', readPlatform, async (req, res) => {
  try {
    const [totalDoctors, approvedDoctors, pendingDoctors, totalPatients, totalHospitals, pendingHospitals, totalAppointments] = await Promise.all([
      prisma.doctor.count(),
      prisma.doctor.count({ where: { status: 'approved' } }),
      prisma.doctor.count({ where: { status: { in: ['pending_admin', 'pending_hospital'] } } }),
      prisma.patient.count(),
      prisma.hospital.count(),
      prisma.hospital.count({ where: { status: 'pending' } }),
      // Appointments are tenant data: platform-wide counts come from a definer function.
      prisma.$queryRaw`SELECT appointments FROM mv_platform_counts()`.then((r) => Number(r[0]?.appointments || 0)),
    ]);
    res.json({ success: true, data: { totalDoctors, approvedDoctors, pendingDoctors, totalPatients, totalHospitals, pendingHospitals, totalAppointments, activeMedicines: 0, totalMedicines: 0, activeAppointments: 0 } });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch stats' });
  }
});

// GET /api/admin/profile
router.get('/profile', readPlatform, async (req, res) => {
  try {
    const user = await prisma.user.findFirst({ where: { userId: req.user.userId }, select: { userId: true, email: true, mobile: true, firstName: true, lastName: true, role: true, lastLoginAt: true, metadata: true } });
    if (!user) return res.status(404).json({ success: false, error: 'Admin not found' });
    res.json({ success: true, data: user });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch profile' });
  }
});

router.put('/profile', readPlatform, async (req, res) => {
  try {
    const { firstName, lastName, mobile, photoUrl } = req.body;
    const data = {};
    if (firstName !== undefined) data.firstName = firstName;
    if (lastName  !== undefined) data.lastName  = lastName;
    if (mobile    !== undefined) data.mobile    = mobile;
    if (photoUrl  !== undefined) {
      const user = await prisma.user.findFirst({ where: { userId: req.user.userId } });
      data.metadata = { ...(user?.metadata || {}), photoUrl };
    }
    await prisma.user.update({ where: { userId: req.user.userId }, data });
    await logAudit(req, 'profile_updated', 'admin', req.user.userId, { fields_changed: Object.keys(data) });
    res.json({ success: true, message: 'Profile updated' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to update profile' });
  }
});

// GET /api/admin/team
router.get('/team', readPlatform, async (req, res) => {
  try {
    const admins = await prisma.user.findMany({ where: { role: { in: PLATFORM_ROLES } }, select: { userId: true, email: true, mobile: true, firstName: true, lastName: true, role: true, isActive: true, createdAt: true, lastLoginAt: true }, orderBy: { createdAt: 'asc' } });
    res.json({ success: true, data: admins });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch team' });
  }
});

// Platform administrators are invited (set their own password + TOTP), never
// given a temporary credential. Role changes and deactivation need a step-up.
router.post('/team', admins(), async (req, res) => {
  try {
    const { email, role, fullName } = req.body;
    if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ success: false, error: 'A valid email is required' });
    if (!PLATFORM_ROLES.includes(role)) return res.status(400).json({ success: false, error: 'Invalid role' });
    const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { userId: true } });
    if (existing) return res.status(409).json({ success: false, error: 'Email already registered' });
    const invite = await prisma.$transaction((tx) => createInvite(tx, { email, role, hospitalId: null, invitedBy: req.user.userId, fullName: typeof fullName === 'string' ? fullName.slice(0, 200) : null }));
    await deliverInvite(invite.token, email.trim().toLowerCase(), role, null);
    await logAudit(req, 'sub_admin_invited', 'admin', invite.id, { role });
    res.status(201).json({ success: true, message: 'Invitation sent.', data: { inviteId: invite.id, role, expiresAt: invite.expiresAt } });
  } catch (err) {
    logger.error(`Sub-admin invite failed: ${err.message}`);
    res.status(500).json({ success: false, error: 'Failed to invite sub-admin' });
  }
});

router.put('/team/:id', admins(['user', 'params.id']), async (req, res) => {
  try {
    if (req.params.id === req.user.userId) return res.status(400).json({ success: false, error: 'Cannot change your own account' });
    const data = {};
    if (req.body.role !== undefined) {
      if (!PLATFORM_ROLES.includes(req.body.role)) return res.status(400).json({ success: false, error: 'Invalid role' });
      data.role = req.body.role;
    }
    if (req.body.isActive !== undefined) data.isActive = req.body.isActive === true;
    const { count } = await prisma.user.updateMany({ where: { userId: req.params.id, role: { in: PLATFORM_ROLES } }, data });
    if (!count) return res.status(404).json({ success: false, error: 'Admin not found' });
    // A changed role or a deactivation takes effect on the very next request.
    await revokeAllForUser(prisma, req.params.id, 'admin_account_changed');
    await logAudit(req, 'sub_admin_updated', 'admin', req.params.id, data);
    res.json({ success: true, message: 'Sub-admin updated' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to update sub-admin' });
  }
});

router.delete('/team/:id', admins(['user', 'params.id']), async (req, res) => {
  try {
    if (req.params.id === req.user.userId) return res.status(400).json({ success: false, error: 'Cannot deactivate your own account' });
    const { count } = await prisma.user.updateMany({ where: { userId: req.params.id, role: { in: PLATFORM_ROLES } }, data: { isActive: false } });
    if (!count) return res.status(404).json({ success: false, error: 'Admin not found' });
    await revokeAllForUser(prisma, req.params.id, 'account_deactivated');
    await logAudit(req, 'sub_admin_deactivated', 'admin', req.params.id, {});
    res.json({ success: true, message: 'Sub-admin deactivated' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to deactivate sub-admin' });
  }
});

// GET /api/admin/hospitals
router.get('/hospitals', readPlatform, async (req, res) => {
  try {
    const { status, search, page = 1, limit = 50 } = req.query;
    const where = {};
    if (status && status !== 'all') where.status = status;
    if (search) where.OR = [{ name: { contains: search, mode: 'insensitive' } }, { registrationNumber: { contains: search, mode: 'insensitive' } }];
    const hospitals = await prisma.hospital.findMany({ where, orderBy: { createdAt: 'desc' }, take: parseInt(limit), skip: (parseInt(page) - 1) * parseInt(limit) });
    res.json({ success: true, data: hospitals });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch hospitals' });
  }
});

router.post('/hospitals', tenants(), async (req, res) => {
  try {
    const { name, hospitalType, addressLine1, addressLine2, city, state, pincode, phone, email, registrationNumber, licenseNumber, gstin, specialisations, workingHours, emergencyAvailable, documents } = req.body;
    if (!name || !hospitalType || !addressLine1 || !city || !state || !pincode || !phone || !email || !registrationNumber)
      return res.status(400).json({ success: false, error: 'Missing required fields' });
    const existing = await prisma.hospital.findFirst({ where: { registrationNumber } });
    if (existing) return res.status(409).json({ success: false, error: 'Hospital with this registration number already exists' });
    const hospital = await prisma.hospital.create({ data: { name, hospitalType, addressLine1, addressLine2, city, state, pincode, phone, email, registrationNumber, licenseNumber, gstin, specialisations: specialisations || [], workingHours: workingHours || {}, emergencyAvailable: !!emergencyAvailable, documents: documents || [], status: 'pending' } });
    res.json({ success: true, data: hospital, message: 'Hospital registered successfully' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to register hospital' });
  }
});

router.get('/hospitals/:id', readPlatform, async (req, res) => {
  try {
    const hospital = await prisma.hospital.findUnique({ where: { id: req.params.id } });
    if (!hospital) return res.status(404).json({ success: false, error: 'Hospital not found' });
    res.json({ success: true, data: hospital });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch hospital' });
  }
});

router.put('/hospitals/:id/verify', tenants(['hospital', 'params.id']), async (req, res) => {
  try {
    const { id } = req.params;
    const action = req.body.action || (req.body.status === 'approved' ? 'approve' : req.body.status === 'rejected' ? 'reject' : req.body.status === 'suspended' ? 'suspend' : req.body.status);
    const { reason } = req.body;
    const hospital = await prisma.hospital.findUnique({ where: { id } });
    if (!hospital) return res.status(404).json({ success: false, error: 'Hospital not found' });

    const adminId = req.user.userId;
    let newStatus;
    const data = { verifiedByAdminId: adminId, verifiedAt: new Date() };

    if (action === 'approve') { newStatus = 'approved'; }
    else if (action === 'reject') { if (!reason) return res.status(400).json({ success: false, error: 'Rejection reason required' }); newStatus = 'rejected'; data.rejectionReason = reason; }
    else if (action === 'suspend') { if (!reason) return res.status(400).json({ success: false, error: 'Suspension reason required' }); newStatus = 'suspended'; data.suspensionReason = reason; }
    else if (action === 'reinstate') { newStatus = 'approved'; data.suspensionReason = null; }
    else return res.status(400).json({ success: false, error: 'Invalid action' });

    data.status = newStatus;
    await prisma.hospital.update({ where: { id }, data });

    // Approval is what makes the applicant's hospital_admin role effective. If
    // the application invite lapsed unaccepted, issue a fresh one (D: hospital applications).
    if (newStatus === 'approved' && !hospital.adminUserId && hospital.adminEmail) {
      const invite = await prisma.$transaction((tx) => createInvite(tx, { email: hospital.adminEmail, role: 'hospital_admin', hospitalId: id, invitedBy: adminId, fullName: hospital.adminName }));
      await deliverInvite(invite.token, hospital.adminEmail.trim().toLowerCase(), 'hospital_admin', id);
    }

    submitFabric({ functionName: 'updateHospitalStatus', args: [id, newStatus, adminId, new Date().toISOString(), reason || ''], initiatedById: adminId, initiatedByRole: 'admin' }).catch(() => {});
    await logAudit(req, `hospital_${action}`, 'hospital', id, { newStatus, reason, hospitalName: hospital.name });

    if (action === 'suspend') {
      await prisma.doctor.updateMany({ where: { hospitalId: id, status: 'approved' }, data: { isActive: false } });
      const upcoming = await prisma.appointment.findMany({ where: { hospitalId: id, status: { in: ['scheduled', 'confirmed'] }, startsAt: { gt: new Date() } }, take: 200 });
      const notified = new Set();
      for (const appt of upcoming) {
        if (appt.patientId && !notified.has(appt.patientId)) {
          notified.add(appt.patientId);
          notify({ userId: appt.patientId, userType: 'patient', type: 'appointment', title: 'Hospital Suspended', message: `${hospital.name} has been suspended. Your upcoming appointment(s) may be affected.` }).catch(() => {});
        }
      }
    }
    if (action === 'reinstate') {
      await prisma.doctor.updateMany({ where: { hospitalId: id, status: 'approved' }, data: { isActive: true } });
    }

    notify({ userId: id, userType: 'hospital', type: 'verification', title: `Hospital ${action}`, message: action === 'approve' ? 'Your hospital has been approved.' : `Status updated to ${newStatus}. ${reason ? 'Reason: ' + reason : ''}`, sendEmailFlag: true, email: hospital.email, emailSubject: `MediVault — Hospital ${newStatus}` }).catch(() => {});

    res.json({ success: true, message: `Hospital ${action}d`, data: { id: hospital.id, status: newStatus } });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Action failed' });
  }
});

// GET /api/admin/doctors
router.get('/doctors', readPlatform, async (req, res) => {
  try {
    const { status, type, search, page = 1, limit = 50 } = req.query;
    const where = {};
    if (status) where.status = status;
    if (type)   where.doctorType = type;
    if (search) where.OR = [{ fullName: { contains: search, mode: 'insensitive' } }, { medicalCouncilRegNo: { contains: search, mode: 'insensitive' } }];
    const doctors = await prisma.doctor.findMany({ where, orderBy: { createdAt: 'desc' }, take: parseInt(limit), skip: (parseInt(page) - 1) * parseInt(limit) });
    res.json({ success: true, data: doctors });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch doctors' });
  }
});

router.put('/doctors/:id/verify', tenants(['doctor', 'params.id']), async (req, res) => {
  try {
    const { id } = req.params;
    const action = req.body.action || (req.body.status === 'approved' ? 'approve' : req.body.status === 'rejected' ? 'reject' : req.body.status === 'suspended' ? 'suspend' : req.body.status);
    const { reason } = req.body;
    const doctor = await prisma.doctor.findUnique({ where: { id } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });

    const adminId = req.user.userId;
    let newStatus;
    const data = { verifiedBy: 'admin', verifiedById: adminId, verifiedAt: new Date() };

    if (action === 'approve') { newStatus = 'approved'; data.isActive = true; }
    else if (action === 'reject') { if (!reason) return res.status(400).json({ success: false, error: 'Reason required' }); newStatus = 'rejected'; data.rejectionReason = reason; data.isActive = false; }
    else if (action === 'suspend' || action === 'force_suspend') { if (!reason) return res.status(400).json({ success: false, error: 'Reason required' }); newStatus = 'suspended'; data.suspensionReason = reason; data.forceSuspendedByAdmin = true; data.isActive = false; }
    else return res.status(400).json({ success: false, error: 'Invalid action' });

    data.status = newStatus;
    const updated = await prisma.doctor.update({ where: { id }, data });

    submitFabric({ functionName: 'updateDoctorStatus', args: [id, newStatus, 'admin', adminId, new Date().toISOString(), reason || ''], initiatedById: adminId, initiatedByRole: 'admin' }).catch(() => {});
    await logAudit(req, `doctor_${action}`, 'doctor', id, { newStatus, reason, doctorName: doctor.fullName });

    if ((action === 'suspend' || action === 'force_suspend') && doctor.hospitalId) {
      notify({ userId: doctor.hospitalId, userType: 'hospital', type: 'alert', title: 'Doctor Suspended by Admin', message: `Dr. ${doctor.fullName} has been suspended by platform administration. Reason: ${reason}.` }).catch(() => {});
    }
    notify({ userId: doctor.userId, userType: 'doctor', type: 'verification', title: `Doctor Verification: ${newStatus}`, message: newStatus === 'approved' ? 'Your registration has been approved.' : `Profile status updated to ${newStatus}. ${reason ? 'Reason: ' + reason : ''}`, sendEmailFlag: true, email: doctor.email, emailSubject: `MediVault — Doctor ${newStatus}` }).catch(() => {});

    res.json({ success: true, message: `Doctor ${action}d`, data: { id: updated.id, status: newStatus } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Action failed' });
  }
});

// GET /api/admin/patients
router.get('/patients', readPlatform, async (req, res) => {
  try {
    const { search, page = 1, limit = 50 } = req.query;
    const where = {};
    if (search) where.OR = [{ fullName: { contains: search, mode: 'insensitive' } }, { uniquePatientId: { contains: search, mode: 'insensitive' } }];
    const patients = await prisma.patient.findMany({ where, select: { id: true, uniquePatientId: true, fullName: true, gender: true, city: true, state: true, isActive: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: parseInt(limit), skip: (parseInt(page) - 1) * parseInt(limit) });
    res.json({ success: true, data: patients });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch patients' });
  }
});

router.get('/patients/:id', readPlatform, async (req, res) => {
  try {
    const patient = await prisma.patient.findUnique({ where: { id: req.params.id }, select: { id: true, uniquePatientId: true, fullName: true, gender: true, dob: true, bloodGroup: true, city: true, state: true, isActive: true, createdAt: true, updatedAt: true } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient not found' });
    res.json({ success: true, data: patient });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch patient' });
  }
});

router.put('/patients/:id/status', policy({ action: 'platform.tenants', resource: 'none', stepUp: true }), async (req, res) => {
  try {
    const { status, reason } = req.body;
    const isActive = status === 'active';
    const patient  = await prisma.patient.findUnique({ where: { id: req.params.id } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient not found' });
    await prisma.patient.update({ where: { id: req.params.id }, data: { isActive } });
    if (patient.userId) {
      await prisma.user.update({ where: { userId: patient.userId }, data: { isActive } });
      if (!isActive) await revokeAllForUser(prisma, patient.userId, 'account_deactivated');
      if (!isActive) notify({ userId: patient.userId, userType: 'patient', type: 'account', title: 'Account Deactivated', message: 'Your MediVault account has been deactivated. Contact support@medivault.com.', sendSmsFlag: true, phone: patient.phone }).catch(() => {});
    }
    await logAudit(req, 'patient_status_change', 'patient', req.params.id, { status, reason });
    res.json({ success: true, data: { id: patient.id, isActive } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to update patient status' });
  }
});

router.put('/patients/:id/flag', tenants(), async (req, res) => {
  try {
    const { flagReason } = req.body;
    const patient = await prisma.patient.findUnique({ where: { id: req.params.id } });
    if (!patient) return res.status(404).json({ success: false, error: 'Patient not found' });
    await prisma.patient.update({ where: { id: req.params.id }, data: { isActive: false } });
    await logAudit(req, 'patient_flagged', 'patient', req.params.id, { flagReason });
    res.json({ success: true, message: 'Patient flagged for review' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to flag patient' });
  }
});

// GET /api/admin/revenue
router.get('/revenue', readPlatform, async (req, res) => {
  try {
    const { from, to } = req.query;
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekStart  = new Date(todayStart); weekStart.setDate(weekStart.getDate() - 7);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    // Aggregates only (platform admins cannot read invoices): paid totals per hospital / doctor / day.
    const rows = await prisma.$queryRaw`SELECT hospital_id, doctor_id, day, paid_paise, invoices FROM mv_platform_revenue(${from ? new Date(from) : null}::timestamptz, ${to ? new Date(to) : null}::timestamptz)`;
    const dayStart = (r) => new Date(`${r.day.toISOString().slice(0, 10)}T00:00:00+05:30`);
    const total = (list) => list.reduce((sum, r) => sum + Number(r.paid_paise), 0);
    const since = (d) => rows.filter((r) => dayStart(r) >= d);
    const group = (key) => {
      const m = new Map();
      for (const r of rows) {
        const g = m.get(r[key]) || { totalPaise: 0, count: 0 };
        g.totalPaise += Number(r.paid_paise);
        g.count += Number(r.invoices);
        m.set(r[key], g);
      }
      return [...m.entries()].sort((x, y) => y[1].totalPaise - x[1].totalPaise).slice(0, 20);
    };
    res.json({ success: true, data: {
      totalRevenue: paiseToRupees(total(rows)).toFixed(2),
      revenueToday: paiseToRupees(total(since(todayStart))).toFixed(2),
      revenueWeek: paiseToRupees(total(since(weekStart))).toFixed(2),
      revenueMonth: paiseToRupees(total(since(monthStart))).toFixed(2),
      revenueByHospital: group('hospital_id').map(([hospitalId, g]) => ({ hospitalId, totalRevenue: paiseToRupees(g.totalPaise), count: g.count })),
      revenueByDoctor: group('doctor_id').map(([doctorId, g]) => ({ doctorId, totalRevenue: paiseToRupees(g.totalPaise), count: g.count })),
      failedPayments: [],
    } });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch revenue data' });
  }
});

router.post('/billing/failed-payments/:id/retry', tenants(), async (req, res) => {
  try {
    const invoice = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!invoice) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (invoice.status !== 'cancelled') return res.status(400).json({ success: false, error: 'Invoice is not in failed state' });
    if (invoice.retryCount >= 3) return res.status(400).json({ success: false, error: 'Maximum retry attempts reached' });
    const updated = await prisma.invoice.update({ where: { id: req.params.id }, data: { status: 'sent', retryCount: { increment: 1 } } });
    await logAudit(req, 'payment_retry', 'invoice', req.params.id, { retryCount: updated.retryCount });
    res.json({ success: true, message: 'Payment retry initiated', data: { retryCount: updated.retryCount } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to retry payment' });
  }
});

// GET /api/admin/audit-logs — admin_audit (hash-chained) followed by pre-2026-10-04
// rows from the legacy admin_audit_logs table (read-only history).
router.get('/audit-logs', readPlatform, async (req, res) => {
  try {
    const { adminId, action, targetType, from, to, page = 1, limit = 50 } = req.query;
    const take = Math.min(parseInt(limit) || 50, 200);
    const skip = (Math.max(parseInt(page) || 1, 1) - 1) * take;
    const when = (field) => (from || to ? { [field]: { ...(from && { gte: new Date(from) }), ...(to && { lte: new Date(to) }) } } : {});
    const where = {
      ...(adminId && { actorUserId: adminId }),
      ...(action && { action: { contains: action, mode: 'insensitive' } }),
      ...(targetType && { targetType }),
      ...when('occurredAt'),
    };
    const legacyWhere = {
      ...(adminId && { adminId }),
      ...(action && { action: { contains: action, mode: 'insensitive' } }),
      ...(targetType && { targetType }),
      ...when('createdAt'),
    };
    const [current, legacy, total, legacyTotal] = await Promise.all([
      prisma.adminAudit.findMany({ where, orderBy: { seq: 'desc' }, take: skip + take }),
      prisma.adminAuditLog.findMany({ where: legacyWhere, orderBy: { createdAt: 'desc' }, take: skip + take }),
      prisma.adminAudit.count({ where }),
      prisma.adminAuditLog.count({ where: legacyWhere }),
    ]);
    const rows = [
      ...current.map((r) => ({ id: r.id, adminId: r.actorUserId, actorRole: r.actorRole, action: r.action, targetType: r.targetType, targetId: r.targetId, metadata: { before: r.before, after: r.after, reason: r.reason }, ipAddress: r.ip, createdAt: r.occurredAt, sealed: !!r.sealedAt })),
      ...legacy.map((r) => ({ ...r, legacy: true })),
    ].sort((x, y) => new Date(y.createdAt) - new Date(x.createdAt)).slice(skip, skip + take);
    const all = total + legacyTotal;
    res.json({ success: true, data: rows, total: all, page: parseInt(page) || 1, totalPages: Math.ceil(all / take) });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch audit logs' });
  }
});

module.exports = router;
