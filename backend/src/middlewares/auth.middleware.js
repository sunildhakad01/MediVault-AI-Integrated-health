const { verifyToken } = require('../utils/jwt.util');
const { isTokenBlacklisted } = require('../utils/tokenBlacklist.util');

/**
 * Verify JWT (signature + Redis revocation list) and attach payload to req.user.
 */
const authenticate = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'Authorization header missing' });
  }

  const token = authHeader.replace('Bearer ', '').trim();
  try {
    const decoded = verifyToken(token);
    if (await isTokenBlacklisted(decoded, token)) {
      return res.status(401).json({ success: false, message: 'Token has been revoked' });
    }
    req.user = decoded;
    req.token = token;
    next();
  } catch (err) {
    const message = err.name === 'TokenExpiredError' ? 'Token has expired' : 'Invalid token';
    return res.status(401).json({ success: false, message });
  }
};

/**
 * Role-based access control middleware factory.
 * Usage: authorize('admin', 'doctor')
 */
const authorize = (...roles) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ success: false, message: 'Not authenticated' });
  if (!roles.includes(req.user.userType)) {
    return res.status(403).json({ success: false, message: 'Insufficient permissions' });
  }
  next();
};

module.exports = { authenticate, authorize };
