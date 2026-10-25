#!/bin/sh
# Writes .env, backend/.env and services/ai-vaidya/.env for a throwaway CI stack (e2e.yml,
# release.yml smoke tests): fresh random secrets, synthetic seed credentials, no real mail, SMS,
# payment or model-provider key. Never use the output outside CI.
#   sh scripts/ci/make-env.sh
set -eu
cd "$(dirname "$0")/../.."
rand() { node -e "process.stdout.write(require('crypto').randomBytes($1).toString('hex'))"; }
b64() { node -e "process.stdout.write(require('crypto').randomBytes($1).toString('base64'))"; }

pg=$(rand 24); app=$(rand 24); owner=$(rand 24); sealer=$(rand 24)
cat > .env <<EOF
POSTGRES_PASSWORD=$pg
VALKEY_PASSWORD=$(rand 24)
MV_OWNER_PASSWORD=$owner
MV_APP_PASSWORD=$app
MV_AUDIT_SEALER_PASSWORD=$sealer
MV_AI_RO_PASSWORD=$(rand 24)
MV_BACKUP_PASSWORD=$(rand 24)
MV_REPORTING_PASSWORD=$(rand 24)
MV_MONITOR_PASSWORD=$(rand 24)
BACKUP_S3_ACCESS_KEY=ci$(rand 8)
BACKUP_S3_SECRET_KEY=$(rand 24)
BACKUP_CIPHER_PASS=$(rand 32)
S3_ADMIN_ACCESS_KEY=ci$(rand 8)
S3_ADMIN_SECRET_KEY=$(rand 24)
GRAFANA_ADMIN_PASSWORD=$(rand 16)
EOF

cat > backend/.env <<EOF
NODE_ENV=test
FRONTEND_URL=http://localhost:3000
DATABASE_URL=postgresql://mv_app:$app@127.0.0.1:5433/medivault
MIGRATION_DATABASE_URL=postgresql://medivault:$pg@127.0.0.1:5433/medivault
AUDIT_SEALER_DATABASE_URL=postgresql://mv_audit_sealer:$sealer@127.0.0.1:5433/medivault
MV_KEK=$(b64 32)
MV_KEK_ID=kek-ci
CLAMAV_HOST=clamav
EMAIL_HOST=mailpit
EMAIL_PORT=1025
EMAIL_SECURE=false
EMAIL_FROM=ci@medivault.lab
PAYMENTS_MODE=mock
AI_SERVICE_URL=http://ai-vaidya:8010
SEED_USER_PIN=482915
SEED_USER_PASSWORD=Ci-Synthetic-$(rand 6)
EOF

: > services/ai-vaidya/.env
npm run ai:keys -w services/ai-vaidya -- --write >/dev/null
echo "CI env files written (values not printed)"
