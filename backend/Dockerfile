# syntax=docker/dockerfile:1
# Build from the repository root:  docker build -f backend/Dockerfile .
# Base pinned by digest (brief Phase 7.7); bump deliberately.
FROM node:24-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6 AS base
# perl-base: a security update the pinned base predates (Trivy CRITICAL, Gate 12).
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && apt-get install -y --no-install-recommends --only-upgrade perl-base \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /repo

# Workspace manifests only, so dependency layers cache across source changes.
FROM base AS deps
# Everything after the base runs as the unprivileged node user (dev stages included).
RUN chown node:node /repo
USER node
COPY --chown=node:node package.json package-lock.json tsconfig.base.json ./
COPY --chown=node:node backend/package.json backend/package.json
COPY --chown=node:node MediVault-main/package.json MediVault-main/package.json
COPY --chown=node:node packages/clinical-core/package.json packages/clinical-core/package.json
RUN npm ci --workspace backend --ignore-scripts --no-audit --no-fund

FROM deps AS dev
COPY --chown=node:node packages/clinical-core packages/clinical-core
COPY --chown=node:node backend backend
RUN npx --workspace backend prisma generate
WORKDIR /repo/backend
ENV UV_THREADPOOL_SIZE=16
# The schema is bind-mounted in dev; regenerate the client so it always matches.
CMD ["sh", "-c", "npx prisma generate && npm run dev"]

FROM deps AS build
COPY --chown=node:node packages/clinical-core packages/clinical-core
COPY --chown=node:node backend backend
RUN npx --workspace backend prisma generate \
 && npm prune --workspace backend --omit=dev --ignore-scripts --no-audit --no-fund

# Migrations only (release.yml): the Prisma CLI and the migration files, run once per deploy with
# the owner connection. The application image never carries the CLI.
FROM deps AS migrate
COPY --chown=node:node backend/prisma backend/prisma
WORKDIR /repo/backend
CMD ["sh", "-c", "DATABASE_URL=\"$MIGRATION_DATABASE_URL\" npx prisma migrate deploy"]

FROM base AS prod
# DNS lookups run on libuv's pool (default 4). With Valkey unreachable, its clients' slow lookups filled
# the pool and every other host waited behind them (N-69, V8).
ENV NODE_ENV=production UV_THREADPOOL_SIZE=16
COPY --from=build --chown=node:node /repo/node_modules /repo/node_modules
COPY --from=build --chown=node:node /repo/backend /repo/backend
# Shared clinical logic (node_modules/@medivault/clinical-core links here).
COPY --from=build --chown=node:node /repo/packages/clinical-core/package.json /repo/packages/clinical-core/package.json
COPY --from=build --chown=node:node /repo/packages/clinical-core/src /repo/packages/clinical-core/src
WORKDIR /repo/backend
USER node
EXPOSE 3002
# Liveness only; readiness (/health/ready) is for the load balancer.
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3002/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# Migrations are applied by the deploy pipeline (`prisma migrate deploy`), not at boot.
CMD ["node", "server.js"]
