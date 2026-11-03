import { describe, expect, it } from 'vitest';
import { buildCsp, makeNonce } from '../lib/csp';

const directive = (csp: string, name: string) =>
  csp
    .split('; ')
    .find((d) => d.startsWith(`${name} `))
    ?.slice(name.length + 1)
    .split(' ') ?? [];

describe('CSP (V12)', () => {
  const prod = buildCsp({ nonce: 'abc123', dev: false, apiOrigin: 'https://api.example.test' });

  it('allows scripts only by nonce in production — no inline, no eval', () => {
    const script = directive(prod, 'script-src');
    expect(script).toContain("'nonce-abc123'");
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
    expect(directive(prod, 'script-src-attr')).toEqual(["'none'"]);
  });

  it('allows style elements only by nonce in production; style attributes stay allowed', () => {
    expect(directive(prod, 'style-src')).toEqual(["'self'", "'nonce-abc123'"]);
    expect(directive(prod, 'style-src-attr')).toEqual(["'unsafe-inline'"]);
    expect(directive(buildCsp({ nonce: 'n', dev: true }), 'style-src')).toContain("'unsafe-inline'");
  });

  it('forbids framing, plugins and base-tag hijacking', () => {
    expect(directive(prod, 'frame-ancestors')).toEqual(["'none'"]);
    expect(directive(prod, 'object-src')).toEqual(["'none'"]);
    expect(directive(prod, 'base-uri')).toEqual(["'self'"]);
  });

  it('lets the teleconsult socket reach a separate API origin', () => {
    expect(directive(prod, 'connect-src')).toEqual(
      expect.arrayContaining(['https://api.example.test', 'wss://api.example.test']),
    );
  });

  it('upgrades insecure requests only when served over https', () => {
    expect(prod).not.toContain('upgrade-insecure-requests');
    expect(buildCsp({ nonce: 'n', dev: false, https: true })).toContain('upgrade-insecure-requests');
  });

  it('only relaxes eval in development', () => {
    expect(directive(buildCsp({ nonce: 'n', dev: true }), 'script-src')).toContain("'unsafe-eval'");
  });

  it('makes a fresh 128-bit nonce each time', () => {
    const a = makeNonce();
    expect(atob(a)).toHaveLength(16);
    expect(makeNonce()).not.toBe(a);
  });
});
