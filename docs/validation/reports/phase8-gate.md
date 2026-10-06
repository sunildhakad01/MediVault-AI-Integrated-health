# Phase 8 — Frontend foundation and UX safety — gate report
Date 2026-10-06 · branch `release/trl4` · commits `a027056` (foundations), `f128f7e` (banner + drawer), `b91dfdc` (drafts + offline), and the accessibility/budget/i18n commit that adds this report

## Closed findings
| ID | Evidence |
|---|---|
| B-42 | banner on every patient-context route (`MediVault-main/tests/banner-routes.test.ts`, `e2e/clinical-shell.spec.mjs`); consent-gated banner API (`api-correctness.test.ts` › patient identity banner); destructive actions confirmed naming the subject (`tests/confirm.test.tsx`) |
| B-43 | autosave + restore + leave guard: `e2e/clinical-shell.spec.mjs` › consultation draft survives a forced reload and a dropped connection; `tests/offline.test.ts` |
| B-49 | online banner, encrypted ordered write queue, never "saved" before the server, 409 → merge dialog: same E2E + `tests/offline.test.ts`; draft key: `auth-sessions.test.ts` › draft key |
| FE-P2 | app/route error boundaries, Sentry optional and PHI-stripped (`tests/error-boundary.test.tsx`); the MetaMask suppressor was already gone |
| N-38 … N-44 | print-window XSS; fake "reminder sent"; demographics in URLs + unbannered prescribe page; nested Layout; empty consent doctor list; dead controls; Prettier rewriting generated files — see FINDINGS |
| In progress | FE-A11Y (lint backlog of 95 in states the crawl does not open), FE-P1 (`next/image`, legacy screens onto the hooks), B-40 (toast review) — STATUS open items |

## Gate 8 items
| Gate item | Result | Evidence |
|---|---|---|
| axe = 0 serious/critical on all existing screens | ✅ | `e2e/a11y.spec.mjs`: 66 screens signed in as each role (public, patient, doctor incl. chart/consultation/teleconsult, hospital admin, platform admin), WCAG 2.1 A+AA tags. First crawl 94 rule violations → 0. Run against the production build. Report: [raw/axe-report-2026-10-06.json](raw/axe-report-2026-10-06.json) |
| Draft survives a forced reload and a simulated network drop | ✅ | `e2e/clinical-shell.spec.mjs` › consultation draft …: reload → "Restored unsaved draft from hh:mm" → text back; `context.setOffline(true)` → save queued ("kept on this device"), database unchanged; online → replayed, "Saved n s ago", database matches; reload → nothing to restore |
| Patient banner on every route under `/doctor/*/patients/*` | ✅ | route crawl over `pages/` (`tests/banner-routes.test.ts`): every `/doctor/**/patients/[…]` page renders `PatientChartLayout`; teleconsult and consultation screens show the banner; browser check in `clinical-shell.spec.mjs` (no consent → no banner; revoke → gone) |
| Bundle budget | ✅ | `npm run bundle:budget` (CI): 69 routes, all ≤ 250 KB gz first-load JS; largest `/hospital/dashboard` 228 KB (was 264), `/consult/[appointmentId]` 211 KB (was 277); shared 205 KB. Report: [raw/bundle-budget-2026-10-06.json](raw/bundle-budget-2026-10-06.json) |
| No `window.confirm` / `prompt` in source | ✅ | ESLint `no-alert` on all web code (CI lint); 0 violations |

## Other evidence
| Command | Result |
|---|---|
| `npm run verify:quick` | ✅ lint 0, typecheck 0, unit 63 (API) + 47 (web: design system, query layer F-FE-7, CSP, banner, offline vault/queue, confirmations, i18n, error boundary, escaping) |
| `npm run test:integration -w backend` | ✅ 114/114 (Testcontainers PostgreSQL 17 + Valkey) |
| `npm run test:e2e` (against the production build, `next start`) | ✅ 12/12 in 13.3 min: axe crawl (6), auth (4), clinical shell (2). Log: [raw/e2e-prod-2026-10-06.txt](raw/e2e-prod-2026-10-06.txt) |
| `npm run bundle:secrets` | ✅ 106 client files, 18 secret names, 9 credential shapes, 12 live values — none present |
| CSP in a real browser | ✅ production server: every page hydrates with 0 CSP violations; scripts carry the per-request nonce; `frame-ancestors 'none'`, `script-src-attr 'none'` |
| `routes:diff` · `removed-tech` · `knip` · `docs:check` | ✅ 0 unmatched · 0 · clean · pass |

## What changed
- `components/ui` design system (Radix), `lib/api` typed client + TanStack hooks from `packages/contracts/api.d.ts` (generated)
- `components/clinical/PatientBanner.tsx`, `GET /api/v1/patients/:id/banner`, `patients.allergyStatus`; chart route `/doctor/patients/[patientId]`; Rx drawer on chart, consultation and teleconsult; `/doctor/prescribe` removed
- `lib/offline` (Dexie vault, drafts, queue, connectivity, `useAutosave`, `useUnsavedGuard`); `GET /api/v1/auth/draft-key`; sign-out with unsynced writes asks first
- `middleware.ts` nonce CSP + `_document`, security headers; `ErrorBoundary`; lazy Sentry
- AA colour tokens (`tailwind.config.js`), labelled controls (shared `Input`/`Select` + codemod), named icon buttons
- `useConfirmAction` for consent revoke, staff, invites, departments, appointment cancel
- next-intl en/hi (`messages/`), language switch; erasure request screens (patient + hospital)
- `scripts/web/bundle-budget.mjs`, `scripts/security/bundle-secrets.mjs` in CI

## Deliberately not done / deviations
- Clinical-photograph screens: with encounters in Phase 9 (API moves). N-32 upload before approval: Phase 10f.
- Hindi covers the patient shell, consents, access log and erasure; other patient screens remain English (STATUS open item 4); Hindi text awaits a human translator (§4.8).
- 95 lint-level accessibility items remain in modal/edit states (STATUS open item 3).
- Offline: no cached read-only data on the device (brief: PHI at rest on shared devices) — only the user's own encrypted drafts.

## Docs updated
PROGRESS, FINDINGS, DECISIONS, STATUS, generated docs (contract, endpoints, schema).
