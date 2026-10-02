// Credential hashing and policy (brief §3.3): argon2id for everything new;
// legacy bcrypt hashes still verify and are re-hashed on the next success.
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import bcrypt from 'bcryptjs';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

// OWASP 2024 minimum for argon2id: 19 MiB, 2 iterations, 1 lane. `Algorithm` is a
// const enum (not present at runtime under type stripping): 2 = Argon2id.
const ARGON = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const hashSecret = (secret: string) => argonHash(secret, ARGON);

/** Verifies against argon2id or legacy bcrypt; `rehash` tells the caller to upgrade the stored hash. */
export async function verifySecret(
  secret: string,
  stored: string | null | undefined,
): Promise<{ ok: boolean; rehash: boolean }> {
  if (!stored) return { ok: false, rehash: false };
  if (stored.startsWith('$argon2id$'))
    return { ok: await argonVerify(stored, secret).catch(() => false), rehash: false };
  if (/^\$2[aby]\$/.test(stored)) {
    const ok = await bcrypt.compare(secret, stored);
    return { ok, rehash: ok };
  }
  return { ok: false, rehash: false };
}

/** A fixed hash so unknown accounts cost the same time as wrong secrets (no user enumeration). */
let dummy: string | null = null;
export async function burnVerification(secret: string): Promise<void> {
  dummy ??= await hashSecret('not-a-real-secret-0000');
  await argonVerify(dummy, secret).catch(() => false);
}

/** Patient / session PIN: exactly 6 digits, no single repeated digit, no straight run. */
export function pinProblem(pin: unknown): string | null {
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) return 'PIN must be exactly 6 digits';
  if (/^(\d)\1{5}$/.test(pin)) return 'PIN cannot repeat one digit';
  if ('0123456789'.includes(pin) || '9876543210'.includes(pin)) return 'PIN cannot be a sequence';
  return null;
}

let breached: Set<string> | null = null;
function breachedList(): Set<string> {
  if (!breached) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed file shipped next to this module
    const raw = gunzipSync(readFileSync(new URL('./data/breached-passwords.txt.gz', import.meta.url)));
    breached = new Set(raw.toString('utf8').split('\n').filter(Boolean));
  }
  return breached;
}

/** Staff password: 10–128 characters, not in the breached list, not the email itself. */
export function passwordProblem(password: unknown, email?: string | null): string | null {
  if (typeof password !== 'string' || password.length < 10) return 'Password must be at least 10 characters';
  if (password.length > 128) return 'Password must be at most 128 characters';
  const lower = password.toLowerCase();
  if (breachedList().has(lower)) return 'This password appears in known data breaches; choose another';
  const local = (email ?? '').split('@')[0]?.toLowerCase() ?? '';
  if (local.length >= 4 && lower.includes(local)) return 'Password must not contain your email name';
  return null;
}
