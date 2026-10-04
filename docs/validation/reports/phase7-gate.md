# Phase 7 — Runtime: worker, horizontal scaling, real-time, health — gate report
Date 2026-10-04 · branch `release/trl4` · commits after `dd97c89` (see `git log`)

## Closed findings
| ID | Evidence |
|---|---|
| B-36 | worker-jobs › one schedule, each tick once; runtime › teleconsult across replicas, rate limit across replicas; auth-sessions › revocation on replica B; gate7 (below) |
| B-19 | production images in the gate stack; `development` only in `compose.dev.yml` |
| OPS-1, OPS-2, OPS-3 | runtime › health; gate7 › SIGTERM; `docker image inspect` (user `node`, healthcheck); pinned digests; prod limits |
| N-35, N-36, N-37 | migration ownership + BYPASSRLS for the migration role; sealing lock; `_prisma_migrations` read-only for the API |
| In progress | DB-3 (login history archival → Phase 12), RT-2 (two-browser media E2E → Phase 13) |

## Gate 7 items — `compose.yml + compose.test.yml` (production images, 2 API replicas, 2 workers), `node backend/scripts/gate7.mts`
Raw output: [raw/gate7-2026-10-04.md](raw/gate7-2026-10-04.md) (run twice; both 4/4).

| Gate item | Result | Evidence |
|---|---|---|
| A reminder scheduled once is delivered once | ✅ | 2 workers; 1 outbox row (delivered), 1 in-app notification for the reminder minute |
| Teleconsult connects with doctor and patient on different replicas | ✅ | doctor socket on replica 1 (:3012), patient on replica 2 (:3013): waiting room → admit → offer/answer relayed; initiator decided by the server. Signaling-level (socket clients), not two browsers exchanging media — see DECISIONS; media E2E is a Phase 13 item (RT-2) |
| Rate limit is global across replicas | ✅ | 60 requests alternating replicas → 60×200, 61st → 429 |
| SIGTERM during a request completes it | ✅ | ClamAV paused to hold an upload in flight; `docker kill --signal SIGTERM` replica 1 → `/health/ready` 503 during drain → upload completed 201 (~8.5 s in flight) → container exited 0 |

## Other evidence
| Command | Result |
|---|---|
| `npm run verify:quick` | ✅ lint 0, typecheck 0, unit 63 |
| `npm run test:integration -w backend` | ✅ 112 in 8 files (new: worker-jobs 4 — two workers, dead-letter, concurrent sealing, retention; runtime 4 — two `server.js` replicas: health, signaling, rate limit, TURN credentials) |
| Fresh-database check (gate stack) | after 20261008000003: 0 tables/enums not owned by `mv_owner`; a table created afterwards is owned by `mv_owner`; 10 definer functions unchanged; `mv_owner` BYPASSRLS |
| `routes:diff` · `removed-tech` · `knip` · `docs:check` | ✅ 0 unmatched · 0 findings · clean · pass |
| Live dev stack | worker on BullMQ (6 schedules); `/health/ready` all up; e2e smoke 24/24; `npm run test:e2e` 4/4 |

## Deliberately not done / deviations
- `/health/ready` does not fail on Valkey or ClamAV (reported as `degraded`) — §2 rule 14, DECISIONS 2026-10-04.
- No `pdf` / `notifications` queues yet: the outbox delivers notifications; PDFs are generated in the request until Phase 9 moves them to the worker.
- Dead-letter queue has no Grafana panel/alert yet (observability is Phase 12).
- coturn needs a public address and published UDP range in production (infra, Phase 12); dev runs without TURN.

## Docs updated
PROGRESS, FINDINGS, DECISIONS, STATUS (via findings), [modules/platform-runtime.md](../../modules/platform-runtime.md), generated docs.

## Next phase starts with
Phase 8 — frontend foundation (design system, accessibility, data layer, identity banner, drafts, offline).
