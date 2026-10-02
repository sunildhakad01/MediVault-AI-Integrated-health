// Boot-time configuration: one zod schema, Docker `*_FILE` secrets, fail fast
// listing every problem (never the offending secret value).
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { ENV } from './spec.ts';

export type Env = Record<string, string | undefined>;
export type Config = Record<string, unknown>;

const schema = z.object(Object.fromEntries(Object.entries(ENV).map(([key, v]) => [key, v.schema])));

/** Replaces KEY with the contents of KEY_FILE for secret variables. */
export function resolveFileSecrets(env: Env): { env: Env; problems: string[] } {
  const resolved: Env = { ...env };
  const problems: string[] = [];
  for (const [key, spec] of Object.entries(ENV)) {
    const file = env[`${key}_FILE`];
    if (!spec.secret || !file) continue;
    if (env[key]) {
      problems.push(`${key}: set either ${key} or ${key}_FILE, not both`);
      continue;
    }
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-supplied Docker secret path
      resolved[key] = readFileSync(file, 'utf8').trim();
    } catch {
      problems.push(`${key}_FILE: cannot read ${file}`);
    }
  }
  return { env: resolved, problems };
}

/** Cross-variable rules that a per-key schema cannot express. */
function crossChecks(env: Env): string[] {
  const problems: string[] = [];
  const set = (k: string) => Boolean(env[k]);
  if (set('RAZORPAY_KEY_ID') !== set('RAZORPAY_KEY_SECRET')) {
    problems.push('RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET: set both or neither');
  }
  const twilio = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER'];
  if (twilio.some(set) && !twilio.every(set)) problems.push(`${twilio.join(' / ')}: set all three or none`);
  if (env.NODE_ENV === 'production') {
    try {
      if (env.REDIS_URL && !new URL(env.REDIS_URL).password)
        problems.push('REDIS_URL: must include a password in production');
    } catch {
      // the per-key schema already reports a malformed URL
    }
  }
  return problems;
}

/** Validates without side effects. Empty strings count as unset. */
export function validateEnv(input: Env): { config: Config; problems: string[] } {
  const cleaned: Env = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== ''));
  const { env, problems } = resolveFileSecrets(cleaned);
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0]);
      problems.push(`${key}: ${env[key] === undefined ? 'missing' : issue.message}`);
    }
  }
  problems.push(...crossChecks(env));
  return { config: parsed.success ? parsed.data : {}, problems };
}

/**
 * Validates process.env, throws listing every problem, and writes resolved
 * `*_FILE` secrets back to process.env for modules that still read it directly.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const { config, problems } = validateEnv(env);
  if (problems.length) {
    throw new Error(`Refusing to start — invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  for (const [key, spec] of Object.entries(ENV)) {
    const file = env[`${key}_FILE`];
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-supplied Docker secret path
    if (spec.secret && file && !env[key]) env[key] = readFileSync(file, 'utf8').trim();
  }
  return config;
}
