const prisma = require('../config/prisma');
const logger = require('../utils/logger.util');

/**
 * Resolve the Patient row for the authenticated user (patients only).
 */
const ownPatient = async (req) =>
  prisma.patient.findFirst({ where: { userId: req.user.userId } });

/**
 * PHI gate. Allows access to the patient data identified by req.params[paramName] when:
 *  - the requester IS that patient, or
 *  - the requester is an admin (platform oversight, always audited), or
 *  - the requester is a doctor holding an ACTIVE, unexpired consent from that patient.
 * Attaches req.consent for downstream audit logging.
 */
const requireConsent = (paramName = 'patientId') => async (req, res, next) => {
  try {
    const patientId = req.params[paramName] || req.body[paramName] || req.query[paramName];
    if (!patientId) return res.status(400).json({ success: false, error: `${paramName} required` });

    const { userType, userId } = req.user;

    if (userType === 'admin') return next();

    if (userType === 'patient') {
      const me = await ownPatient(req);
      if (me && (me.id === patientId || me.uniquePatientId === patientId)) return next();
      return res.status(403).json({ success: false, error: 'You can only access your own records' });
    }

    if (userType === 'doctor' || userType === 'hospital_admin') {
      const doctor = userType === 'doctor'
        ? await prisma.doctor.findFirst({ where: { userId } })
        : null;
      const grantedTo = doctor ? doctor.id : userId;

      const consent = await prisma.consent.findFirst({
        where: {
          patientId,
          grantedTo: { in: doctor ? [doctor.id, userId] : [userId] },
          status: 'active',
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      });
      if (!consent) {
        return res.status(403).json({ success: false, error: 'Patient consent required', code: 'CONSENT_REQUIRED' });
      }
      req.consent = consent;
      return next();
    }

    return res.status(403).json({ success: false, error: 'Insufficient permissions' });
  } catch (err) {
    logger.error(`Consent check failed: ${err.message}`);
    // PHI gate fails CLOSED
    return res.status(500).json({ success: false, error: 'Consent verification unavailable' });
  }
};

module.exports = { requireConsent };
