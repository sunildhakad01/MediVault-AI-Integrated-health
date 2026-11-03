# syntax=docker/dockerfile:1
# Build from the repository root:  docker build -f services/ai-vaidya/Dockerfile .
# Base pinned by digest (brief Phase 7.7); bump deliberately.
FROM node:24-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6 AS base
# Security updates the pinned base predates (Trivy CRITICAL, Gate 12): perl-base 5.36.0-7+deb12u4.
RUN apt-get update  && apt-get install -y --no-install-recommends --only-upgrade perl-base  && rm -rf /var/lib/apt/lists/*
WORKDIR /repo

FROM base AS deps
# Everything after the base runs as the unprivileged node user (dev stages included).
RUN chown node:node /repo
USER node
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node services/ai-vaidya/package.json services/ai-vaidya/package.json
RUN npm ci --workspace services/ai-vaidya --omit=dev --ignore-scripts --no-audit --no-fund

# Dev: the source (and the local vector store) is bind-mounted.
FROM deps AS dev
WORKDIR /repo/services/ai-vaidya
CMD ["node", "server.js"]

FROM deps AS prod
ENV NODE_ENV=production
COPY --chown=node:node services/ai-vaidya services/ai-vaidya
WORKDIR /repo/services/ai-vaidya
USER node
EXPOSE 8010
CMD ["node", "server.js"]
