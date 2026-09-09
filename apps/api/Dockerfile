FROM node:20-alpine

RUN corepack enable

WORKDIR /app

# Install deps first (better layer caching)
COPY pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
RUN pnpm install --no-frozen-lockfile

COPY . .
RUN pnpm install --no-frozen-lockfile

EXPOSE 8787

CMD ["pnpm", "--filter", "@aintonlyai/api", "start"]
