# Runbook — secrets rotation

**Owner:** human (brief §4.1). **Assume every value that existed before 2026-10-02 is compromised**
(Audit §10.1): it sat in tracked files, untracked `.env*` files, zip copies, or the browser bundle.

## Order of operations

1. Rotate at the provider (table below) — revoke the old value, issue a new one.
2. Put the new value **only** in the untracked env file / secret store named in the table.
3. Restart the affected service; confirm it boots (the API refuses weak/missing secrets).
4. Tick the row and add a dated line to `docs/DECISIONS.md` (no values!).
5. After all rows are done, run [scripts/security/purge-history.md](../../scripts/security/purge-history.md).

Generate random values with:
`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

## Inventory

| Secret | Where it is read | Where to set it | How to rotate | Done |
|---|---|---|---|---|
| Pinata JWT (`NEXT_PUBLIC_PINATA_JWT`, `PINATA_JWT`) | nowhere since 2026-10-02 (uploads disabled) | — do not set | Pinata dashboard → API Keys → revoke; review pin/activity log for unknown pins; unpin & delete account after Phase 6 migration | ☐ |
| `GEMINI_API_KEY` | AI-Vaidya LLM chain | `services/ai-vaidya/.env` (moved there in Phase 11.1) | Google AI Studio → delete key → create | ☐ |
| `GROQ_API_KEY` | AI-Vaidya fallback | `services/ai-vaidya/.env` (moved there in Phase 11.1) | Groq console → API keys | ☐ |
| HuggingFace token (`HUGGINGFACE_API_KEY`) | AI ingestion and the cross-encoder re-ranker | `services/ai-vaidya/.env` (moved there in Phase 11.1) | HF settings → Access tokens → invalidate | ☐ |
| AIKosh API key | `rag:aikosh` fetcher | `services/ai-vaidya/.env` (moved there in Phase 11.1) | AIKosh portal | ☐ |
| `EMAIL_PASSWORD` (Gmail app password) | backend mail | `backend/.env` | Google account → App passwords → revoke; dev uses Mailpit (no password) | ☐ |
| `JWT_SECRET` (backend) | nowhere since Phase 3 (opaque server sessions replaced JWTs) | — delete from env files | the old value still signs nothing; remove it | ☐ |
| `MV_KEK` (backend) | `backend/src/platform/crypto/secretbox.ts` (wraps TOTP secrets; file keys from Phase 6) | `backend/.env` / Docker secret `MV_KEK_FILE` | **do not just replace**: a new KEK needs re-wrapping (`keys:rotate`, Phase 6); until then rotating it forces every user to re-enrol TOTP | ☐ |
| `JWT_REFRESH_SECRET`, `DEV_JWT_SECRET` | nowhere (removed) | — delete from env files | — | ☐ |
| `POSTGRES_PASSWORD` / `DATABASE_URL` password | compose + `backend/.env` | root `.env`, `backend/.env` | `ALTER USER medivault WITH PASSWORD '<new>'` then update both files. **Dev DB rotated 2026-10-02** by the agent | ☑ dev |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | payments | `backend/.env` | Razorpay dashboard → API keys → regenerate | ☐ |
| `TWILIO_AUTH_TOKEN`, `MSG91_API_KEY` | SMS | `backend/.env` | provider console | ☐ |
| `ABDM_CLIENT_SECRET` | ABDM sandbox | `backend/.env` | ABDM sandbox portal | ☐ |
| `FABRIC_CA_ADMIN_PASS`, CouchDB `adminpw` | Fabric (retired Phase 6) | — | no rotation; Fabric is being removed. Do not reuse anywhere | ☐ |
| Fabric TLS / MSP private keys | Fabric containers | untracked since 2026-10-02 | regenerate only if Fabric is kept (it is not — §3.2) | ☐ |
| Admin PIN `123456` (old seed default) | any DB seeded before 2026-10-02 | — | reset the PIN of every admin account; `prisma/seed.js` no longer has a default | ☐ |

## Verification

- `cd backend && node -e "require('dotenv').config(); console.log(require('./src/config/secrets').findSecretProblems())"` prints `[]`.
- Working-tree gitleaks scan is clean (see Gate 0 report for the command).
- The production browser bundle contains no `NEXT_PUBLIC_*` secret (`grep -r PINATA MediVault-main/.next/static` is empty after a build).
