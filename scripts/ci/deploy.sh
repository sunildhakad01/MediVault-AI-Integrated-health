#!/bin/sh
# Deploy signed images by digest to a compose host over SSH (release.yml; runbook
# docs/runbooks/deploy-rollback.md). The host keeps its own .env files and a checkout of the
# compose files at DEPLOY_PATH. Steps: verify signatures, record the running digests (rollback
# target), take a backup, migrate, roll the services one at a time, wait for readiness.
# Needs: SSH_HOST SSH_USER SSH_KEY SSH_KNOWN_HOSTS DEPLOY_PATH MV_*_IMAGE.
set -eu
: "${SSH_HOST:?}" "${SSH_USER:?}" "${SSH_KEY:?}" "${SSH_KNOWN_HOSTS:?}" "${DEPLOY_PATH:?}"
: "${MV_API_IMAGE:?}" "${MV_WEB_IMAGE:?}" "${MV_AI_IMAGE:?}" "${MV_MIGRATE_IMAGE:?}" "${MV_EDGE_IMAGE:?}"

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
printf '%s\n' "$SSH_KEY" > "$dir/key" && chmod 600 "$dir/key"
printf '%s\n' "$SSH_KNOWN_HOSTS" > "$dir/known_hosts"
ssh_() { ssh -i "$dir/key" -o UserKnownHostsFile="$dir/known_hosts" -o StrictHostKeyChecking=yes "$SSH_USER@$SSH_HOST" "$@"; }

# Signatures are checked on the runner before anything reaches the host.
for img in "$MV_API_IMAGE" "$MV_WEB_IMAGE" "$MV_AI_IMAGE" "$MV_MIGRATE_IMAGE" "$MV_EDGE_IMAGE"; do
  cosign verify "$img" \
    --certificate-identity-regexp "^https://github.com/${GITHUB_REPOSITORY}/" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com >/dev/null
done

ssh_ "cd '$DEPLOY_PATH' && export MV_API_IMAGE='$MV_API_IMAGE' MV_WEB_IMAGE='$MV_WEB_IMAGE' MV_AI_IMAGE='$MV_AI_IMAGE' MV_MIGRATE_IMAGE='$MV_MIGRATE_IMAGE' MV_EDGE_IMAGE='$MV_EDGE_IMAGE' && sh -eu -s" <<'REMOTE'
dc="docker compose -f compose.yml -f compose.release.yml"
mkdir -p releases
$dc images --format json > "releases/previous-$(date -u +%Y%m%dT%H%M%SZ).json" || true
$dc pull api worker web ai-vaidya caddy migrate
sh scripts/dr/backup-now.sh full
$dc --profile migrate run --rm migrate
for svc in api worker ai-vaidya web caddy; do
  $dc up -d --no-deps --wait "$svc"
done
$dc ps
REMOTE
echo "deployed: $MV_API_IMAGE"
