# Runbook — incident response and on-call

**Owner:** the on-call engineer, then the incident lead. Contacts are placeholders until a human
fills them in (brief §4.9). Nothing here makes MediVault compliant with any law or standard: it is
the operating procedure the lab build supports.

## Contacts (fill in before any pilot)

| Role | Name | Phone | E-mail |
|---|---|---|---|
| On-call engineer (primary) | _TBD_ | _TBD_ | _TBD_ |
| On-call engineer (secondary) | _TBD_ | _TBD_ | _TBD_ |
| Incident lead / engineering manager | _TBD_ | _TBD_ | _TBD_ |
| Data Protection Officer | _TBD_ | _TBD_ | _TBD_ |
| Hospital liaison (per pilot site) | _TBD_ | _TBD_ | _TBD_ |
| CERT-In point of contact (registered with CERT-In) | _TBD_ | _TBD_ | _TBD_ |

## Severity levels

| Level | Meaning | Examples | Response |
|---|---|---|---|
| **SEV1** | Patient safety, PHI exposure, or the whole service down | suspected breach; wrong patient's data shown; API 5xx > 25 %; database down; audit chain verify fails | page primary + secondary + lead at once; work continuously; hospital liaison informed within 30 min; CERT-In clock starts (below) |
| **SEV2** | A clinical workflow is down or degraded for many users | encounters cannot be signed; prescriptions refused wrongly; one API replica unhealthy with errors > 1 %; backups older than 26 h | page primary; lead within 1 h; status updates hourly |
| **SEV3** | Degraded, with a workaround | AI-Vaidya degraded or unavailable; e-mail/SMS delivery failing; slow pages (p95 > 2 s) | next working hours; ticket |
| **SEV4** | Cosmetic or single-user | layout issue; one failed upload the user can retry | backlog |

AI-Vaidya is decision support and may be switched off at any time (`AI_SERVICE_URL` unset → the
assistant answers 503); its outage is SEV3 unless it gave unsafe output, which is SEV1.

## First 15 minutes (any SEV1 / SEV2)

1. Acknowledge the alert; open an incident note (time-stamped, IST) — never paste PHI into it.
2. Check health: `curl -s https://<api>/health/ready` (dependency states, no data); Grafana
   "Engineering" dashboard; `docker compose ps`.
3. Contain before you diagnose:
   - suspected credential or token leak → rotate it ([secrets-rotation.md](secrets-rotation.md),
     [key-rotation.md](key-rotation.md)) and sign the affected users out everywhere
     (`POST /api/v1/auth/users/:userId/sessions/revoke`, administrators, fresh step-up — sessions
     are revoked, never deleted);
   - a bad release → roll back ([deploy-rollback.md](deploy-rollback.md));
   - an abusive client → block it at the edge (Caddy) rather than in the app;
   - AI-Vaidya producing unsafe output → unset `AI_SERVICE_URL` and restart the API.
4. Preserve evidence: do not restart or wipe hosts before copying logs (Loki keeps 180 days),
   `ai_audit` / `access_audit` / `admin_audit` are append-only and hash-chained — run
   `npm run audit:verify -w backend` and save its output.
5. Decide whether it is a reportable cyber security incident (below).

## Dead-letter queue (alert `DeadLetterQueueNotEmpty`)

A scheduled job that failed all three attempts is copied to the `dead-letter` queue. Every job is
a schedule tick (audit sealing, outbox delivery, reminders, maintenance) and the next tick runs
on time, so the queue records what was missed; nothing in it is waiting to be re-run.

1. `npm run dlq -w backend -- list` (on a host with `REDIS_URL`): counts by queue, job and error,
   with each group's time range.
2. Errors that all fall inside a known outage ("Unable to start a transaction", "Can't reach
   database server") are the outage itself. Check what it left behind:
   - `audit.seal` — `npm run audit:verify -w backend`: rows are sealed on a later tick, the chain
     must verify and "awaiting sealing" must drain to near 0;
   - `outbox.drain` — the outbox keeps undelivered events and a later drain sends them; the
     engineering dashboard's outbox-pending panel must return to 0;
   - `reminders.minute` — medication reminders due in those IST minutes were **not sent** and are
     not sent later (N-61); record the window in the incident note for the hospital;
   - `audit.verify` — the next run (every 10 min) sets `mv_audit_verify_ok` again.
3. Any other error is a defect: open a FINDINGS row before clearing.
4. Clear what has been reviewed, archived first:
   `npm run dlq -w backend -- clear <ISO time> <file.jsonl>` removes the entries that failed before
   that time after appending them to the file; keep the file with the incident note.

## CERT-In reporting (6-hour clock)

The CERT-In Directions of 28 April 2022 (IT Act s.70B(6)) require reporting listed cyber security
incidents within **6 hours of noticing** them, keeping logs for **180 days** within India, and
synchronising clocks to NIC / NPL time servers. Confirm the current form, address and incident
list on cert-in.org.in before relying on this checklist.

- [ ] Time the incident was **noticed** (IST): ______ → report due by ______
- [ ] Incident type matches the CERT-In list (e.g. unauthorised access, data breach or leak,
      malicious code, attacks on servers / applications, identity theft or phishing)
- [ ] Report sent to CERT-In (incident report form; e-mail `incident@cert-in.org.in` at the time
      of writing) by the registered point of contact — time sent: ______
- [ ] Hospital(s) informed; the DPO decides on notifying the Data Protection Board and affected
      people under the DPDP Act and Rules in force (do not guess the timelines — ask the DPO)
- [ ] Logs and audit verification output preserved (180-day retention, India-hosted)
- [ ] Follow-up information sent as CERT-In requests it

## After the incident

- Post-incident review within 5 working days: timeline, cause, what detected it, what failed to.
- Each action becomes a FINDINGS row or a ticket with an owner and a date.
- If a control was missing (an alert, a test), add it before closing.
