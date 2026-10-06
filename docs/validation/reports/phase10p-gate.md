# Phase 10 task 10.P — Independent (solo) practice registration — gate report
Date 2026-10-06 · branch `release/trl4` · added to Phase 10 at the user's request (DECISIONS 2026-10-06)

A doctor who practises on their own registers their practice; a platform administrator verifies it before anything is active. This deviates from the brief's "every clinician is invited by a hospital" (§7.0.1) by explicit user request; the safeguards below keep tenancy, consent, audit and the no-self-elevation rule intact.

## Acceptance
| Item | Result | Evidence |
|---|---|---|
| Public application creates nothing active | ✅ | `POST /api/v1/hospitals/practice-applications` (public, auth rate limit, declaration required): pending practice (`kind = INDEPENDENT_PRACTICE`, owned by the doctor; DB CHECK ties kind and owner), pending doctor (`pending_admin`, inactive, council registration mandatory, profession from qualification), doctor invitation (`source = practice_application`) by e-mail, platform admins notified — `practice-api.test.ts` |
| Duplicates refused | ✅ | same e-mail/phone (user, doctor or practice), same council + registration number (case-insensitive), same establishment number → 409 — `practice-api.test.ts` |
| Pending practice: no clinical or administrative work | ✅ | the owner can see the application (`hospital.read` allows pending) but every other tenant action returns `HOSPITAL_NOT_APPROVED` — `practice-api.test.ts`, engine unit test |
| Platform decision covers practice and doctor together | ✅ | approve → practice approved, doctor approved + active + verified by the admin, doctor notified, audited; reject → doctor rejected with the reason; resubmission returns both to review; approving/rejecting the doctor alone is refused (`DECIDE_PRACTICE`) — `practice-api.test.ts` |
| Owner rights limited to their practice, with step-up | ✅ | profile edit and staff add need a fresh step-up; nurse/reception/billing/pharmacy/lab invitations allowed, doctor and hospital-admin invitations 403; adding/inviting doctors and doctor settings (incl. profession type) 403 — the owner cannot change their own prescribing rights; an owner who is also a doctor at another hospital has no admin rights there; ordinary doctors gain nothing; hospital admins keep clinician management — `practice-api.test.ts` (7), `authz-engine.test.ts` (4 new) |
| Browser journey | ✅ | `e2e/practice.spec.mjs` (4): apply from *Joining as a doctor* → invitation e-mail → account + authenticator → "My practice: under review" → platform admin approves in the console → owner adds a receptionist (step-up) |
| Accessibility | ✅ | axe 0 serious/critical on `/register/doctor`, `/register/practice` (empty, with errors, submitted), `/doctor/practice` (pending, approved), admin hospital list with a practice; `/register/practice/` added to the public crawl |

## Other evidence
| Command | Result |
|---|---|
| `npm run lint`, typecheck (backend, web), unit tests | ✅ lint 0; API 73, web 53, clinical-core 102 |
| `npm run test:integration -w backend` | ✅ 173/173 in one run ([raw/integration-practice-2026-10-06.txt](raw/integration-practice-2026-10-06.txt)); new `practice-api.test.ts` (7); the adversarial matrix passes with the moved `clinician.manage` routes |
| `NEXT_DIST_DIR=.next-build npm run bundle:budget` | ✅ 74 routes ≤ 250 kB; `/register/practice` 210.8 kB, `/doctor/practice` 210.4 kB |
| `npm run routes:diff`, `npm run docs:check` | ✅ 0 unmatched frontend calls; docs check passed |
| E2E (dev stack, after `node backend/scripts/e2e-seed.js`) | ✅ 12/12 in one run (19.5 min): axe crawl 68 screens 0 serious/critical (incl. `/register/practice/`), practice journey 4/4, doctor sign-up explanation 2/2. [raw/e2e-practice-2026-10-06.txt](raw/e2e-practice-2026-10-06.txt) |

## What was built
- DB: `HospitalKind` (`HOSPITAL`, `INDEPENDENT_PRACTICE`), `hospitals.ownerDoctorId` (unique, FK, CHECK with kind), optional establishment registration number; invitation source `practice_application`
- API: practice application; platform hospital decision decides the owning doctor too; doctor decision refuses practice owners; resubmission re-opens the doctor; `/auth/me` returns `ownedPracticeId`; invitation list for owners
- Authz: `practiceOwner` flag on `hospital.write`, `hospital.resubmit`, `staff.read`, `staff.manage` (own practice, step-up); new `clinician.manage` for doctor management (hospital admins only, admin-audited)
- Web: "Register my independent practice" on *Joining as a doctor*; `/register/practice` form; doctor portal "My practice" (status, resubmit, staff); sidebar item for owners; admin hospital list marks practices and the approve dialog says it verifies the doctor; admin confirm/reason modals now have dialog semantics (N-47)

## Deliberately not done / deviations
- Application documents (registration certificate, ID) are not uploaded online — the same as hospital applications (N-32, Phase 10f).
- The council registration is checked by the platform administrator, not against an NMC/state-council registry (no registry integration).
- An owner cannot add other doctors; a practice that grows into a group practice needs a hospital-administrator account (a platform decision).
- Production-build E2E with the full suite runs at the next sub-phase gate (10b); this task's journey ran on the dev stack.
