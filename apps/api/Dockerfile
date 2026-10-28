FROM node:22-alpine AS build

RUN corepack enable

WORKDIR /app

# Install deps first (better layer caching)
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile --filter @aintonlyai/api...

COPY . .
RUN pnpm --filter @aintonlyai/api build

FROM node:22-alpine AS runtime

RUN corepack enable

WORKDIR /app

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --prod --frozen-lockfile --filter @aintonlyai/api...
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/pnpm /usr/local/bin/pnpx \
    /root/.cache/node/corepack

COPY packages/shared/ packages/shared/
COPY --from=build /app/apps/api/dist apps/api/dist

WORKDIR /app/apps/api

ENV NODE_ENV=production

EXPOSE 8787

USER node

CMD ["node", "dist/index.js"]
