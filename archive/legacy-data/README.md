# Legacy data exports

Data from retired integrations, exported before the columns that held it were dropped.
Not part of the runtime; read-only history.

| Export | Script | Drop migration |
|---|---|---|
| `fabric-<date>/` — Fabric queue, `fabricTxId` anchors, Fabric identities | `npm run legacy:export-fabric -w backend` | `20261006000002_retire_fabric` |

Each export directory holds CSV files and a `manifest.json` (row counts, SHA-256 per file).
**The CSVs are not committed** (they can carry patient identifiers): keep them with the
database backups of the environment they came from. Only the manifests are tracked. Each
export is also recorded in the `legacy_exports` table, which the drop migration checks.
