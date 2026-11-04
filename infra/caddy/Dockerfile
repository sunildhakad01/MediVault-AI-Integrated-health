# syntax=docker/dockerfile:1
# Caddy with the Coraza WAF (OWASP Core Rule Set embedded) and the rate-limit module
# (brief Phase 12.6). Bases pinned by digest; module versions pinned (brief Phase 7.7).
FROM caddy:2.11.7-builder@sha256:c4cd20eaa0b69112fd5d4f721ffc9671687e1d5d0b155c8620cf7546dbef94c0 AS build
RUN xcaddy build \
      --with github.com/corazawaf/coraza-caddy/v2@v2.6.2 \
      --with github.com/mholt/caddy-ratelimit@5625512f24f6

FROM caddy:2.11.7@sha256:36c24ad91a7ff7bc4c87fe22bfa8df3c4b18da0773d73fc12ee2c52b98c0bb7e
# Security updates the pinned base predates (Trivy, V3): brotli, curl.
RUN apk upgrade --no-cache brotli-libs curl libcurl
COPY --from=build /usr/bin/caddy /usr/bin/caddy
COPY infra/caddy/Caddyfile /etc/caddy/Caddyfile
