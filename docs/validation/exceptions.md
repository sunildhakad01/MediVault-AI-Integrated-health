# Security scan exceptions (V3)

V3 allows a high / critical finding only as a documented, justified exception with an expiry
(brief §0.2). Each entry here is mirrored, with the same expiry, in `osv-scanner.toml`; an expired
entry fails the security workflow again. Reviewed 2026-10-26 against `npm audit` (5 high, 0 critical
remaining after `npm audit fix`).

| Package (installed) | Advisories | Where it runs | Why not fixed now | Expires |
|---|---|---|---|---|
| nodemailer 6.10.1 (backend) | 19 — GHSA-mm7p-fcc7-pg87, -c7w3-x93f-qmm8, -vvjj-xcjg-gr5g, -268h-hp4c-crq3, -wqvq-jvpq-h66f, -rcmh-qjqh-p98v, -p6gq-j5cr-w38f, -8m3c-c648-2xjj, -wmmp-3585-3rmp, -2x7j-588g-ccc2, -cc9r-2j5m-2m83, -6vj9-mwq6-2f5v, -8vvx-rff5-p5rq, -v53p-9fqp-m79j, -r7g4-qg5f-qqm2, -39m8-27wv-hr27, -8c8m-p3m8-cjg8, -m943-m63m-w62w, -85x2-q946-cp5h | API and worker: outbox e-mail (`platform/outbound/messaging.ts`) | The fix is a major upgrade (10.x) and the 10.x line shipped 8 releases between 2026-10-16 and 2026-10-22, the newest 4 days old. MediVault uses one SMTP transport and `sendMail({ from, to, subject, html })` only — no `raw`, `resolveContent`, list headers, DKIM, OAuth2 or JSON transport, which most advisories need. The remaining ones are in recipient-address parsing: recipients are addresses that passed the API's e-mail validation at entry (13 `.email()` inputs); rows written before the programme were not validated, which is the residual risk. **Upgrade to the current 10.x once its release is 14 days old** (N-63). | 2026-11-09 |
| postcss 8.5.x bundled in next 15.5.28 (web) | 4 — GHSA-qx2v-qp2m-jg93, GHSA-6g55-p6wh-862q, GHSA-fxqj-rqcc-2cmp, GHSA-r28c-9q8g-f849 | Next.js build only: compiles MediVault's own stylesheets | Fixed only in next 16 (a major). Every advisory needs attacker-controlled CSS or source maps; the build processes only CSS in this repository, and the running server never parses CSS. Revisit with the Next 16 upgrade. | 2027-01-31 |
| deepmerge-ts < 8 via prisma 6.19 / @prisma/config (backend, dev + migrate image) | GHSA-ggr8-5vv4-36mx | Prisma CLI configuration loading (`prisma generate`, `migrate deploy`) | Fixed only in prisma 7 (a major, a migration of its own). Stack exhaustion needs a recursive object graph handed to the merge; the CLI merges the repository's own configuration. The application image does not carry the CLI (Dockerfile `migrate` stage). | 2027-01-31 |

Moderate findings (not V3-blocking) left after the fix: next / postcss-nested / postcss-selector-parser /
tailwindcss — build-time CSS tooling, the same reasoning as postcss above.

Fixed on 2026-10-26 by `npm audit fix` (within their current major): body-parser 2.4.0, multer 2.5.0,
zod 4.6.7, undici 8.12.3, vite 8.3.5, fast-uri 3.1.9, qs 6.16.1. Several of these releases were under
14 days old; the request-path denial-of-service fixes (compressed bodies, uploads, oversized
collections) outweigh the wait (decision 2026-10-26).
