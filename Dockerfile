# TeamDesk Workspace — Unified Single-Container Production Image (Web SPA + API + Realtime WS)
# Optimized for Render Free Tier (512 MB RAM, non-root UID 1000) + external Neon PostgreSQL.

# ---------------------------------------------------------------------------
# Stage 1: Install full workspace dependencies for TypeScript & Vite builds
# ---------------------------------------------------------------------------
FROM node:22-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/mcp/package.json ./packages/mcp/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN npm ci --workspace=@teamdesk/shared --workspace=@teamdesk/api --workspace=@teamdesk/web --include-workspace-root --no-audit --no-fund \
    && npm cache clean --force

# ---------------------------------------------------------------------------
# Stage 2: Compile @teamdesk/shared, @teamdesk/api, and @teamdesk/web SPA
# ---------------------------------------------------------------------------
FROM deps AS builder
WORKDIR /app

ARG VITE_API_URL=""
ARG VITE_WS_URL=""
ARG VITE_ENABLE_DEMO_ACCOUNTS="false"

ENV VITE_API_URL=${VITE_API_URL}
ENV VITE_WS_URL=${VITE_WS_URL}
ENV VITE_ENABLE_DEMO_ACCOUNTS=${VITE_ENABLE_DEMO_ACCOUNTS}

COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/web ./apps/web

RUN npm run build -w packages/shared \
    && npm run build -w apps/api \
    && npm run build -w apps/web

# ---------------------------------------------------------------------------
# Stage 3: Minimal hardened production runtime (non-root user `node`)
# Serves React 19 SPA, REST API (/api/v1/*), and Native WebSocket (/ws) on 1 origin.
# ---------------------------------------------------------------------------
FROM node:22-alpine AS runner
WORKDIR /app

LABEL org.opencontainers.image.title="TeamDesk Workspace" \
      org.opencontainers.image.description="Collaborative Internal Workspace, Hierarchical Docs & Kanban Platform with Realtime WebSocket and Agent Push API" \
      org.opencontainers.image.source="https://github.com"

ENV NODE_ENV=production
ENV PORT=10000
ENV STATIC_WEB_DIR=/app/apps/web/dist
ENV AUTO_MIGRATE=true
ENV TRUST_PROXY=true
ENV COOKIE_SECURE=true
ENV ENABLE_OPENAPI=false
ENV DB_POOL_MAX=10
ENV LOG_LEVEL=info

RUN chown node:node /app
USER node

COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node packages/shared/package.json ./packages/shared/package.json
COPY --chown=node:node packages/mcp/package.json ./packages/mcp/package.json
COPY --chown=node:node apps/api/package.json ./apps/api/package.json
COPY --chown=node:node apps/web/package.json ./apps/web/package.json

RUN npm ci --omit=dev --workspace=@teamdesk/shared --workspace=@teamdesk/api --include-workspace-root --no-audit --no-fund \
    && npm cache clean --force \
    && rm -rf apps/web packages/mcp

COPY --from=builder --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --chown=node:node apps/api/drizzle ./apps/api/drizzle
COPY --from=builder --chown=node:node /app/apps/web/dist ./apps/web/dist

EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.API_PORT || process.env.PORT || 10000) + '/health').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"]

CMD ["node", "apps/api/dist/server.js"]
