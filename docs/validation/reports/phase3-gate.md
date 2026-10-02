# Phase 3 — Identity, sessions, MFA — gate report
Date 2026-10-03 · branch `release/trl4` · commits `cc8a15e` (API), `7a8deef` (web, AI-Vaidya, Playwright)

## Closed findings
| ID | Evidence |
|---|---|
| F-FE-2 | `e2e/auth.spec.mjs` › patient sign-in: session cookie unreadable by scripts, no auth key or token value in `localStorage`/`sessionStorage`, legacy `mv_*` keys purged on load |
| F-FE-6 | `e2e/auth.spec.mjs` › expired session is renewed in place without leaving the page (single-flight `authEvents`) |
| F-AUTH-3 | migration `20261003000001_identity` (one `Role` enum + `hospital_memberships`); `launch.security.test.js` › role comes from the session row |
| F-AUTH-4 | no refresh/bearer tokens remain; `launch.security.test.js` › a Bearer token is not an alternative; `/api/auth/*` → 404 |
| F-AUTH-5 | `/api/v1/auth/me` replaces `/auth/verify`; `launch.security.test.js` › deactivated account refused; database failure fails closed |
| B-26 | `launch.security.test.js` › staff locked at 5 min, server idle expiry at 15 min (fake timers); patients 30 min |
| B-27 | `auth-sessions.test.ts` › logout on replica A → the very next request on replica B fails |
| B-07, B-01 (provisioning), N-04, N-22 | see FINDINGS |

Found and fixed during the phase: N-19 (AI consent fail-open default), N-20 partly (AI internal endpoints
matched an unset secret), the user-enumeration difference between real and unknown identifiers
(found by the lockout-parity test), and a fail-open window after a stalled Valkey (stale-cache test).

## Gate 3 items
| Gate item | Test | Result |
|---|---|---|
| Session cookie flags | `auth-sessions.test.ts` › cookie flags; `e2e/auth.spec.mjs` › patient (Chromium: httpOnly, secure, SameSite=Lax, path /, host-only) | ✅ |
| CSRF required | `auth-sessions.test.ts` › CSRF token is required on unsafe methods; AI route: 403 without header (live check) | ✅ |
| Revoked session fails on the next request on replica B after logout on replica A | `auth-sessions.test.ts` (two `node server.js` processes, shared PG 17 + Valkey 8) | ✅ |
| Idle expiry at 15 min (fake timers) | `launch.security.test.js` › staff: locked at 5 min, server idle expiry at 15 min | ✅ |
| TOTP mandatory for admins | `auth-sessions.test.ts` › TOTP is mandatory for admins (admin API 401 until enrolment) | ✅ — doctors: `e2e/auth.spec.mjs` › doctor, `e2e-smoke.js` |
| Step-up required for signing | `auth-sessions.test.ts` › issuing a prescription requires a fresh step-up; › step-up gates privileged actions (invites) | ✅ for the signing-class action that exists today (prescription issue). Encounter signing is built in Phase 9 and must use `requireStepUp` |
| 4-digit PIN rejected | `auth-sessions.test.ts` › a 4-digit PIN holder must reset; registration and session PIN reject 4 digits (live) | ✅ |
| Valkey down → still correct, no fail-open | `auth-sessions.test.ts` › sign-in, use and revocation all work with Valkey stalled; › an entry cached before a stall is never served after a logout during it | ✅ |
| No token in any web storage (Playwright) | `npm run test:e2e` → 3 passed | ✅ |

## Commands
| Command | Result |
|---|---|
| `npm run verify:quick` | ✅ lint 0, typecheck 0, unit 69 passed |
| `npm run test:integration -w backend` | ✅ 28 passed (11 auth incl. 2 API replicas + 17 data foundation, incl. migration-history = schema) |
| `node backend/scripts/e2e-seed.js && npm run test:e2e` | ✅ 3 passed (Chromium) |
| `node backend/scripts/e2e-smoke.js <ids>` | ✅ 21/21 (OTP sign-in, TOTP enrolment, consent gate, safety block, step-up-protected prescription, logout revocation) |
| `npm run routes:diff` | 38 frontend calls without a route (baseline 42; none new) |
| `npm run knip` | ✅ clean |

## Not done here (tracked)
- Service-to-service tokens (EdDSA, 60 s, typ + aud): no internal token exists yet — AI-Vaidya acts as the
  user by forwarding the session cookie. Introduced with the AI service split (Phase 11).
- API still connects as the bootstrap superuser; `mv_app` + `$withContext` everywhere is a Phase 4 exit criterion.
- Rate limiting is in-process + Valkey counters for auth only; `rate-limit-redis` tiers for the whole API are Phase 5.
- Hindi strings for the new auth screens: human translation (§4).
