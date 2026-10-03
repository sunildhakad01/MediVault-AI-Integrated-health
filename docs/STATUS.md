# Status

**TRL statement (2026-10-02):** below TRL 4. The audited prototype (NO-GO, 18/100) is being remediated
under [the implementation brief](agent/IMPLEMENTATION_BRIEF.md). Not certified; not production-ready.
Phase tracking: [status/PROGRESS.md](status/PROGRESS.md) · findings: [status/FINDINGS.md](status/FINDINGS.md).

## Module status

| Area | State | Evidence |
|---|---|---|
| Emergency containment (registration, admin backdoor, OTP logs, secrets; IPFS uploads stopped) | ✅ | [phase0-gate](validation/reports/phase0-gate.md) |
| Toolchain: workspaces, Node 24, TS, ESLint ratchet, Vitest, CI | ✅ (CI not yet run on GitHub) | [phase1-gate](validation/reports/phase1-gate.md) |
| Data foundation: migrations, tenancy, paise, RLS, roles, audit tables, backups | ✅ (API runs as mv_app since Phase 4) | [phase2-gate](validation/reports/phase2-gate.md) |
| Platform: Prisma 6, Express 5, PostgreSQL 17, Valkey 8, Next 15 / React 19 | ✅ upgraded | e2e smoke 19/19 |
| Authentication (server sessions, CSRF, OTP, TOTP, step-up, invites; nothing in web storage) | ✅ | Phase 3 — [gate](validation/reports/phase3-gate.md) |
| Authorization / tenancy (policy on every route, DB-resolved tenant, RLS per request) | ✅ | Phase 4 — [gate](validation/reports/phase4-gate.md) |
| Consent (record-level, append-only), access audit (hash-chained), break-glass | ✅ | Phase 4 — [gate](validation/reports/phase4-gate.md) |
| API correctness (validation 3 %, 1 transaction, no idempotency) | ❌ | Phase 5 |
| File storage (IPFS uploads stopped; encrypted store not built) | ❌ | Phase 6 |
| Specialty workspaces | ❌ not started | Phases 9–10 |
| AI-Vaidya hardening | ❌ | Phase 11 |

## Validation summary

V9 (restore) measured early: [restore drill](validation/reports/restore-drill-2026-10-02.md) PASS on lab data. Others pending Phase 13.

## Open items (prioritised)

1. 42 web-app calls hit routes that do not exist (`npm run routes:diff`) — Phase 5.
2. Several hospital-portal features (billing, lab, claims feeds) have no backend yet; screens say so.
3. 575 legacy lint violations in the suppression ratchet (mostly accessibility) — Phases 5 and 8.

## Deferred (brief §3.8)

ABDM M1–M3, FHIR/HL7, HIP/HIU, HFR/HPR linkage; Aadhaar eSign / DSC; native mobile; App Router;
pgvector RAG store; WebAuthn; MPI merge; ambient voice scribe; IoT monitoring; non-core specialties.

## Needs a human (brief §4)

- Rotate every credential in [runbooks/secrets-rotation.md](runbooks/secrets-rotation.md); then run the
  [history purge](../scripts/security/purge-history.md). Review the retired Pinata account's activity logs.
- Terminology files (ICD-10, SNOMED CT India, LOINC); licensed drug-interaction database.
- Instrument licences; clinical review of formulas, LA limits and patient templates; Hindi translations.
- Production hosting in India, backups bucket, TLS domain, on-call, CERT-In contact, DPO.
- Independent penetration test; NABH/ABDM certification; CDSCO assessment of AI-Vaidya.
