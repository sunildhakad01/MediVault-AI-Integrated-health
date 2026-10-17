import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import request from 'supertest';
// The API's own signer: this is a contract test between the two sides.
import {
  bodyHash,
  publicKeyOf,
  signInternalToken,
  signingKey,
  type AiClaims,
} from '../../../../backend/src/modules/ai/token.ts';

const require = createRequire(import.meta.url);
const { verifyInternalToken, verifierFrom, ReplayGuard } = require('../../api/internal_token.js');
const { createApp } = require('../../server.js');

const seed = randomBytes(32).toString('base64');
const key = signingKey(seed);
const pub = publicKeyOf(key);
const verifier = verifierFrom(pub);

const claims = (over: Partial<AiClaims> = {}, raw = ''): AiClaims => ({
  actorId: 'u1',
  role: 'doctor',
  hospitalId: 'h1',
  patientId: 'p1',
  purpose: 'TREATMENT',
  consentGrantId: 'g1',
  basis: 'CONSENT',
  requestId: 'r1',
  bodyHash: bodyHash(raw),
  ...over,
});
const tamper = (token: string, patch: Record<string, unknown>) => {
  const [h, b, s] = token.split('.');
  const body = { ...JSON.parse(Buffer.from(b as string, 'base64url').toString()), ...patch };
  return `${h}.${Buffer.from(JSON.stringify(body)).toString('base64url')}.${s}`;
};
const codeOf = (fn: () => unknown) => {
  try {
    fn();
    return 'ACCEPTED';
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

describe('internal token (API → AI service)', () => {
  it('accepts a token the API signed for this exact body, once', () => {
    const raw = JSON.stringify({ query: 'hello' });
    const token = signInternalToken(claims({}, raw), key);
    const guard = new ReplayGuard();
    expect(verifyInternalToken(token, verifier, raw, guard)).toMatchObject({
      actorId: 'u1',
      patientId: 'p1',
      basis: 'CONSENT',
      aud: 'ai-vaidya',
      iss: 'medivault-api',
    });
    expect(codeOf(() => verifyInternalToken(token, verifier, raw, guard))).toBe('REPLAYED');
  });

  it('refuses another body, another key, a forged claim, an expired or long-lived token', () => {
    const raw = JSON.stringify({ query: 'hello' });
    const token = signInternalToken(claims({}, raw), key);
    expect(codeOf(() => verifyInternalToken(token, verifier, JSON.stringify({ query: 'other' })))).toBe(
      'BODY_MISMATCH',
    );
    const other = generateKeyPairSync('ed25519').privateKey;
    expect(codeOf(() => verifyInternalToken(signInternalToken(claims({}, raw), other), verifier, raw))).toBe(
      'BAD_SIGNATURE',
    );
    expect(codeOf(() => verifyInternalToken(tamper(token, { patientId: 'p2' }), verifier, raw))).toBe('BAD_SIGNATURE');
    const old = signInternalToken(claims({}, raw), key, Date.now() - 120_000);
    expect(codeOf(() => verifyInternalToken(old, verifier, raw))).toBe('EXPIRED');
    expect(codeOf(() => verifyInternalToken('a.b', verifier, raw))).toBe('MALFORMED');
    expect(codeOf(() => verifyInternalToken('', verifier, raw))).toBe('MALFORMED');
  });

  it('refuses an unsigned ("alg": "none") token and a patient without a basis', () => {
    const raw = '';
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(
      JSON.stringify(claims()),
    ).toString('base64url')}.x`;
    expect(codeOf(() => verifyInternalToken(none, verifier, raw))).toBe('BAD_ALGORITHM');
    const noBasis = signInternalToken(claims({ basis: 'NONE' }, raw), key);
    expect(codeOf(() => verifyInternalToken(noBasis, verifier, raw))).toBe('BAD_SCOPE');
    const ghost = signInternalToken(claims({ patientId: null, basis: 'CONSENT' }, raw), key);
    expect(codeOf(() => verifyInternalToken(ghost, verifier, raw))).toBe('BAD_SCOPE');
  });

  it('the service refuses to start without the API public key', () => {
    expect(() => createApp({ verifyKey: '' })).toThrow(/AI_SERVICE_VERIFY_KEY/);
  });
});

describe('service endpoints', () => {
  const seen: unknown[] = [];
  const app = createApp({
    verifyKey: pub,
    query: async (c: unknown, body: unknown) => {
      seen.push({ c, body });
      return { response: 'ok', audit: { decision: 'ANSWERED' } };
    },
    analytics: async () => ({ answer: 'n', sql: null, rows: [] }),
  });
  const post = (path: string, payload: unknown, over: Partial<AiClaims> = {}) => {
    const raw = JSON.stringify(payload);
    return request(app)
      .post(path)
      .set('content-type', 'application/json')
      .set('authorization', `Bearer ${signInternalToken(claims(over, raw), key)}`)
      .send(raw);
  };

  it('answers nothing without a valid token; health is open', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).post('/v1/query').send({ query: 'x' })).status).toBe(401);
    const raw = JSON.stringify({ query: 'x' });
    const token = signInternalToken(claims({}, raw), key);
    const swapped = await request(app)
      .post('/v1/query')
      .set('content-type', 'application/json')
      .set('authorization', `Bearer ${token}`)
      .send(JSON.stringify({ query: 'y' }));
    expect(swapped.status).toBe(401);
    expect(swapped.body.error.code).toBe('BODY_MISMATCH');
    expect(seen).toEqual([]);
  });

  it('passes the verified claims and body to the pipeline', async () => {
    const res = await post('/v1/query', { portal: 'doctor', query: 'x' });
    expect(res.status).toBe(200);
    expect(seen.at(-1)).toMatchObject({ c: { actorId: 'u1', basis: 'CONSENT' }, body: { query: 'x' } });
  });

  it('analytics and stats only for their roles', async () => {
    expect((await post('/v1/analytics', { question: 'beds?' })).status).toBe(403);
    expect(
      (await post('/v1/analytics', { question: 'beds?' }, { role: 'hospital_admin', patientId: null, basis: 'NONE' }))
        .status,
    ).toBe(200);
    const stats = await request(app)
      .get('/v1/stats')
      .set(
        'authorization',
        `Bearer ${signInternalToken(claims({ role: 'doctor', patientId: null, basis: 'NONE' }), key)}`,
      );
    expect(stats.status).toBe(403);
  });
});
