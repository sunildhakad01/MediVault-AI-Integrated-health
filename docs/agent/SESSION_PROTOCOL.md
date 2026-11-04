# Session protocol

Work spans many sessions. Do not re-read the repository or the brief each time.

## Start of a session
1. Read [AGENTS.md](../../AGENTS.md) and [PROGRESS](../status/PROGRESS.md).
2. For programme work, read only the current phase in [the brief](IMPLEMENTATION_BRIEF.md) §6, plus any §7 / §8 section it names.
3. Prefer generated references to source: [endpoints](../generated/endpoints.md), [schema](../generated/schema.md), [permissions](../generated/permissions.md), [module docs](../modules/). Regenerate with `npm run docs:gen`.
4. Run `npm run verify:quick` before changing anything, so you know the starting state.

## End of a session or task
1. Update PROGRESS (tick tasks, move `▶`, at most 3 lines of next step and blockers).
2. Update [FINDINGS](../status/FINDINGS.md) rows you closed, with the evidence test name.
3. Update STATUS (changed rows only), [DECISIONS](../DECISIONS.md) if you decided something, and the touched notes in `scripts/docs/module-notes.mjs`.
4. Commit: Conventional Commits, `Closes: B-xx`. Never end with uncommitted work, and never use `--no-verify`.

## Evidence
A claim about code comes from reading it; a claim about behaviour comes from running it. A gate passes only with generated output under `docs/validation/reports/`. A failure stays a failure, with its reason and follow-up in STATUS.

## Practical traps
- Never edit `backend/` js / ts / mts / json during a dev-stack E2E run: nodemon restarts the API. Run `node backend/scripts/e2e-seed.js` before every E2E run.
- The dev and test stacks share the network name `medivault-network`: run one at a time.
- Docker cannot mount a Windows 8.3 short path; resolve temp directories with `realpathSync.native`.
- After a Dockerfile change that touches ownership, recreate the dev stack with `up -d --build -V`.
- Do not pipe generated code through shell heredocs with backslashes or quotes; write the file directly.
