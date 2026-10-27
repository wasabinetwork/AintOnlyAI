FROM node:22-alpine

RUN corepack enable

WORKDIR /app

# Install deps first (better layer caching)
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm install --frozen-lockfile

EXPOSE 8787

CMD ["pnpm", "--filter", "@aintonlyai/api", "start"]
