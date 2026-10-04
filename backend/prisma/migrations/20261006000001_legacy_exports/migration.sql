-- Records that legacy data (retired Fabric ledger, later IPFS pointers) was exported to
-- archive/legacy-data/ before its columns are dropped. Written only by the export
-- scripts on the owner connection; the API role has no access.
CREATE TABLE "legacy_exports" (
    "name"       TEXT        NOT NULL,
    "exportedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "rowCount"   INTEGER     NOT NULL,
    "sha256"     CHAR(64)    NOT NULL,
    "location"   TEXT        NOT NULL,
    CONSTRAINT "legacy_exports_pkey" PRIMARY KEY ("name")
);
REVOKE ALL ON "legacy_exports" FROM PUBLIC;
