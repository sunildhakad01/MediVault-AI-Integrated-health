const jwt = require('jsonwebtoken');
const { randomUUID } = require('crypto');
// Read per call so a missing secret fails the request instead of signing with a
// default. Strength is enforced at boot by platform/config.
const secret = () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  return process.env.JWT_SECRET;
};

const JWT_EXPIRES_IN  = process.env.JWT_EXPIRES_IN  || '15m';
const REFRESH_EXPIRES = process.env.REFRESH_TOKEN_EXPIRES_IN || '7d';

/**
 * Generate a short-lived access JWT. `jti` enables Redis revocation.
 */
const generateToken = (payload) =>
  jwt.sign(payload, secret(), { expiresIn: JWT_EXPIRES_IN, algorithm: 'HS256', jwtid: randomUUID() });

/**
 * Generate a longer-lived refresh token.
 */
const generateRefreshToken = (payload) =>
  jwt.sign(payload, secret(), { expiresIn: REFRESH_EXPIRES, algorithm: 'HS256', jwtid: randomUUID() });

/**
 * Generate a very short-lived temp token (used mid-registration / PIN reset).
 */
const generateTempToken = (payload) =>
  jwt.sign(payload, secret(), { expiresIn: '10m', algorithm: 'HS256' });

/**
 * Verify any JWT and return its decoded payload (throws on failure).
 */
const verifyToken = (token) => jwt.verify(token, secret(), { algorithms: ['HS256'] });

module.exports = { generateToken, generateRefreshToken, generateTempToken, verifyToken };
