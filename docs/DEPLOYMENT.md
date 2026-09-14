# Deployment

## Prerequisites
- A Cloudflare account with the `aintonlyai.world` zone.
- A VPS running Coolify (project **GAMA**).
- Git remote `https://git.gama.works/wasabi/AintOnlyAI` (Coolify pulls from it).
- `wrangler` authenticated locally (`wrangler whoami` works).

## 1. API + Postgres on Coolify (project GAMA)

Created via the Coolify API under project `jjj4malkc5ld0tkijc1gbcqt`, production
environment `wzn55cudyqgeligza45h9lv4`, server `nggk04040gc8sgwooos80w08`.

- **Application** (`gn691ajagal2yfbzh5taks3j`): built from git with `build_pack=dockerfile`,
  `dockerfile_location=/apps/api/Dockerfile`, `ports_exposes=8787`,
  domain `https://api.aintonlyai.world`.
- **Postgres** (`zx2fugcutlgulmy1qspfikwe`): Postgres 16, exposed internally as
  `postgres://aintonlyai:<pw>@zx2fugcutlgulmy1qspfikwe:5432/aintonlyai`.

Environment variables are set in the Coolify UI / API (`PATCH
/api/v1/applications/{uuid}/envs/bulk`). See [ENV.md](ENV.md).

After a new image is pushed: Coolify auto-pulls and redeploys. To force a rebuild:
`POST /api/v1/deploy { uuid, force: true, force_build: true }`.

### First-time DB setup (one-off, inside the running container)
```bash
C=gn691ajagal2yfbzh5taks3j-<suffix>
docker exec -w /app $C pnpm --filter @aintonlyai/api exec \
  drizzle-kit push --config drizzle.config.ts --force
docker exec -w /app $C pnpm --filter @aintonlyai/api exec tsx src/seed/seed.ts
```

### Postgres extensions (superuser, one-off)
Full-text (`pg_trgm`) and semantic search (`vector`/pgvector) need the
extensions installed — the app attempts `CREATE EXTENSION IF NOT EXISTS` on
boot but managed instances may refuse without superuser. If refused, search
degrades gracefully (ILIKE recall, heuristic ranking, no semantic blend).
```bash
docker exec <postgres-container> psql -U postgres -d aintonlyai \
  -c "CREATE EXTENSION IF NOT EXISTS pg_trgm; CREATE EXTENSION IF NOT EXISTS vector;"
```
Then trigger the column ensure (`GET /browse/metrics`) and backfill
vectors (`POST /browse/embeddings/backfill?limit=100`).

> Durability note: if `vector` came from `apt-get install` inside the
> container, a container **recreation** (image rebuild, host migration) wipes
> it — the app degrades gracefully (hybrid-FTS, 501 on backfill) but
> semantic recall stops until the package + extension are re-created. The
> durable fix is a custom Postgres image with pgvector baked in
> (`pgvector/pgvector:pg16`); until then, re-run the install after any
> recreation and verify with
> `SELECT extname FROM pg_extension;`.

### Migrations (baseline committed, guarded ensure as fallback)
`apps/api/src/db/migrations/` holds the generated baseline
(`0000_lush_cannonball.sql`, 12 tables). Fresh databases: `pnpm --filter
@aintonlyai/api db:migrate`. Production keeps `push --force` plus the runtime
`ensureSchemaColumns()` fallback (guarded `IF NOT EXISTS`), so deploys never
block on migration state. New schema changes: `db:generate`, commit the new
migration file, and mirror hot-path objects in `ensureSchemaColumns`.

### Backup
R2 holds two objects: `graph.jsonl` (entities/relationships/claims/sources —
the open dataset) and `ops.jsonl` (proposals/agent_runs/agent_jobs/events/
change_events/metric_snapshots/webhook_subscriptions — operations + history).
Nightly `/export/dump` writes both. Restore = replay objects oldest-first
(graph before ops). The 4-table `?format=` dump stays as the public dataset
export. Coolify volume snapshots are the disaster-recovery backstop (not
currently scheduled — see Coolify docs).

## 2. Web on Cloudflare Pages

Project `aintonlyai-web` (output `.svelte-kit/cloudflare`). Deploy with the locally
authenticated wrangler:

```bash
pnpm --filter @aintonlyai/web build
npx wrangler pages deploy apps/web/.svelte-kit/cloudflare \
  --project-name aintonlyai-web --commit-dirty=true
```

Set the Pages environment variable `PUBLIC_API_BASE=https://api.aintonlyai.world`
(and `ADMIN_API_KEY` for the /admin console) in the Pages dashboard.

## 3. DNS (Cloudflare)

| Record | Target | Proxy |
|--------|--------|-------|
| `aintonlyai.world` (CNAME) | `aintonlyai-web.pages.dev` | orange |
| `www.aintonlyai.world` (CNAME) | `aintonlyai-web.pages.dev` | orange |
| `api.aintonlyai.world` (A) | `167.88.45.47` | grey (origin TLS via Coolify/Let's Encrypt) |

## 4. Agents / LLM

Set `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL*`, and `TAVILY_API_KEY` (or
`EXA_API_KEY`) in the Coolify app environment, then redeploy. See
[AGENTS.md](AGENTS.md).

## 5. CI/CD + branch protection (Gitea Actions)

- `.gitea/workflows/ci.yml`: `check` (lint/typecheck/build) on every PR/push;
  `deploy` (Pages + Coolify) only on `main`.
- `.gitea/workflows/monitor.yml`: nightly 02:00 UTC monitor run (limit 4).
- `.gitea/workflows/announcements.yml`: weekly Monday 03:00 UTC announcement scan.
- `main` is branch-protected: direct pushes blocked except `wasabi` (bypass);
  merges require green `CI / check (pull_request)` (required status check).

## 6. Gitea secrets (repo Settings → Secrets)

| Secret | Purpose |
|--------|---------|
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` | Pages deploy from CI. |
| `COOLIFY_TOKEN` | API redeploy from CI (`COOLIFY_BASE` is a repo variable). |
| `ADMIN_API_KEY` | Nightly/weekly schedules authenticate to the API. |

## 7. Admin gate (Cloudflare Zero Trust)

Self-hosted Access apps on `aintonlyai.world/admin` and `www.aintonlyai.world/admin`
(session 24h, allowlisted emails, one-time-PIN login). The rest of the site stays
public. Mutations behind `/admin` additionally require `ADMIN_API_KEY` server-side.

## 8. Billing go-live (sandbox → production)

Amounts are computed server-side from `TIER_PLANS`, so price changes need no
dashboard rebuild — but credentials differ per mode:

1. Stripe: replace `STRIPE_SECRET_KEY` with `sk_live_*` **and** create a
   live-mode webhook endpoint (same URL, `checkout.session.completed`) —
   use its new secret for `STRIPE_WEBHOOK_SECRET` (test secrets fail live
   signatures).
2. PayPal: replace `PAYPAL_CLIENT_ID`/`PAYPAL_SECRET` with the live pair and
   unset `PAYPAL_API` (code defaults to the live API).
3. Redeploy the API (env is baked at container creation), then verify with
   one real purchase and refund it from the dashboard.

## Useful commands
```bash
pnpm --filter @aintonlyai/api dev      # local API on :8787
pnpm --filter @aintonlyai/web dev      # local web on :5173
pnpm --filter @aintonlyai/api db:push  # migrate
pnpm --filter @aintonlyai/api seed     # seed baseline entities (50 in seed.ts)
```
