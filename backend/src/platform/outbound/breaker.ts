// Outbound calls (brief §6 Phase 5.10): every provider call has a timeout, and a
// circuit breaker per provider stops hammering one that is down — after
// `threshold` consecutive failures it fails fast for `coolDownMs`, then lets one
// trial call through (half-open). Retries are the caller's (the outbox retries
// with back-off; idempotent reads may retry here with `retries`).

export class CircuitOpenError extends Error {
  readonly provider: string;
  constructor(provider: string) {
    super(`${provider} is unavailable (circuit open)`);
    this.provider = provider;
  }
}

export class TimeoutError extends Error {
  constructor(provider: string, ms: number) {
    super(`${provider} did not answer within ${ms} ms`);
  }
}

interface State {
  failures: number;
  openUntil: number;
  trial: boolean;
}

const states = new Map<string, State>();

export interface CallOptions {
  timeoutMs: number;
  /** Consecutive failures that open the circuit (default 5). */
  threshold?: number;
  /** How long the circuit stays open (default 60 s). */
  coolDownMs?: number;
  /** Extra attempts for idempotent calls only (default 0), with 250 ms × 2ⁿ back-off. */
  retries?: number;
}

async function withTimeout<T>(provider: string, ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort();
      reject(new TimeoutError(provider, ms));
    }, ms);
  });
  try {
    return await Promise.race([fn(ctl.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Calls `fn` through the provider's breaker with a timeout. `fn` should honour the abort signal. */
export async function callProvider<T>(
  provider: string,
  opts: CallOptions,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const threshold = opts.threshold ?? 5;
  const coolDownMs = opts.coolDownMs ?? 60_000;
  const s = states.get(provider) ?? { failures: 0, openUntil: 0, trial: false };
  states.set(provider, s);

  if (s.openUntil > Date.now()) throw new CircuitOpenError(provider);
  if (s.openUntil && !s.trial)
    s.trial = true; // half-open: this call is the trial
  else if (s.openUntil) throw new CircuitOpenError(provider);

  let attempt = 0;
  for (;;) {
    try {
      const out = await withTimeout(provider, opts.timeoutMs, fn);
      s.failures = 0;
      s.openUntil = 0;
      s.trial = false;
      return out;
    } catch (err) {
      if (attempt < (opts.retries ?? 0) && !s.trial) {
        await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
        attempt++;
        continue;
      }
      s.failures++;
      if (s.trial || s.failures >= threshold) s.openUntil = Date.now() + coolDownMs;
      s.trial = false;
      throw err;
    }
  }
}

/** Test hook: the breaker state of a provider. */
export const breakerState = (provider: string) => {
  const s = states.get(provider);
  return { open: !!s && s.openUntil > Date.now(), failures: s?.failures ?? 0 };
};

export const resetBreakers = () => states.clear();
