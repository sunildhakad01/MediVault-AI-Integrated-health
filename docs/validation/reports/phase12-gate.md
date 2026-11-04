# Phase 12 — Observability, edge, CI/CD — gate report
Date 2026-11-04 · branch `release/trl4` · SHA at the run: `17ec9a2` · checks: [raw/gate12-2026-11-04.md](raw/gate12-2026-11-04.md)

**Result: not passed.** Four of the five gate items pass; "all workflows green" cannot be checked until the branch is on GitHub, which needs the owner's go-ahead.

## Gate commands and results
| Item | Result | Evidence |
|---|---|---|
| Grafana dashboards load with live data | ✅ | `node scripts/observability/gate12.mjs`: datasource OK; engineering 27/29 panels, hospital ops 5/12 with data; every required panel has data. Empty panels count events that did not occur in the run |
| Synthetic 5xx burst → alert | ✅ | database stopped 8 min under load: 444 of 1,110 requests 5xx; 5xx alert active at Alertmanager; e-mail received (Mailpit) |
| ZAP baseline: 0 High / Medium | ✅ | through the edge: 0 High, 0 Medium; 2 Low (site isolation, "ZAP is out of date") and informational only |
| Trivy: 0 CRITICAL (fixable) in the application images | ✅ | api 0, web 0, caddy 0 |
| All workflows green on the branch | ❌ not run | Needs the branch on GitHub. Locally: actionlint clean; Semgrep and gitleaks in [V3](raw/) |

Alerts on the healthy stack before the burst: only `DiskAlmostFull` for the lab machine's Windows C: drive, which is genuinely almost full. `ClockNotSynchronised` was pending in an earlier run: the WSL2 VM's clock is set by Hyper-V, not NTP. Hosts need an NTP client ([time-and-log-retention](../../runbooks/time-and-log-retention.md)).

## Closed findings
| ID | Evidence |
|---|---|
| B-17, B-37, API-4, OPS-4, OPS-5 | see [FINDINGS](../../status/FINDINGS.md) |
| N-59 edge 5xx invisible to the API's alert | `EdgeErrorRateHigh`; Gate 12 burst |
| N-60 backup metric unreadable | own `backup_metrics` volume; metric present in Prometheus |
| N-62 WAL and certificate alerts false on a healthy lab | absent from the pre-burst alert list above |
| N-63 nodemailer advisories | 10.2.1; `npm audit` |
| N-64 failed scraped gauge exported 0 | `observability.test.js`; `mv_wal_archive_failed_total` steady through the outage |
| N-65 ZAP could not reach the edge | `default_sni`; the ZAP check now runs |
| N-66 production web container never healthy | `HOSTNAME=0.0.0.0`; container healthy |
| N-67 GCM tag length | `tests/platform/file-tags.test.ts` (fails on the old code) |
| N-68 CSP inline styles and missing policy | `csp.test.ts`; ZAP 0 Medium. These check the header, not the page: Phase 13 found the toast library's rules still refused in the browser (N-79, fixed; `e2e/a11y.spec.mjs` now listens for violations) |

## What changed
- `backend/src/platform/{log,metrics,tracing}`, `worker/metrics.ts`: redacted logs, metrics, traces, `mv_wal_segments_unarchived`.
- `infra/observability/`, `compose.observability.yml`, `scripts/observability/`: Prometheus, Alertmanager, Grafana, Loki, Alloy, Tempo, exporters; generated dashboards; the gate driver.
- `infra/caddy/`: Caddy 2.11.7, Coraza + CRS, TLS, headers, default CSP, per-path size limits, metrics.
- `.github/workflows/`: ci (+ migration drift, destructive detector, OpenAPI diff), security, e2e, load, release.
- `docs/runbooks/`: incident response, deploy / rollback, key rotation, break-glass review, downtime fallback, time and log retention, on-call.
- `backend/scripts/dlq.mts`: dead-letter review.
- Images: every stage after the base runs as `node`; patched base packages.
- `MediVault-main/lib/csp.ts`: nonce-only style elements in production.

## Deliberately not done
- Pushing the branch: the owner decides (PROGRESS, blockers).
- WAF body inspection under `/api/` stays off: CRS rules matched clinical text and base64 documents (DECISIONS 2026-10-26); the API's strict schemas validate bodies.
- Low ZAP alert "Insufficient Site Isolation": below the gate's threshold. Cross-origin isolation headers were not tried; they would need testing against the payment SDK frame.

## New risks / new findings
- N-61 (open): medication reminders due during a database outage are never sent; a late reminder may prompt a double dose, so this is a clinical decision. The gate's 8-minute outage dead-lettered 8 reminder ticks; the runbook records the window for the hospital.
- The edge allows 1,200 requests a minute per address and the API 3,000: a hospital's staff behind one NAT address are a capacity question (V7 report).

## Docs updated
PROGRESS, FINDINGS, DECISIONS, STATUS, runbooks, generated docs.

## Next phase starts with
Phase 13 campaign on the test stack: V6, V8, V7, restore drill, V10; then E2E on the dev stack.
