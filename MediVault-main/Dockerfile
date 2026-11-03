# syntax=docker/dockerfile:1
# Build from the repository root:  docker build -f MediVault-main/Dockerfile .
# Base pinned by digest (brief Phase 7.7); bump deliberately.
FROM node:24-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6 AS base
# Security updates the pinned base predates (Trivy CRITICAL, Gate 12): perl-base 5.36.0-7+deb12u4.
RUN apt-get update  && apt-get install -y --no-install-recommends --only-upgrade perl-base  && rm -rf /var/lib/apt/lists/*
WORKDIR /repo

FROM base AS deps
# Everything after the base runs as the unprivileged node user (dev stages included).
RUN chown node:node /repo
USER node
COPY --chown=node:node package.json package-lock.json tsconfig.base.json ./
COPY --chown=node:node backend/package.json backend/package.json
COPY --chown=node:node MediVault-main/package.json MediVault-main/package.json
# The generated API contract (types the web data hooks) is a workspace package.
COPY --chown=node:node packages/contracts packages/contracts
# Shared clinical logic (forms, obligations, calculators) — the same code the API runs.
COPY --chown=node:node packages/clinical-core packages/clinical-core
# Root devDependencies include typescript, which Next needs for the .ts/.tsx sources.
RUN npm ci --workspace MediVault-main --include-workspace-root --ignore-scripts --no-audit --no-fund

FROM deps AS dev
COPY --chown=node:node MediVault-main MediVault-main
WORKDIR /repo/MediVault-main
CMD ["npx", "next", "dev", "-H", "0.0.0.0", "-p", "3000"]

FROM deps AS build
COPY --chown=node:node MediVault-main MediVault-main
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build --workspace MediVault-main

FROM base AS prod
# The standalone server binds to $HOSTNAME, which Docker sets to the container id: listen on all
# addresses so the loopback healthcheck (compose.yml) reaches it as well as the edge does.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /repo/MediVault-main/.next/standalone /repo
COPY --from=build --chown=node:node /repo/MediVault-main/.next/static /repo/MediVault-main/.next/static
COPY --from=build --chown=node:node /repo/MediVault-main/public /repo/MediVault-main/public
WORKDIR /repo/MediVault-main
USER node
EXPOSE 3000
CMD ["node", "server.js"]
