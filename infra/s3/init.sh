#!/bin/sh
# One-shot: lab S3 (SeaweedFS) TLS certificate and identities. pgBackRest's S3
# client requires TLS; the pgbackrest identity may only touch its own bucket.
set -eu
apk add --no-cache openssl >/dev/null
if [ ! -f /conf/s3.crt ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=seaweedfs" \
    -addext "subjectAltName=DNS:seaweedfs,DNS:localhost,IP:127.0.0.1" \
    -keyout /conf/s3.key -out /conf/s3.crt 2>/dev/null
  echo "s3-init: certificate generated"
fi
cat > /conf/s3.json <<JSON
{
  "identities": [
    { "name": "admin",
      "credentials": [{ "accessKey": "${S3_ADMIN_ACCESS_KEY}", "secretKey": "${S3_ADMIN_SECRET_KEY}" }],
      "actions": ["Admin", "Read", "Write", "List", "Tagging"] },
    { "name": "pgbackrest",
      "credentials": [{ "accessKey": "${BACKUP_S3_ACCESS_KEY}", "secretKey": "${BACKUP_S3_SECRET_KEY}" }],
      "actions": ["Read:pgbackrest", "Write:pgbackrest", "List:pgbackrest", "Tagging:pgbackrest"] }
  ]
}
JSON
# SeaweedFS runs as uid 1000; the key must be readable by it and nobody else.
chown 1000:1000 /conf/s3.key /conf/s3.json; chmod 600 /conf/s3.key /conf/s3.json; chmod 644 /conf/s3.crt
echo "s3-init: identities written"
