# syntax=docker/dockerfile:1
# Caddy with the Coraza WAF (OWASP Core Rule Set embedded) and the rate-limit module
# (brief Phase 12.6). Bases pinned by digest; module versions pinned (brief Phase 7.7).
FROM caddy:2.11.6-builder@sha256:f5b1a66449d305280e559dba0ab9f7ce9a2a14c527c79d7c6fb48abc8f895818 AS build
RUN xcaddy build \
      --with github.com/corazawaf/coraza-caddy/v2@v2.6.1 \
      --with github.com/mholt/caddy-ratelimit@5625512f24f6

FROM caddy:2.11.6@sha256:3422ce6de165df66534f9b9ba50efaf457114ec961763cc52f5dbdaac2972d73
COPY --from=build /usr/bin/caddy /usr/bin/caddy
COPY infra/caddy/Caddyfile /etc/caddy/Caddyfile
