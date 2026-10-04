# Phase 6 — Storage: legacy gateway removed, encrypted PostgreSQL file store, ledger retired — gate report
Date 2026-10-04 · branch `release/trl4` · commits after `9865c38` (see `git log`)

## Closed findings
| ID | Evidence |
|---|---|
| B-25 | file-store › upload → download (byte-identical, pg_dump without the plaintext canary); legacy-retirement › export before drop |
| N-02 | every upload route authenticated and policed (adversarial › anonymous → 401), scanned and encrypted |
| D-8, N-13, N-30 | ledger queue exported and dropped; wallet-era screens deleted; AI consent gate on the v1 route |
| N-33, N-34 | `legacy_exports` owner-only; key-id-aware `open()` + `keys:rotate` (file-store › key rotation) |

## Gate 6 items
| Gate item | Evidence | Result |
|---|---|---|
| No removed technology outside `archive/` | `npm run removed-tech` (CI step): **405 files, 0 findings**. Scans tracked + new files of the gate's types for the retired gateway and ledger terms; "fabricate…" excluded; allowlisted only the records of the removal (brief, FINDINGS/DECISIONS/PROGRESS, gate reports, audit baseline, AGENTS rule, runbooks, the two export scripts, their test), each with a reason in the script | ✅ |
| Upload → download byte-identical | file-store › a PDF comes back byte-identical (1 chunk) and › a 2.5 MiB PDF in three chunks; live smoke › download is byte-identical, no-store | ✅ |
| EICAR test file rejected | live: the API's clamd client against the real ClamAV 1.4 (`clamav` service) → `Eicar-Test-Signature`; a bare EICAR upload is refused before scanning by the type check (415, smoke › EICAR test file refused); EICAR inside an accepted type → 422 `FILE_REJECTED`, nothing stored (file-store › refused uploads, stand-in clamd) | ✅ |
| JPEG with GPS EXIF stored without GPS | file-store › clinical photographs: input carries IFD0 + GPS IFD; stored original and 512 px thumbnail have no EXIF block and no camera string | ✅ |
| Unauthorised download → 403 and audited | file-store › clinician without DOCUMENTS consent → 403 `CONSENT_REQUIRED` + `access_audit` DENY row; other tenant's patient → 404; allowed downloads audited as `DOWNLOAD` | ✅ |
| ClamAV down → upload rejected with a clear message | file-store › scanner down → 503 `SCANNER_UNAVAILABLE` "Files cannot be checked for viruses right now, so uploads are paused…", nothing stored; live: `docker stop medivault-clamav-1` → same 503 through the dev API | ✅ |
| DB dump contains no plaintext of a seeded canary file | file-store › `pg_dump --data-only` of the test database contains neither the canary string nor its hex form | ✅ |

## How the store works (brief §3.6)
size limit → magic-byte sniff (JPEG/PNG/WebP/HEIC→JPEG, PDF; DICOM and everything else refused) → ClamAV INSTREAM (fail closed) → sharp re-encode (auto-orient, all metadata dropped, 512 px thumbnail) → per-file 256-bit data key, AES-256-GCM per 1 MiB chunk with position + count as AAD, data key wrapped by the KEK (`kekId` stored) → `file_objects` + append-only `file_chunks` in the request transaction. Downloads authorize against the owning record (document / lab report / photograph), decrypt chunk by chunk, check the whole-file SHA-256, and are released only after the transaction with the `DOWNLOAD` audit row commits (`Cache-Control: no-store`, `nosniff`, safe `Content-Disposition`, no ETag).

## Other evidence
| Command | Result |
|---|---|
| `npm run verify:quick` | ✅ lint 0, typecheck 0, unit 63 |
| `npm run test:integration -w backend` | ✅ 104 in 6 files (file-store 10, legacy-retirement 1, adversarial 13: 199 routes = 199 mounted + 2 app-level, 0 without schema validation, anonymous → 401 on 173, wrong role → 403 on 1120, tenant swap → 404 on 43) |
| legacy-retirement (lifecycle) | DB built to `20261006000001`; ledger guard refuses → export → resolve → gateway guard refuses → `--relink` against a stub gateway: 2 re-linked (hash-checked, scanned, encrypted), 1 failed → flagged; pointer and ledger columns gone |
| `npm run routes:diff` · `knip` · `docs:check` | ✅ 0 unmatched · clean · pass |
| `node backend/scripts/e2e-smoke.js …` (live dev stack, real ClamAV) | ✅ 24/24 |
| `node backend/scripts/e2e-seed.js && npm run test:e2e` | ✅ 4/4 (Chromium) |
| Dev database | ledger queue: 163 rows exported (`archive/legacy-data/fabric-2026-10-04/manifest.json`) then dropped; gateway pointers: a scan of every text column found none, so the drop needed no export |

## Known limits (tracked)
- Uploads are buffered in memory (≤ 25 MiB) rather than streamed end to end; downloads are assembled in memory so the audit commits first.
- Clinical photographs belong to an appointment until encounters exist (Phase 7); the derm workspace views (side-by-side, timelines) are Phase 10. Erasure requests and photographs have API routes; their screens come with Phase 8.
- Application documents for hospital/doctor onboarding are collected offline (N-32).
- Integration suites run at most two files in parallel: each starts its own PostgreSQL container.
- Human (§4): rotate and close the gateway account after reviewing its logs; delete the old ledger crypto material left in local `fabric/` folders; run the history purge.
