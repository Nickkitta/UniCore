# Image of the server. The build context is the repository root, since the server needs
# packages/shared and the single package-lock.json:
#
#   docker build -f apps/api/Dockerfile -t unicore-api .
#
# Local run with Postgres: apps/api/docker-compose.yml. Production: task 8.4.

# Node 22.18+ strips types from packages/shared/*.ts without a flag.
FROM node:24-slim AS base
WORKDIR /app
# Every workspace manifest, or npm ci finds the lock file out of sync with package.json.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/mobile/package.json apps/mobile/
COPY packages/shared/package.json packages/shared/

FROM base AS build
RUN npm ci -w apps/api --no-audit --no-fund
COPY packages/shared/src packages/shared/src
COPY apps/api apps/api
RUN npm -w apps/api run build

FROM base AS runtime
ENV NODE_ENV=production
# Only the server's runtime dependencies; @unicore/shared stays a symlink to packages/shared:
# Node does not strip types from files inside node_modules.
RUN npm ci -w apps/api --omit=dev --no-audit --no-fund && npm cache clean --force
COPY packages/shared/src packages/shared/src
COPY --from=build /app/apps/api/dist apps/api/dist
# Migrations are applied at startup; the server looks for them next to dist.
COPY apps/api/drizzle apps/api/drizzle
# The seed sets, next to dist too: `docker compose exec api node dist/cli/seed.js`.
COPY apps/api/seed apps/api/seed

WORKDIR /app/apps/api
# PGlite folder when DATABASE_URL is not set (the compose file uses Postgres instead) and the
# photos (PHOTOS_DIR). An empty named volume mounted on .local/photos copies the folder with
# its owner, so the server can write there as node.
RUN mkdir -p .local/photos && chown -R node:node .local
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
