# Intrusion check — 2026-10-02

Environment: local dev DB (`medivault-postgres`, PostgreSQL 15.17). Branch `release/trl4`.
Script: [scripts/security/intrusion-check.sql](../../../scripts/security/intrusion-check.sql) (read-only). Contact details masked.

## Findings

| Check | Result |
|---|---|
| 1 Privileged accounts | 2 admin, 2 hospital_admin (listed below) |
| 2 Admins without seed marker | 1 — `cmrp6pnv…` (`@test.mv`) = e2e fixture created by `backend/scripts/e2e-seed.js`; expected |
| 3 Forged admin-audit actors | 0 rows |
| 4 Approvals by non-admin actors | 0 rows |
| 5 Profile squatting (N-01) | 0 rows |

**Conclusion (dev only):** no evidence of B-01/B-02 abuse in the local dev database.
This says nothing about any other environment. The human owner must still review Pinata
activity logs and any internet exposure history (brief §4.3).

## Raw output

```
== 1. Privileged accounts (admin / hospital_admin) ==
                userId                |    userType    |      role      |   email_domain   | isEmailVerified | isMobileVerified | isActive |        createdAt        |       lastLoginAt       
--------------------------------------+----------------+----------------+------------------+-----------------+------------------+----------+-------------------------+-------------------------
 94a259f0-4a38-4ae9-aa1d-1b63e507c48a | admin          | superadmin     | ***@medivault.in | f               | f                | t        | 2026-05-13 17:35:17.955 | 2026-06-12 19:33:42.144
 cmp4d5vzm0007iu7c5hhwr5fd            | hospital_admin | hospital_admin | ***@fortis.com   | f               | t                | t        | 2026-05-13 17:59:02.962 | 
 cmp4dwv790009iu7c73yk47e4            | hospital_admin | hospital_admin | ***@max.com      | f               | t                | t        | 2026-05-13 18:20:01.653 | 2026-05-13 18:35:57.361
 cmrp6pnv60002cbksh2j5vpf9            | admin          |                | ***@test.mv      | t               | f                | t        | 2026-07-17 17:01:02.611 | 2026-08-19 08:48:31.704
(4 rows)

== 2. Admin accounts created through public registration (pinSalt empty, no seed marker) ==
          userId           |        createdAt        |       lastLoginAt       | seeded_marker 
---------------------------+-------------------------+-------------------------+---------------
 cmrp6pnv60002cbksh2j5vpf9 | 2026-07-17 17:01:02.611 | 2026-08-19 08:48:31.704 | 
(1 row)

== 3. Admin audit rows whose actor is not a real admin userId (forged via x-admin-session or fallback literal) ==
 adminId | rows | first_seen | last_seen | actions 
---------+------+------------+-----------+---------
(0 rows)

== 4. Hospitals / doctors approved by an actor that is not a real admin ==
 kind | id | status | verifier | verifiedAt 
------+----+--------+----------+------------
(0 rows)

== 5. Profiles bound to a user of a different type (N-01 profile squatting) ==
 profile | id | userId | userType 
---------+----+--------+----------
(0 rows)

```
