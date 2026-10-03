# platform/authz — policies, tenancy, consent, audit

Brief §3.4 / Phase 4. Code: `backend/src/platform/authz/` (engine, actions, permissions),
`backend/src/platform/http/policy.ts` (route pipeline), `backend/src/platform/consent/grants.ts`,
`backend/src/platform/audit/` (access, admin, chain), `backend/src/platform/db/requestTx.ts`.

## Declaring a route

```js
const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
router.get('/:id', policy({ action: 'prescription.read', resource: ['prescription', 'params.id'] }), handler);
```

- `action` — one of `platform/authz/actions.ts`, each mapped to a §8.1 capability row (+ PHI category,
  consent purposes, role narrowing, derived requirements such as `canPrescribe`).
- `resource` — `[kind, 'params.x' | 'body.x' | 'query.x']`, `'self'` (the patient themself) or `'none'`.
  The owning hospital / patient / doctor are loaded from the database (`mv_resolve`), never taken from input.
- `public: '<why>'` — anonymous; listed with its reason in [endpoints.md](../generated/endpoints.md).
- `selfGuarded: '<why>'` — the auth module's stage-aware guard (MFA/OTP-pending sessions).
- `stepUp: true`; grants marked "(step-up)" in §8.1 are enforced for writes automatically.

A route without a policy throws at definition; `assertEveryRoutePoliced(app)` refuses to boot otherwise.

## Request pipeline

1. session cookie → actor (role, memberships, active hospital, patient / doctor ids, profession)
2. resource → tenant + patient (DB) → **404** if it does not exist
3. role grant (§8.1) → tenant (member of, and working in, the resource's hospital; hospital approved)
   → ownership for "own" grants → consent for clinical PHI (or an open break-glass session) →
   care relationship for non-clinical patient data
4. denial → `access_audit` DENY row → 401 / 403 / 404 / 409 (`code` in the body)
5. allow → ONE transaction with the RLS context (`app.hospital_id`, `app.patient_id`,
   `app.authorized_patient_id`, `app.user_id`, `app.role`); the legacy handler's queries run inside it
   (AsyncLocalStorage proxy); PHI routes append the ALLOW audit row in the same transaction;
   administrative writes append an `admin_audit` row; the response is sent only after COMMIT.

The API connects as `mv_app` (not the owner, FORCE RLS), so a missed check still returns no rows.

## Consent

Grants on `consent_grants` (grantee clinician or hospital care team, categories, purpose, window),
append-only with `consent_events`; narrowing/extending creates a new grant. Booking grants the
appointment's clinician TREATMENT access to everything except psychotherapy process notes until
30 days after the appointment, unless the patient declines on the booking screen. Decisions read
the database on every request (`mv_consent_lookup`) — never cached.

## Break-glass

`POST /api/v1/break-glass` — doctors and nurses, hospital with emergency services, reason code +
≥ 20 characters, step-up; 60 minutes; hospital admins and the patient are notified; review queue
`/api/v1/break-glass/reviews` (72 h, overdue alerts by the worker); red banner in the web app.

## Audit

- `access_audit`: every PHI read/write and every denial; `GET /api/v1/me/access-log` for patients.
- `admin_audit`: administrative changes with before/after (or the request and result).
- The worker seals both into a SHA-256 chain (`audit.seal`, mv_audit_sealer);
  `npm run audit:verify -w backend` reports the first broken link;
  `npm run audit:who-opened -w backend -- <patient id | MRN>` answers "who opened this chart".

## Tests

`tests/platform/authz-engine.test.ts` (decisions), `tests/integration/adversarial.test.ts`
(every route: anonymous, wrong role, tenant swap; consent lifecycle; IDOR; mass assignment; audit +
tamper; break-glass; who-opened), `e2e/auth.spec.mjs` (break-glass UI, access log page).
