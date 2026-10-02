# Purge secrets from git history — HUMAN-RUN ONLY

> The agent wrote this file and must **never** run it (brief §2.8, §4.2, §11).
> Rewriting history breaks every clone and open PR. Coordinate with everyone first.

## 0. Before you start

1. **Rotate first** — follow [docs/runbooks/secrets-rotation.md](../../docs/runbooks/secrets-rotation.md).
   Purging history does not un-leak anything: forks, clones, CI caches and zip
   copies (e.g. `MediVault-main.zip` in Downloads) keep the old values.
2. Merge or close every open branch you care about; note their SHAs.
3. Take a mirror backup: `git clone --mirror <remote> medivault-backup.git`.
4. Install git-filter-repo: `pip install git-filter-repo`.

## 1. What is in history (gitleaks `git` scan, 2026-10-02, 12 findings)

| Path | Rule | Note |
|---|---|---|
| `fabric/organizations/ordererOrganizations/medivault.local/orderers/orderer.medivault.local/tls/server.key` | private-key | Fabric TLS key |
| `fabric/organizations/ordererOrganizations/medivault.local/users/Admin@medivault.local/tls/client.key` | private-key | |
| `fabric/organizations/peerOrganizations/hospital1.medivault.local/peers/peer0.hospital1.medivault.local/tls/server.key` | private-key | |
| `fabric/organizations/peerOrganizations/hospital1.medivault.local/users/Admin@hospital1.medivault.local/tls/client.key` | private-key | |
| `fabric/organizations/peerOrganizations/hospital1.medivault.local/users/User1@hospital1.medivault.local/tls/client.key` | private-key | |
| `fabric/organizations/peerOrganizations/hospital2.medivault.local/peers/peer0.hospital2.medivault.local/tls/server.key` | private-key | |
| `fabric/organizations/peerOrganizations/hospital2.medivault.local/users/Admin@hospital2.medivault.local/tls/client.key` | private-key | |
| `fabric/organizations/peerOrganizations/hospital2.medivault.local/users/User1@hospital2.medivault.local/tls/client.key` | private-key | |
| `docker-compose.yml` (2 revisions) | generic-api-key | `medivault123`, `admin123`, `adminpw` |
| `MediVault-main/docker-compose.yml` | generic-api-key | `medivault123` (file deleted 2026-10-02) |
| `CONFIGURATION_SETUP_GUIDE.md` | generic-api-key | a `JWT_SECRET` value |

Values that were **never committed** but were exposed in local files / the browser
bundle and must still be rotated: Pinata JWT (`NEXT_PUBLIC_PINATA_JWT`), Gemini,
Groq, HuggingFace, AIKosh keys, email app password, Razorpay, Twilio/MSG91,
ABDM client secret, both JWT secrets, Fabric CA admin password.

Re-run the scan to confirm before purging:

```bash
docker run --rm -v "$PWD:/repo:ro" zricethezav/gitleaks:latest git /repo \
  --config /repo/.gitleaks.toml --redact -v
```

## 2. Purge

```bash
git clone --no-local <remote> medivault-purge && cd medivault-purge

# Remove the Fabric key material everywhere (the network is retired in Phase 6)
git filter-repo --invert-paths \
  --path-glob 'fabric/organizations/**/tls/*.key' \
  --path-glob 'fabric/organizations/**/keystore/*' \
  --path-glob '**/*_sk' \
  --path MediVault-main/docker-compose.yml

# Replace literal credentials that live inside files we keep
cat > ../replacements.txt <<'EOF'
medivault123==>REMOVED_CREDENTIAL
admin123==>REMOVED_CREDENTIAL
adminpw==>REMOVED_CREDENTIAL
regex:JWT_SECRET=[A-Za-z0-9+/=_-]{16,}==>JWT_SECRET=REMOVED_CREDENTIAL
EOF
git filter-repo --replace-text ../replacements.txt

# Verify: must print "no leaks found"
docker run --rm -v "$PWD:/repo:ro" zricethezav/gitleaks:latest git /repo --config /repo/.gitleaks.toml --redact
```

## 3. Publish and clean up

```bash
git remote add origin <remote>
git push --force --all origin && git push --force --tags origin
```

- Ask GitHub support to purge cached views / PR refs (`refs/pull/*` are not rewritten by a force push).
- Every collaborator re-clones (never `git pull` into an old clone).
- Delete old zip/tar copies of the repo (`MediVault-main.zip`, `*.tar.gz` chaincode packages).
- Record the date and new root SHA in `docs/DECISIONS.md`.
