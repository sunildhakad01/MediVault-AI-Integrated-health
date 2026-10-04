# Runtime — worker, replicas, real-time, health, shutdown

How MediVault runs as more than one process (brief Phase 7). Gate evidence:
[phase7-gate.md](../validation/reports/phase7-gate.md).

## Processes

| Process | Command | Replicas | Code |
|---|---|---|---|
| API | `node server.js` | any (stateless; state in PostgreSQL + Valkey) | `backend/server.js`, `src/app.js` |
| Worker | `node src/worker/index.ts` | any (schedules shared in Valkey) | `src/worker/{index,jobs,retention}.ts` |
| Signaling | inside the API (`/telemed`) | every API replica | `src/modules/telemed/{signaling,rooms}.ts` |

## Scheduled jobs (BullMQ on Valkey)

| Queue | Job | When | Notes |
|---|---|---|---|
| audit-seal | `audit.seal` | every 5 s | per-table advisory lock: one chain even with several workers |
| outbox | `outbox.drain` | every 2 s | `SKIP LOCKED` claims; delivery retried with back-off |
| reminders | `reminders.minute` | each minute, IST | uses the tick's scheduled minute; dedupe key `reminder:<id>:<date>T<hh:mm>` |
| reminders | `reminders.digest` | 09:00 IST | dedupe key `digest:<user>:<date>` |
| maintenance | `breakglass.overdue` | hourly | dedupe key per session × admin |
| maintenance | `retention.prune` | 02:23 IST | operational rows only — see `RETENTION` in `retention.ts` |

Schedulers are upserted under fixed ids by every worker; each tick runs on one worker. Jobs
retry 3× (exponential, 5 s); a job that fails its last attempt is copied to `dead-letter`.
Anything that must happen once also carries an `outbox_events.dedupeKey` (unique).

## Teleconsult

- Socket.IO with `@socket.io/redis-adapter`; room state in Valkey hashes `telemed:room:<appointmentId>`.
- Session cookie checked at the handshake and on every `join`; participant read under the caller's RLS context.
- The doctor sends the offer (`initiator` in the join ack and the `admitted` event); nothing is relayed before admission.
- A second tab for the same role replaces the first (`replaced`). Join/admit/end → `access_audit`.
- ICE: `GET /api/v1/telemed/ice-servers` — TURN credentials `username = <expiry>:<userId>`,
  `credential = base64(HMAC-SHA1(TURN_SECRET, username))`, lifetime `TURN_TTL_SECONDS`.
  coturn (compose service, starts only with `TURN_SECRET`) refuses relays into private ranges.
- Web: `MediVault-main/pages/consult/[appointmentId].js` — audio-only fallback, reconnect, notes above the call phases.

## Health

| Route | 200 when | Notes |
|---|---|---|
| `/health/live` | process answers | container healthcheck |
| `/health/ready` | PostgreSQL up, all image migrations applied, not shutting down | Valkey/ClamAV reported, `degraded` — never fail readiness on their own (DECISIONS 2026-10-04) |

## Shutdown (SIGTERM / SIGINT)

API: readiness → 503 · wait `SHUTDOWN_DRAIN_MS` · stop accepting, finish in-flight requests ·
disconnect this replica's sockets · close Valkey · disconnect Prisma · hard stop after
`SHUTDOWN_TIMEOUT_MS`. Compose `stop_grace_period`: api 40 s, worker 70 s (the worker finishes
its job in progress).

## Running two replicas

`compose.test.yml` (production images, 2 API + 2 workers, ports 3012/3013) and
`node backend/scripts/gate7.mts` (reminder-once, cross-replica teleconsult, global rate limit,
SIGTERM mid-request). Stop the dev stack first on an 8 GB Docker host.

## Tests

`tests/integration/worker-jobs.test.ts` (two workers, dead-letter, concurrent sealing, retention),
`tests/integration/runtime.test.ts` (two `server.js` replicas: health, signaling, rate limit, TURN).
