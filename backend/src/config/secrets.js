// Required-secret checks. The API refuses to start when a secret is missing or
// is a known-weak / previously published value (B-09, B-10). Phase 1 folds this
// into the zod-validated platform config.

const KNOWN_WEAK = new Set([
  'change_this_secret_in_production',
  'mv-dev-hmac-secret-not-for-prod',
  'medivault123',
  'secret',
  'changeme',
  'password',
  'test_secret',
  'admin123',
  'adminpw',
  '123456',
]);

const REQUIRED = {
  JWT_SECRET: { minLength: 32 },
  DATABASE_URL: { minLength: 1 },
};

const weaknessOf = (name, value, { minLength }) => {
  if (value === undefined || value === '') return 'missing';
  if (KNOWN_WEAK.has(value)) return 'known-weak value';
  if (value.length < minLength) return `shorter than ${minLength} characters`;
  if (name === 'DATABASE_URL') {
    const password = (() => {
      try { return decodeURIComponent(new URL(value).password); } catch { return ''; }
    })();
    if (KNOWN_WEAK.has(password)) return 'database password is a known-weak value';
  }
  return null;
};

/** Returns a list of "NAME: problem" strings; empty when every secret is acceptable. */
const findSecretProblems = (env = process.env) =>
  Object.entries(REQUIRED)
    .map(([name, rule]) => {
      const problem = weaknessOf(name, env[name], rule);
      return problem && `${name}: ${problem}`;
    })
    .filter(Boolean);

/** Throws listing every problem; call before the server starts listening. */
const assertSecrets = (env = process.env) => {
  const problems = findSecretProblems(env);
  if (problems.length) {
    throw new Error(`Refusing to start — insecure configuration:\n  ${problems.join('\n  ')}`);
  }
};

/** Reads a secret at use time; throws (never falls back to a default) when absent. */
const requireSecret = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not configured`);
  return value;
};

module.exports = { assertSecrets, findSecretProblems, requireSecret, KNOWN_WEAK };
