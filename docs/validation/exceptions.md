# Security scan exceptions (V3)

V3 allows a high / critical finding only as a documented, justified exception with an expiry
(brief §0.2). Each entry here is mirrored, with the same expiry, in `osv-scanner.toml`; an expired
entry fails the security workflow again. Reviewed 2026-11-24 against `npm audit` (0 critical; the high
entries below are one advisory group each, needing a major upgrade).

| Package (installed) | Advisories | Where it runs | Why not fixed now | Expires |
|---|---|---|---|---|
| postcss 8.5.x bundled in next 15.5.29 (web) | 4 — GHSA-qx2v-qp2m-jg93, GHSA-6g55-p6wh-862q, GHSA-fxqj-rqcc-2cmp, GHSA-r28c-9q8g-f849 | Next.js build only: compiles MediVault's own stylesheets | Fixed only in next 16 (a major). Every advisory needs attacker-controlled CSS or source maps; the build processes only CSS in this repository, and the running server never parses CSS. Revisit with the Next 16 upgrade. | 2027-01-31 |
| deepmerge-ts < 8 via prisma 6.19 / @prisma/config (backend, dev + migrate image) | GHSA-ggr8-5vv4-36mx | Prisma CLI configuration loading (`prisma generate`, `migrate deploy`) | Fixed only in prisma 7 (a major, a migration of its own). Stack exhaustion needs a recursive object graph handed to the merge; the CLI merges the repository's own configuration. The application image does not carry the CLI (Dockerfile `migrate` stage). | 2027-01-31 |
| effect 3.21.0 via prisma 6.19 / @prisma/config (backend, dev + migrate image) | GHSA-7589-6fvf-x4pw | Prisma CLI configuration loading (`prisma generate`, `migrate deploy`) | `@prisma/config` pins 3.21.0 exactly; the fix (3.22.1) reaches it only through prisma 7 (a major, a migration of its own). An npm override was tried on 2026-11-24 and dropped the package from the tree instead (npm 11 with an existing lockfile). The ReDoS needs attacker-chosen input to a `Schema.TemplateLiteral`; the CLI parses the repository's own configuration. `@prisma/config` is a development dependency of `@prisma/client`, so the running API never loads it. | 2027-01-31 |

Moderate findings (not V3-blocking) left after the fix: minimatch / glob through eslint, typescript-eslint, nodemon and
testcontainers (development and test tooling, not in any image's running code), and next / postcss-nested /
postcss-selector-parser / tailwindcss (build-time CSS tooling, the same reasoning as postcss above).

nodemailer: upgraded from 6.10.1 to 10.2.1 on 2026-11-04 (N-63), closing its 19 advisories; the release
was 13 days old against the 14-day rule, taken so that V7 runs on final dependencies before the
exception expired.

Fixed on 2026-10-26 and 2026-11-04 by `npm audit fix` (within their current major): body-parser 2.4.0, multer 2.5.0,
zod 4.6.7, undici 8.12.3, vite 8.3.5, fast-uri 3.1.9, qs 6.16.1, follow-redirects 1.16.2, next 15.5.29. Several of these releases were under
14 days old; the request-path denial-of-service fixes (compressed bodies, uploads, oversized
collections) outweigh the wait (decision 2026-10-26).
