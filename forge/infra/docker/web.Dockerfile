# The operations console as a Next.js standalone server.
# FORGE_API_URL is fixed at build time: Next compiles rewrites into the server bundle.
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1
RUN corepack enable pnpm
WORKDIR /forge
COPY . .
# Optional: --secret id=extra_ca,src=<bundle.pem> for builds behind a TLS-intercepting proxy.
RUN --mount=type=secret,id=extra_ca --mount=type=cache,id=pnpm,target=/pnpm/store \
  if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi \
  && pnpm install --frozen-lockfile --filter "@forge/web..."
ARG FORGE_API_URL=http://api:4000
ENV FORGE_API_URL=$FORGE_API_URL
RUN pnpm --filter @forge/web exec next build

FROM node:22-bookworm-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /forge/apps/web/.next/standalone ./
COPY --from=build /forge/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
