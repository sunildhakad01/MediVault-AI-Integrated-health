# Runbook — time synchronisation and log retention

## Time

Audit chains, consent windows, break-glass expiry, session lifetimes, appointment slots and the
CERT-In incident clock all depend on correct time. Every timestamp MediVault stores is UTC
(`timestamptz`); India Standard Time is applied only for display and day boundaries.

- **Hosts** run an NTP client (chrony or systemd-timesyncd) against Indian time servers, as the
  CERT-In Directions (28 April 2022) require: NIC (`samay1.nic.in`, `samay2.nic.in`) and the NPL
  India time service. Confirm the current server names in CERT-In's FAQ before configuring.
  Example `/etc/chrony/chrony.conf` lines:
  ```
  server samay1.nic.in iburst
  server samay2.nic.in iburst
  makestep 1.0 3
  ```
- **Containers** use the host clock (no container sets its own time). The audit sealer takes its
  cut-off from the database clock (N-58), so a skew between hosts cannot change what is sealed.
- **Check:** `chronyc tracking` on each host (offset well under 100 ms); compare the database and
  API host clocks: `docker compose exec postgres psql -U medivault -tAc "select now()"` against
  `date -u`. The Phase 12 alerts include NTP not synchronised.
- **Lab note:** on Docker Desktop (Windows / macOS) the Linux VM's clock can drift after the laptop
  sleeps; 300 ms was seen on 2026-10-25. Restart Docker Desktop if `select now()` and the host
  clock differ by more than a second.

## Log retention

- Application logs are JSON lines on stdout (pino, redacted — Phase 12.1), collected by Promtail
  into **Loki with 180 days' retention** (`infra/observability/loki.yml`, `retention_period: 4320h`),
  stored in India. Nothing in them identifies a patient: route templates, request ids, roles.
- The audit tables (`access_audit`, `admin_audit`, `ai_audit`) are the record of who did what. They
  are kept indefinitely, append-only and hash-chained; they are not logs and are never pruned by
  the log retention.
- Container stdout on the host: Docker's `json-file` driver with rotation (`max-size: 50m`,
  `max-file: 5`) so a host disk never fills; Loki holds the 180 days.
