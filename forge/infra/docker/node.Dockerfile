# Control plane, worker and sandbox controller from one build. Pick a service with --target.
#   docker build -f infra/docker/node.Dockerfile --target api .
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable pnpm
WORKDIR /forge

FROM base AS build
COPY . .
# Optional: --secret id=extra_ca,src=<bundle.pem> for builds behind a TLS-intercepting proxy.
RUN --mount=type=secret,id=extra_ca --mount=type=cache,id=pnpm,target=/pnpm/store \
  if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi \
  && pnpm install --frozen-lockfile
RUN pnpm exec tsc -b

# Production dependencies only, per service.
FROM build AS api-deps
RUN --mount=type=secret,id=extra_ca --mount=type=cache,id=pnpm,target=/pnpm/store \
  if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; rm -rf node_modules apps/*/node_modules packages/*/node_modules \
  && pnpm install --frozen-lockfile --prod --filter "@forge/api..."
FROM build AS worker-deps
RUN --mount=type=secret,id=extra_ca --mount=type=cache,id=pnpm,target=/pnpm/store \
  if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; rm -rf node_modules apps/*/node_modules packages/*/node_modules \
  && pnpm install --frozen-lockfile --prod --filter "@forge/worker..."
FROM build AS sandbox-deps
RUN --mount=type=secret,id=extra_ca --mount=type=cache,id=pnpm,target=/pnpm/store \
  if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; rm -rf node_modules apps/*/node_modules packages/*/node_modules \
  && pnpm install --frozen-lockfile --prod --filter "@forge/sandbox-controller..."

FROM node:22-bookworm-slim AS api
ENV NODE_ENV=production
# git: bootstrap can create the demo repository (FORGE_DEMO_REPO_DIR).
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /forge
COPY --from=api-deps /forge /forge
USER node
EXPOSE 4000
CMD ["node", "apps/api/dist/main.js"]

FROM node:22-bookworm-slim AS worker
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /forge
COPY --from=worker-deps /forge /forge
USER node
CMD ["node", "apps/worker/dist/main.js"]

# Runs as root because it drives the Docker socket; the containers it starts are non-root,
# read-only, capability-free and offline by default.
FROM node:22-bookworm-slim AS sandbox-controller
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=docker:27-cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /forge
COPY --from=sandbox-deps /forge /forge
EXPOSE 7070
CMD ["node", "apps/sandbox-controller/dist/main.js"]
