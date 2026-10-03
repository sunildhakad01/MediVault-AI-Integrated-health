const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma  = require('../config/prisma');
const logger = require('../utils/logger.util');
const { hhmmToMinutes } = require('../platform/time/zoned.ts');
const { recordAdmin, adminActorOf } = require('../platform/audit/admin.ts');
const { createInvite } = require('../platform/auth/invites.ts');
const { revokeAllForUser } = require('../platform/auth/sessions.ts');
const { deliverInvite } = require('../modules/invites/routes.ts');

// Staff management is the hospital admin's, for their active hospital; changes
// need a fresh step-up (§8.1) and are recorded in the admin audit.
const manageHospital = policy({ action: 'staff.manage', resource: ['hospital', 'params.hospitalId'] });
const manageMember = policy({ action: 'staff.manage', resource: ['staff', 'params.staffId'] });

const STAFF_ROLES = ['receptionist', 'nurse', 'lab_technician', 'billing_staff', 'pharmacist'];

// GET /api/hospital/staff/:hospitalId
router.get('/:hospitalId', policy({ action: 'staff.read', resource: ['hospital', 'params.hospitalId'] }), async (req, res) => {
  try {
    const { role, active } = req.query;
    const where = { hospitalId: req.params.hospitalId };
    if (role) where.role = role;
    if (active !== undefined) where.isActive = active === 'true';
    const staff = await prisma.hospitalStaff.findMany({ where, orderBy: { fullName: 'asc' } });
    res.json({ success: true, data: staff });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch staff' });
  }
});

// POST /api/hospital/staff/:hospitalId
router.post('/:hospitalId', manageHospital, async (req, res) => {
  try {
    const { fullName, role, phone, email, department, shiftStart, shiftEnd, workingDays } = req.body;
    if (!fullName || !role || !phone || !email) return res.status(400).json({ success: false, error: 'fullName, role, phone and email are required' });
    if (!STAFF_ROLES.includes(role)) return res.status(400).json({ success: false, error: `Role must be one of: ${STAFF_ROLES.join(', ')}` });
    if (!/^\+91[2-9]\d{9}$/.test(phone)) return res.status(400).json({ success: false, error: 'Invalid phone number (+91XXXXXXXXXX)' });

    const [emailExists, phoneExists] = await Promise.all([
      prisma.user.findFirst({ where: { email } }),
      prisma.user.findFirst({ where: { mobile: phone } }),
    ]);
    if (emailExists) return res.status(409).json({ success: false, error: 'An account with this email already exists.' });
    if (phoneExists) return res.status(409).json({ success: false, error: 'An account with this phone already exists.' });

    // The staff record is created now; the account comes from a single-use
    // invite (72 h) and is linked to this record when accepted.
    const { staff, invite } = await prisma.$transaction(async (tx) => {
      const created = await tx.hospitalStaff.create({
        data: { hospitalId: req.params.hospitalId, userId: null, fullName, role, phone, email, department, shiftStartMinute: hhmmToMinutes(shiftStart), shiftEndMinute: hhmmToMinutes(shiftEnd), workingDays: workingDays || [] },
      });
      const inv = await createInvite(tx, { email, role, hospitalId: req.params.hospitalId, invitedBy: req.user.userId, fullName });
      return { staff: created, invite: inv };
    });
    await deliverInvite(invite.token, email.trim().toLowerCase(), role, req.params.hospitalId);
    await recordAdmin(prisma, adminActorOf(req), { action: 'staff.invite', targetType: 'hospital_staff', targetId: staff.id, after: { role, email, fullName } });

    res.status(201).json({ success: true, data: { ...staff, inviteExpiresAt: invite.expiresAt }, message: `${fullName} added. An invitation to set up sign-in was sent.` });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to create staff member' });
  }
});

// PUT /api/hospital/staff/:hospitalId/:staffId
router.put('/:hospitalId/:staffId', manageMember, async (req, res) => {
  try {
    const staff = await prisma.hospitalStaff.findFirst({ where: { id: req.params.staffId, hospitalId: req.params.hospitalId } });
    if (!staff) return res.status(404).json({ success: false, error: 'Staff member not found' });
    const allowed = ['fullName', 'role', 'phone', 'email', 'department', 'isActive'];
    const data = {};
    for (const f of allowed) { if (req.body[f] !== undefined) data[f] = req.body[f]; }
    if (data.role !== undefined && !STAFF_ROLES.includes(data.role)) return res.status(400).json({ success: false, error: `Role must be one of: ${STAFF_ROLES.join(', ')}` });
    if (req.body.shiftStart !== undefined) data.shiftStartMinute = hhmmToMinutes(req.body.shiftStart);
    if (req.body.shiftEnd !== undefined) data.shiftEndMinute = hhmmToMinutes(req.body.shiftEnd);
    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.hospitalStaff.update({ where: { id: staff.id }, data });
      if (staff.userId && data.role !== undefined && data.role !== staff.role) {
        await tx.hospitalMembership.updateMany({ where: { userId: staff.userId, hospitalId: req.params.hospitalId }, data: { role: data.role } });
        await tx.user.update({ where: { userId: staff.userId }, data: { role: data.role } });
      }
      return row;
    });
    // A role change takes effect on the next request: the old sessions carry the old role.
    if (staff.userId && data.role !== undefined && data.role !== staff.role) await revokeAllForUser(prisma, staff.userId, 'role_changed');
    await recordAdmin(prisma, adminActorOf(req), { action: 'staff.update', targetType: 'hospital_staff', targetId: staff.id, before: staff, after: updated });
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to update staff member' });
  }
});

// DELETE /api/hospital/staff/:hospitalId/:staffId
router.delete('/:hospitalId/:staffId', manageMember, async (req, res) => {
  try {
    const staff = await prisma.hospitalStaff.findFirst({ where: { id: req.params.staffId, hospitalId: req.params.hospitalId } });
    if (!staff) return res.status(404).json({ success: false, error: 'Staff member not found' });
    await prisma.$transaction(async (tx) => {
      await tx.hospitalStaff.update({ where: { id: staff.id }, data: { isActive: false } });
      if (!staff.userId) return;
      await tx.hospitalMembership.updateMany({ where: { userId: staff.userId, hospitalId: req.params.hospitalId }, data: { status: 'ENDED', endedAt: new Date() } });
      // The account stays usable only if the person still works at another hospital.
      const remaining = await tx.hospitalMembership.count({ where: { userId: staff.userId, status: 'ACTIVE' } });
      if (remaining === 0) await tx.user.update({ where: { userId: staff.userId }, data: { isActive: false } });
    });
    if (staff.userId) await revokeAllForUser(prisma, staff.userId, 'staff_deactivated');
    await recordAdmin(prisma, adminActorOf(req), { action: 'staff.deactivate', targetType: 'hospital_staff', targetId: staff.id, before: { isActive: staff.isActive }, after: { isActive: false } });
    res.json({ success: true, message: 'Staff member deactivated' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to deactivate staff member' });
  }
});

module.exports = router;
