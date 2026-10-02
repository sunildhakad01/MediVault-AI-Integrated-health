const prisma = require('../config/prisma');
const { authenticator } = require('../platform/auth/http.ts');

// Session-cookie authentication (brief §3.3). Sets req.actor (DB-backed session
// actor) and the TEMPORARY legacy req.user { userId, userType, role, email }
// that pre-Phase-4 routes read. Roles always come from the session row, never
// from a client-held token.
const authenticate = authenticator(prisma)();

/**
 * Coarse legacy role gate: authorize('admin', 'doctor') checks req.user.userType.
 * Replaced by the Phase 4 policy engine.
 */
const authorize = (...userTypes) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Sign in required' } });
  if (!userTypes.includes(req.user.userType)) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Insufficient permissions' } });
  }
  next();
};

module.exports = { authenticate, authorize };
