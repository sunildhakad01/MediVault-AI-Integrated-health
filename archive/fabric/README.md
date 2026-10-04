# Hyperledger Fabric — retired 2026-10, not part of the runtime

MediVault used a two-hospital Fabric network (orderer, peers, CAs, CouchDB) to anchor
audit events, consents and records. It was retired in Phase 6 of the TRL-4 programme
(brief §3.2): tamper evidence now comes from the **hash-chained, append-only audit tables
in PostgreSQL** (`access_audit`, `admin_audit`, `ai_audit`), verified with
`npm run audit:verify -w backend`.

Kept here for reference only — nothing builds, starts or imports it:

| Path | What it was |
|---|---|
| `chaincodes/` | Go chaincode: `audit`, `consent`, `healthcare` |
| `network-config/` | `configtx.yaml`, `core.yaml`, `crypto-config.yaml` |
| `compose.fabric.yml` | the network's compose file |
| `connection-profiles/` | API gateway connection profiles |
| `enroll-admin-wallet.js` | one-time wallet enrolment script |
| `scripts/` | crypto generation, network/chaincode setup and the old Fabric-era full-stack start scripts (superseded by `docker compose`, see AGENTS.md) |

The generated certificates and channel/genesis blocks were removed (git history has them).
Queue rows and anchor ids were exported with `npm run legacy:export-fabric -w backend`
before the columns were dropped (see `archive/legacy-data/`). Do not reintroduce Fabric
(AGENTS.md › Never).
