# Image every sandbox command runs in. Add the toolchains your projects need (Go, Python, browsers)
# in a derived image and set it per project; keep it free of credentials.
FROM node:22-bookworm-slim
RUN corepack enable pnpm >/dev/null 2>&1 || true
USER 1000:1000
WORKDIR /workspace
