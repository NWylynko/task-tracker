# syntax=docker/dockerfile:1.7
# Production image: Next.js standalone server plus the migration runner.
#   docker build -t task-tracker .
#   docker run --env-file .env -p 3000:3000 task-tracker            # app
#   docker run --env-file .env task-tracker node migrate.mjs        # migrations
ARG NODE_VERSION=24.18.0

FROM node:${NODE_VERSION}-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The commit being built, reported by /healthz and Settings (CI passes it).
ARG GIT_SHA=""
RUN pnpm build && pnpm build:migrate

FROM node:${NODE_VERSION}-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    MIGRATIONS_DIR=/app/drizzle
# In ms, and longer than the proxy in front keeps an idle connection (cloudflared:
# 90 s), so that the proxy closes it. If the server does, just as a request is
# sent on it, that request is lost (TT-83).
ENV KEEP_ALIVE_TIMEOUT=100000
# Application files stay root-owned and read-only to the runtime user.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
COPY --from=build /app/dist/migrate.mjs ./migrate.mjs
COPY --from=build /app/drizzle ./drizzle
# Next.js writes its runtime cache here; mount an emptyDir in Kubernetes.
RUN mkdir -p .next/cache && chown node:node .next/cache
USER node
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
