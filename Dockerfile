# Multi-stage self-hosted build for Wyckoff Trading Agent (US Stocks & Crypto · Gemini & Meta Muse · TradingView)
FROM node:22-bookworm-slim AS web-builder
WORKDIR /app/web
RUN corepack enable
COPY web/package.json web/pnpm-workspace.yaml web/pnpm-lock.yaml ./
COPY web/packages/shared/package.json packages/shared/
COPY web/apps/web/package.json apps/web/
COPY web/apps/api/package.json apps/api/
RUN CI=true pnpm install --frozen-lockfile
COPY web/ ./
COPY data/market_universes/ /app/data/market_universes/
ENV VITE_SELFHOST=true
RUN pnpm --filter @wyckoff/web build && pnpm --filter @wyckoff/api run build:selfhost

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=web-builder /app/web/apps/web/dist /app/web/apps/web/dist
COPY --from=web-builder /app/web/apps/api/dist/selfhost.mjs /app/web/apps/api/dist/selfhost.mjs
COPY pyproject.toml ./
COPY agents/ ./agents/
COPY cli/ ./cli/
COPY core/ ./core/
COPY integrations/ ./integrations/
COPY tools/ ./tools/
COPY utils/ ./utils/
COPY mcp_server.py ./
RUN mkdir -p /app/data/selfhost

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV SELFHOST_MODE=true
ENV SELFHOST_DATA_DIR=/app/data/selfhost
ENV WEB_DIST_DIR=/app/web/apps/web/dist

EXPOSE 8787
CMD ["node", "/app/web/apps/api/dist/selfhost.mjs"]
