// Outbound calls (brief §6 Phase 5.10): timeouts, the per-provider circuit
// breaker (open → fail fast → half-open trial → closed) and idempotent retries.
import { beforeEach, describe, expect, test } from 'vitest';
import {
  breakerState,
  callProvider,
  CircuitOpenError,
  resetBreakers,
  TimeoutError,
} from '../../src/platform/outbound/breaker.ts';

const fail = () => Promise.reject(new Error('provider down'));
const ok = () => Promise.resolve('ok');

beforeEach(() => resetBreakers());

describe('callProvider', () => {
  test('a call that never answers is cut off at the timeout and its signal aborted', async () => {
    let aborted = false;
    const hang = (signal: AbortSignal) =>
      new Promise<never>(() => {
        signal.addEventListener('abort', () => {
          aborted = true;
        });
      });
    await expect(callProvider('slow', { timeoutMs: 30 }, hang)).rejects.toBeInstanceOf(TimeoutError);
    expect(aborted).toBe(true);
  });

  test('opens after N consecutive failures, fails fast, then half-opens after the cool-down', async () => {
    const opts = { timeoutMs: 100, threshold: 3, coolDownMs: 40 };
    for (let i = 0; i < 3; i++) await expect(callProvider('p', opts, fail)).rejects.toThrow('provider down');
    expect(breakerState('p').open).toBe(true);

    let called = false;
    await expect(
      callProvider('p', opts, () => {
        called = true;
        return ok();
      }),
    ).rejects.toBeInstanceOf(CircuitOpenError);
    expect(called).toBe(false);

    await new Promise((r) => setTimeout(r, 50));
    // A failing trial re-opens immediately.
    await expect(callProvider('p', opts, fail)).rejects.toThrow('provider down');
    expect(breakerState('p').open).toBe(true);

    await new Promise((r) => setTimeout(r, 50));
    await expect(callProvider('p', opts, ok)).resolves.toBe('ok');
    expect(breakerState('p')).toEqual({ open: false, failures: 0 });
  });

  test('a success resets the failure count; breakers are per provider', async () => {
    const opts = { timeoutMs: 100, threshold: 2 };
    await expect(callProvider('a', opts, fail)).rejects.toThrow();
    await callProvider('a', opts, ok);
    await expect(callProvider('a', opts, fail)).rejects.toThrow();
    expect(breakerState('a').open).toBe(false);
    await expect(callProvider('b', opts, fail)).rejects.toThrow();
    await expect(callProvider('b', opts, fail)).rejects.toThrow();
    expect(breakerState('b').open).toBe(true);
    expect(breakerState('a').open).toBe(false);
  });

  test('idempotent calls retry with back-off before counting a failure', async () => {
    let n = 0;
    const flaky = () => (++n < 3 ? fail() : ok());
    await expect(callProvider('flaky', { timeoutMs: 100, retries: 2 }, flaky)).resolves.toBe('ok');
    expect(n).toBe(3);
    expect(breakerState('flaky').failures).toBe(0);
  });
});
