const crypto = require('crypto');
const { getRedisClient } = require('../config/redis');
const logger = require('./logger.util');

const KEY_PREFIX = 'mv:bl:';

// Older tokens were issued without a jti — fall back to hashing the raw token.
const tokenKey = (decoded, rawToken) =>
  KEY_PREFIX + (decoded && decoded.jti
    ? decoded.jti
    : crypto.createHash('sha256').update(String(rawToken)).digest('hex'));

/**
 * Blacklist a verified token until its natural expiry.
 * `decoded` must contain `exp` (seconds since epoch).
 */
const blacklistToken = async (decoded, rawToken) => {
  const ttl = decoded && decoded.exp
    ? decoded.exp - Math.floor(Date.now() / 1000)
    : 7 * 24 * 3600; // unknown expiry: cover the longest (refresh) lifetime
  if (ttl <= 0) return; // already expired — nothing to revoke
  await getRedisClient().set(tokenKey(decoded, rawToken), '1', 'EX', ttl);
};

/**
 * True if the token has been revoked. Fails OPEN on Redis outage so a cache
 * blip cannot take down every authenticated route — the outage is logged.
 */
const isTokenBlacklisted = async (decoded, rawToken) => {
  try {
    return (await getRedisClient().get(tokenKey(decoded, rawToken))) === '1';
  } catch (err) {
    logger.error(`Token blacklist check unavailable (Redis): ${err.message}`);
    return false;
  }
};

module.exports = { blacklistToken, isTokenBlacklisted };
