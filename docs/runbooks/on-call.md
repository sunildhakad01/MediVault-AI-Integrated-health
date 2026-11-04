# On-call

The rota, contacts and escalation numbers are **human-owned** (brief §4): fill them in before any pilot. This page says what to do when an alert arrives.

## When paged

1. Open the alert's runbook annotation, and the Grafana "Engineering" dashboard.
2. Decide severity ([incident-response](incident-response.md)); a suspected breach starts the CERT-In clock (6 hours).
3. Note the time and what you did in the incident note. Never paste patient data into it.

## Alerts

Rules: `infra/observability/alerts.yml`.

| Alert | First check | Then |
|---|---|---|
| `EdgeErrorRateHigh` / `ApiErrorRateHigh` | `/health/ready`: is the database down? | [incident-response](incident-response.md) |
| `ApiLatencyP95High` | Database connections and query latency panels | Slow route panel; consider scaling API replicas |
| `BackupStale` / `BackupMetricMissing` | pgBackRest container and repository reachable | [backup-restore](backup-restore.md) |
| `WalArchiveFailing` | `mv_wal_segments_unarchived`, repository reachable | [backup-restore](backup-restore.md) |
| `DeadLetterQueueNotEmpty` | `npm run dlq -w backend -- list` | [incident-response](incident-response.md), section Dead-letter queue |
| `AuditSealLag` / `AuditChainVerifyFailed` | Worker running? `npm run audit:verify -w backend` | A broken chain is an incident: preserve evidence |
| `AuthFailureSpike` / `AuthzDenialSpike` | Security panels; which accounts and addresses | Block at the edge; [secrets-rotation](secrets-rotation.md) if credentials are suspect |
| `BreakGlassUsed` | Review queue | [break-glass-review](break-glass-review.md) |
| `ClamavDown` | ClamAV container | Uploads are refused meanwhile; other work continues |
| `DiskAlmostFull` | Which mount; backups and logs growth | Add space before the database fills |
| `CertificateExpiringSoon` / `InternalCertificateNotRenewed` | Caddy logs, ACME reachability | Renew before expiry |
| `ClockNotSynchronised` | NTP on the host | [time-and-log-retention](time-and-log-retention.md) |

## When things are down

- Clinical staff follow [downtime-paper-fallback](downtime-paper-fallback.md).
- A bad release: [deploy-rollback](deploy-rollback.md).
- AI-Vaidya producing unsafe output: unset `AI_SERVICE_URL` and restart the API; it answers 503 and everything else continues.
