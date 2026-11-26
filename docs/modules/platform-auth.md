# platform/auth — identity, sessions, device codes

One authentication system, in the API (brief §3.3). Code: `backend/src/platform/auth/`, routes in
`backend/src/modules/auth/routes.ts` (`/api/v1/auth`) and `backend/src/modules/invites/routes.ts`
(`/api/v1/invites`). Web side: `MediVault-main/context/AuthContext.js`, `utils/api.js`,
`components/auth/*`.

## Sessions

| Item | Value |
|---|---|
| Cookie | `__Host-mv_sid` — 256-bit random, `HttpOnly; Secure; SameSite=Lax; Path=/`, host-only |
| Store | `auth_sessions` (PostgreSQL, source of truth; token stored as SHA-256) |
| Cache | Valkey `sess:<hash>`, 60 s TTL, deleted on every write. Any failed Valkey command marks the cache untrusted on that replica until the keyspace is flushed (retried every second). A miss or an error always falls back to PostgreSQL — never "allow". |
| CSRF | `__Host-mv_csrf` = HMAC(KEK-derived key, session hash); sent back in `X-CSRF-Token` on POST/PUT/PATCH/DELETE (`csrfGuard`, global). Requests without a session must be JSON. |
| Stages | `OTP_PENDING` (any account on a device it has not used), `ACTIVE`. Only `ACTIVE` reaches the API. (`MFA_PENDING` is no longer issued since the authenticator app was removed, 2026-11-25.) |
| Rotation | new token on every stage change, step-up and hospital switch (`rotateSession`) |
| Timeouts | staff: lock 5 min (423 `SESSION_LOCKED`, unlocked with the session PIN or password), idle 15 min, absolute 12 h; patients: idle 30 min, absolute 7 d. Env: `AUTH_*` (validated at boot). `X-Activity: background` requests never extend a session. |
| Step-up | password/PIN again within 5 min — `requireStepUp` |
| Revocation | logout, "sign out everywhere else", admin revoke, password/PIN reset, role change, deactivation — row updated, cache key deleted; effective on the next request on every replica |

The legacy `req.user` shape `{ userId, userType, role, email }` is still set for pre-Phase-4 routes;
`userType` is derived from the role (`legacyUserType`). `req.actor` is the real actor.

## Factors

| Role | Sign-in | Second factor |
|---|---|---|
| patient | email / mobile / MediVault ID + 6-digit PIN (argon2id; no repeats/sequences) | OTP (6 digits, 5 min, 5 attempts, keyed hash) on a new device; device = random HttpOnly `__Host-mv_dev` cookie, row in `user_devices` |
| every staff and admin role | email + password (≥ 10, not in the bundled NCSC top-100k list) | the same one-time code on a new device, sent to the account's e-mail only; a trusted device signs in with the password alone. No authenticator app (owner decision 2026-11-25, DECISIONS; weaker than the TOTP it replaced). Old `mfa_factors` / `recovery_codes` rows are kept, unused |

Legacy credentials: bcrypt hashes verify once and are re-hashed to argon2id. 4-digit PINs and
`mustResetPin` users get `PIN_RESET_REQUIRED`; staff with only a legacy PIN get
`PASSWORD_SETUP_REQUIRED` and set a password through the email OTP reset.

Throttling (`throttle.ts`): per identifier (5 / 15 min) and per IP (50 / 15 min), Valkey with an
in-process fallback; account back-off after 5 failures (1, 2, 4 … 60 min). Unknown identifiers get
exactly the same answers as real ones. OTPs: at most `AUTH_OTP_MAX_PER_HOUR` (default 5) per contact.

## Provisioning

Public registration creates patients only. Everyone else is invited: `createInvite` (single use,
72 h, bound to email + role + hospital; token only in the link's URL fragment) from
`/api/v1/invites`, hospital doctor/staff creation, admin team, or a hospital application
(`source = hospital_application`, no inviter; the role is effective once the hospital is approved).
Accepting sets a password and signs in: opening the e-mailed link verifies that device.
The first super admin: `npm run admin:bootstrap` (interactive; `--force-additional` requires an
existing super admin's password). Their first web sign-in on each device gets an e-mailed code.

## Web app

- `AuthContext` loads `/api/v1/auth/me`; ids (`patientId`, `doctorId`, active `hospitalId`) come
  from the session. Nothing auth-related is stored in `localStorage`/`sessionStorage`; old `mv_*`
  keys are deleted on load.
- `utils/api.js`: same-origin `/api`, CSRF header, trailing slash added (Next `trailingSlash`).
  401 → re-auth modal (same account only), 423 → lock overlay, 403 `STEP_UP_REQUIRED` → step-up
  modal; concurrent failures share one prompt and the request is retried once (`utils/authEvents.js`).
- `AuthPrompts`: idle lock after `lockAfterMs` without input (page stays mounted under an opaque
  overlay), 30 s heartbeat (background when idle), session-PIN nudge for staff.
- AI-Vaidya routes forward the browser's cookies to `/api/v1/auth/me` (`ai_vaidya/api/backend_auth.js`)
  and enforce the double-submit CSRF check.

## Tests

`backend/tests/launch.security.test.js` (session stages, timeouts with fake timers, step-up),
`backend/tests/phase0.containment.test.js` (route guards over real session cookies),
`backend/tests/integration/auth-sessions.test.ts` (two API processes + PostgreSQL 17 + Valkey 8 + a throwaway Mailpit for the e-mailed codes),
`e2e/auth.spec.mjs` and `e2e/staff-auth.mjs` (Playwright, codes read from Mailpit; `npm run test:e2e` against the dev stack after
`node backend/scripts/e2e-seed.js`), `backend/scripts/e2e-smoke.js` (live spine).
