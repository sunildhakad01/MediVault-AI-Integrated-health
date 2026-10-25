# Runbook — key rotation

Credentials issued by outside providers (database passwords, SMTP, model-provider keys, …) are in
[secrets-rotation.md](secrets-rotation.md). This runbook covers the keys MediVault itself uses to
encrypt and sign. Values are never written into tickets, logs or this repository.

## Key-encryption key (`MV_KEK`, `MV_KEK_ID`)

What it protects: the data keys of every stored file (`file_objects`), TOTP secrets
(`mfa_factors`) and invitation tokens waiting in the outbox (envelope encryption, brief §3.6).
Derived from it (never stored): CSRF tokens, one-time-code hashes and tickets, login-throttle keys.

1. Generate a new key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
2. Pick a new id (`kek-2`, …). Set `MV_KEK` / `MV_KEK_ID` to the new key and id, and
   `MV_KEK_PREVIOUS` / `MV_KEK_PREVIOUS_ID` to the old ones, for the API **and** the worker.
3. Restart api and worker. Both keys are now readable; everything new is sealed under the new one.
4. Re-wrap: `npm run keys:rotate -w backend` (owner connection). Exit 0 = done; 1 = some rows could
   not be opened — they are listed by id: investigate before going on. Safe to re-run. File
   contents are not re-encrypted, only their small wrapped keys, so it is fast.
5. Remove `MV_KEK_PREVIOUS` / `MV_KEK_PREVIOUS_ID`, restart. Destroy the old key.

Effects to expect: CSRF tokens and one-time codes derived from the old key stop verifying at
step 3 — open pages fetch a new CSRF token (a reload at worst), and codes sent before the switch
must be requested again. Rotate in a quiet window. Losing the KEK without a rotation means every
stored file and TOTP secret is unreadable: keep it in the secret store with a sealed backup copy.

## AI service token key (`AI_SERVICE_SIGNING_KEY` / `AI_SERVICE_VERIFY_KEY`)

The API signs 60-second internal tokens with the private seed; the AI service holds only the
public key.

1. `npm run ai:keys -w services/ai-vaidya -- --write` (writes the new seed to `backend/.env` and the
   public key to `services/ai-vaidya/.env`; in production put them in the secret store instead).
2. Restart **ai-vaidya first, then api**. Between the two restarts AI requests fail closed (503,
   audited as ERROR); nothing else is affected. Tokens live 60 s, so there is nothing to revoke.

## Backup repository cipher (`BACKUP_CIPHER_PASS`)

Encrypts every pgBackRest file. It cannot be changed for an existing repository: create a new
repository (new bucket / path) with the new passphrase, take a full backup into it, keep the old
repository until its retention ends, and record both in [backup-restore.md](backup-restore.md).

## Sessions

Session tokens are random and stored only as hashes; there is no signing key to rotate. To end
sessions, revoke them (`POST /api/v1/auth/users/:userId/sessions/revoke`, administrators with a
fresh step-up, or "sign out other devices" for a user). Revoked sessions are kept, never deleted.

After any rotation: a dated line in `docs/DECISIONS.md` (which key, when, by whom — no values).
