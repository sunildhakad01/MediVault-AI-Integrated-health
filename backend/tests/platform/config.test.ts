import { describe, test, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateEnv, loadConfig } from '../../src/platform/config/index.ts';
import { ENV } from '../../src/platform/config/spec.ts';

const base = {
  JWT_SECRET: 'k'.repeat(48),
  DATABASE_URL: 'postgresql://medivault:Zx9-long-random-value@localhost:5432/medivault',
  REDIS_URL: 'redis://:Zx9-long-random-value@localhost:6379',
};

describe('platform/config', () => {
  test('a minimal valid environment passes and applies defaults', () => {
    const { config, problems } = validateEnv(base);
    expect(problems).toEqual([]);
    expect(config.PORT).toBe(3002);
    expect(config.NODE_ENV).toBe('development');
    expect(config.EMAIL_SECURE).toBe(false);
  });

  test('every problem is reported at once', () => {
    const { problems } = validateEnv({ PORT: 'abc' });
    expect(problems).toEqual(
      expect.arrayContaining([
        'DATABASE_URL: missing',
        'REDIS_URL: missing',
        'JWT_SECRET: missing',
        expect.stringMatching(/^PORT: /),
      ]),
    );
  });

  test('empty strings count as unset', () => {
    expect(validateEnv({ ...base, JWT_SECRET: '' }).problems).toEqual(['JWT_SECRET: missing']);
  });

  test('messages never contain the secret value', () => {
    const { problems } = validateEnv({ ...base, JWT_SECRET: 'short-but-secret-value' });
    expect(problems.join()).not.toContain('short-but-secret-value');
  });

  test('KEY_FILE supplies a secret (Docker secrets)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mvcfg-'));
    const file = join(dir, 'jwt');
    writeFileSync(file, `${'f'.repeat(40)}\n`);
    const env: NodeJS.ProcessEnv = { ...base, JWT_SECRET: undefined, JWT_SECRET_FILE: file };
    expect(validateEnv(env).problems).toEqual([]);
    loadConfig(env);
    expect(env.JWT_SECRET).toBe('f'.repeat(40));
  });

  test('KEY and KEY_FILE together is rejected; unreadable files are reported', () => {
    expect(validateEnv({ ...base, JWT_SECRET_FILE: '/x' }).problems[0]).toMatch(/not both/);
    expect(validateEnv({ ...base, JWT_SECRET: undefined, JWT_SECRET_FILE: '/nonexistent/x' }).problems[0]).toMatch(
      /cannot read/,
    );
  });

  test('cross-variable rules', () => {
    expect(validateEnv({ ...base, RAZORPAY_KEY_ID: 'rzp' }).problems).toEqual([
      'RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET: set both or neither',
    ]);
    expect(validateEnv({ ...base, TWILIO_ACCOUNT_SID: 'AC' }).problems[0]).toMatch(/set all three/);
    expect(validateEnv({ ...base, NODE_ENV: 'production', REDIS_URL: 'redis://valkey:6379' }).problems).toEqual([
      'REDIS_URL: must include a password in production',
    ]);
  });

  test('loadConfig throws listing problems', () => {
    expect(() => loadConfig({})).toThrow(/Refusing to start[\s\S]*JWT_SECRET: missing/);
  });

  test('every variable is documented and grouped', () => {
    for (const [key, v] of Object.entries(ENV)) {
      expect(v.description, key).not.toBe('');
      expect(v.group, key).toBeTruthy();
    }
  });
});
