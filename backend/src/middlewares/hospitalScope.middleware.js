const prisma = require('../config/prisma');
const logger = require('../utils/logger.util');

// Stop-gap tenant binding (B-03/B-05 containment). The hospital id in the URL is
// only honoured when the authenticated actor belongs to that hospital, resolved
// from the database — never from client input. Replaced by the central policy
// engine in Phase 4.

// Hospital memberships are rows (Phase 3), resolved from the session's user.
const memberHospitalIds = async ({ userId }) => {
  const rows = await prisma.hospitalMembership.findMany({ where: { userId, status: 'ACTIVE' }, select: { hospitalId: true } });
  return rows.map((r) => r.hospitalId);
};

/**
 * requireHospitalScope('id', { roles: ['hospital_admin'] })
 * Allows the request when the actor's role is listed and the actor is a member
 * of the hospital named by req.params[param]. Platform admins pass only when
 * `allowPlatformAdmin` is set (tenant administration, not clinical data).
 * The hospital must be approved unless `allowPending` is set (status/resubmit).
 * Non-members get 404 so hospital ids are not confirmed to outsiders.
 */
const requireHospitalScope = (param = 'hospitalId', { roles = ['hospital_admin', 'staff', 'doctor'], allowPlatformAdmin = false, allowPending = false } = {}) =>
  async (req, res, next) => {
    if (!req.user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    const { userType } = req.user;
    if (userType === 'admin' && allowPlatformAdmin) return next();
    if (!roles.includes(userType)) return res.status(403).json({ success: false, error: 'Insufficient permissions' });
    try {
      const hospitalIds = await memberHospitalIds(req.user);
      if (!hospitalIds.includes(req.params[param])) {
        return res.status(404).json({ success: false, error: 'Not found' });
      }
      if (!allowPending) {
        const hospital = await prisma.hospital.findUnique({ where: { id: req.params[param] }, select: { status: true } });
        if (hospital?.status !== 'approved') {
          return res.status(403).json({ success: false, error: 'Hospital is not approved', code: 'HOSPITAL_NOT_APPROVED' });
        }
      }
      req.hospitalIds = hospitalIds;
      return next();
    } catch (err) {
      logger.error(`Hospital scope check failed: ${err.message}`);
      return res.status(500).json({ success: false, error: 'Authorization unavailable' });
    }
  };

module.exports = { requireHospitalScope, memberHospitalIds };
