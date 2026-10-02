# syntax=docker/dockerfile:1
# Build from the repository root:  docker build -f backend/Dockerfile .
FROM node:24-bookworm-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /repo

# Workspace manifests only, so dependency layers cache across source changes.
FROM base AS deps
COPY package.json package-lock.json tsconfig.base.json ./
COPY backend/package.json backend/package.json
COPY MediVault-main/package.json MediVault-main/package.json
RUN npm ci --workspace backend --ignore-scripts --no-audit --no-fund

FROM deps AS dev
COPY backend backend
RUN npx --workspace backend prisma generate
WORKDIR /repo/backend
# The schema is bind-mounted in dev; regenerate the client so it always matches.
CMD ["sh", "-c", "npx prisma generate && npm run dev"]

FROM deps AS build
COPY backend backend
RUN npx --workspace backend prisma generate \
 && npm prune --workspace backend --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS prod
ENV NODE_ENV=production
COPY --from=build --chown=node:node /repo/node_modules /repo/node_modules
COPY --from=build --chown=node:node /repo/backend /repo/backend
WORKDIR /repo/backend
USER node
EXPOSE 3002
# Migrations are applied by the deploy pipeline (`prisma migrate deploy`), not at boot.
CMD ["node", "server.js"]
