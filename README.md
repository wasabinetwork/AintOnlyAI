# AintOnlyAI

**The AI Era Directory** — a continuously evolving, agent-native research platform that
documents the companies, projects, research labs, technologies, infrastructure,
institutions, and people that make modern artificial intelligence possible.

AintOnlyAI treats the AI stack as a **knowledge graph**: every entry is an *entity*
(company, research lab, dataset, data center, semiconductor, fund, …) connected to others
through typed *relationships* (supplies, depends on, operates, invests in, …) that are
themselves addressable records with provenance (agent, evidence, validity window).
Every *claim* is backed by first-class *sources* (content hash + reliability score),
the verify judge records support/refute stances and contradictions, and confidence
scores track the full Claim → Evidence → Confidence → History chain. The graph is **machine-first** — every
page ships a JSON (`/{type}/:slug.json`) and JSON-LD (`/{type}/:slug/ld.json`) view so
agents can read it directly. Quality is tracked live on the [`/metrics`](https://aintonlyai.world/metrics)
dashboard (North Star v2); the full dataset dumps nightly to R2 (`/export`).

## Pricing

The public directory is free forever (600 req/h per IP, no key).
Intelligence is paid — monthly or annual (2 months free):

| Plan | Monthly | Annual | Budget |
|------|---------|--------|--------|
| Developer (keyed) | $9 | $90 | 1k req/h + usage history + saved analyses |
| Research | $29 | $290 | 10k req/h + evidence + CSV + alerts · 7-day money-back |
| Agent | $49 | $490 | 100k req/h + NL reasoning + webhooks + feeds · 7-day money-back |
| Enterprise | $199 | $1,990 | 1M req/h + private org scope + SLA |

Pay-per-call via x402 (no account): `/agents/ask` $0.10, `/agents/forecast`
$0.20 in USDC on Base. AintOnlyAI token holders get 10/25/50% off
(Bronze/Silver/Gold). New users can request a free 7-day Developer trial key
on the [`/pricing`](https://aintonlyai.world/pricing) page.

## Stack

| Layer      | Technology |
|------------|-----------|
| API        | Node + [Hono](https://hono.dev) + [Drizzle ORM](https://orm.drizzle.team) + PostgreSQL |
| Web        | [SvelteKit](https://kit.svelte.dev) → Cloudflare Pages (`@sveltejs/adapter-cloudflare`) |
| Media      | Cloudflare R2 |
| Hosting    | Coolify on a VPS (project **GAMA**) for the API + Postgres |
| Agents     | OpenAI-compatible LLM client (provider-agnostic) + Tavily/Exa web search |

## Repository layout

```
packages/shared      # Shared TypeScript types & enums (@aintonlyai/shared)
apps/api            # Hono API (Dockerfile, deploys to Coolify)
apps/web            # SvelteKit site (deploys to Cloudflare Pages)
docs/               # Architecture, deployment, env, API, agents
docker-compose.yml  # Local Postgres for development
```

## Quick start (local)

```bash
pnpm install
docker compose up -d            # Postgres on :5432 (see docker-compose.yml).
                                # Compose provides Postgres only by design — the
                                # API itself runs via pnpm dev below.
cp .env.example apps/api/.env   # copy the ROOT .env.example into both apps
cp .env.example apps/web/.env   # then fill DATABASE_URL + secrets in each
cd apps/api && pnpm db:push && pnpm seed
pnpm --filter @aintonlyai/api dev      # http://localhost:8787
pnpm --filter @aintonlyai/web dev      # http://localhost:5173
```

Before opening a PR, run the quality gate locally:

```bash
pnpm verify        # lint + typecheck + build (identical to CI)
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Environment variables](docs/ENV.md)
- [API reference](docs/API.md)
- [Agents & admin console](docs/AGENTS.md)
- [Chain trace](docs/CHAIN.md)
- [Unit economics](docs/COSTS.md)
- [Brand system](docs/BRAND.md)

## Development & CI

- `main` is the production branch and is **branch-protected**: direct pushes are
  blocked (the project owner may bypass). All code changes go through a pull
  request.
- On every PR/push, Gitea Actions runs `.gitea/workflows/ci.yml`: a `check` job
  (lint + typecheck + build) and, only on `main`, a `deploy` job that ships the
  web app to **Cloudflare Pages** and the API to **Coolify**.
- Merges into `main` are blocked until `check` is green (required status check;
  the project owner keeps a direct-push bypass for emergencies).
- Run `pnpm verify` locally to reproduce the CI gate before pushing.

## Contributing

There are two ways to contribute:

1. **Content (anyone, no account):** research a company/lab/technology and have
   it reviewed into the knowledge graph via the `/admin` console or the agent API
   (`POST /api/v1/agents/research` → review proposals with selective approve).
   Track data quality on the [`/metrics`](https://aintonlyai.world/metrics)
   dashboard. See
   [CONTRIBUTING.md](CONTRIBUTING.md#1-contributing-content-anyone--no-account-needed).
2. **Code (maintainers):** open a PR against `main`; the CI `check` must pass,
   then merge to deploy. See
   [CONTRIBUTING.md](CONTRIBUTING.md#2-contributing-code-maintainers-with-repo-access).
