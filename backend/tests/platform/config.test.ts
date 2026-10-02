import { describe, test, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateEnv, loadConfig } from '../../src/platform/config/index.ts';
import { ENV } from '../../src/platform/config/spec.ts';

const base = {
  MV_KEK: Buffer.alloc(32, 7).toString('base64'),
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
        'MV_KEK: missing',
        expect.stringMatching(/^PORT: /),
      ]),
    );
  });

  test('empty strings count as unset', () => {
    expect(validateEnv({ ...base, MV_KEK: '' }).problems).toEqual(['MV_KEK: missing']);
  });

  test('messages never contain the secret value', () => {
    const { problems } = validateEnv({ ...base, MV_KEK: 'short-but-secret-value' });
    expect(problems.join()).not.toContain('short-but-secret-value');
  });

  test('KEY_FILE supplies a secret (Docker secrets)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mvcfg-'));
    const file = join(dir, 'kek');
    const kek = Buffer.alloc(32, 9).toString('base64');
    writeFileSync(file, `${kek}\n`);
    const env: NodeJS.ProcessEnv = { ...base, MV_KEK: undefined, MV_KEK_FILE: file };
    expect(validateEnv(env).problems).toEqual([]);
    loadConfig(env);
    expect(env.MV_KEK).toBe(kek);
  });

  test('KEY and KEY_FILE together is rejected; unreadable files are reported', () => {
    expect(validateEnv({ ...base, MV_KEK_FILE: '/x' }).problems[0]).toMatch(/not both/);
    expect(validateEnv({ ...base, MV_KEK: undefined, MV_KEK_FILE: '/nonexistent/x' }).problems[0]).toMatch(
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
    expect(() => loadConfig({})).toThrow(/Refusing to start[\s\S]*MV_KEK: missing/);
  });

  test('every variable is documented and grouped', () => {
    for (const [key, v] of Object.entries(ENV)) {
      expect(v.description, key).not.toBe('');
      expect(v.group, key).toBeTruthy();
    }
  });
});
