# AGENTS.md

Guidance for AI coding agents working on **AintOnlyAI**.

## Project Overview

**AintOnlyAI** is an agent-native research platform and knowledge graph that documents the companies, research labs, technologies, infrastructure, institutions, and people enabling the AI era.

Key philosophy: *"Do not ask whether a company is an AI company. Ask whether the AI era would be materially harder without it."*

Every entry is an **entity** connected via typed **relationships** and supported by verifiable **claims** backed by first-class **sources** (with content hashing, reliability scoring, and stance validation).

### Architecture & Monorepo Structure

Pnpm monorepo consisting of:
- `packages/shared` (`@aintonlyai/shared`): Source of truth for data models, TypeScript types, and controlled vocabularies (`ENTITY_TYPES`, `PREDICATES`, `SOURCE_TYPES`, `EVENT_TYPES`, `TAXONOMY`, `TIER_PLANS`, etc.).
- `apps/api` (`@aintonlyai/api`): Node.js + Hono API backed by PostgreSQL and Drizzle ORM. Handles authentication, agent ingestion/orchestration pipelines, graph search, and billing.
- `apps/web` (`@aintonlyai/web`): SvelteKit frontend (Svelte 4 + Vite) deploying to Cloudflare Pages via `@sveltejs/adapter-cloudflare`. Features the public directory, `/search`, `/metrics`, and the edge-gated `/admin` curation console.
- `docs/`: Comprehensive technical specs and architecture documentation (`ARCHITECTURE.md`, `API.md`, `DEPLOYMENT.md`, `ENV.md`, `CHAIN.md`, `COSTS.md`, `BRAND.md`).

---

## Core Principles & System Invariants

1. **Agent Pipeline Invariant**:
   - **Agents propose; evidence supports; validation decides; the database publishes.**
   - Agent pipelines (`Discovery` → `Research` → `Extraction` → `Verification`) stage updates as pending **Proposals** (and `agent_runs`).
   - No agent or external path writes directly to canonical graph tables (`entities`, `relationships`, `claims`, `sources`).
   - Data is committed to the graph only upon review/materialize in `/admin` (or via narrow, strictly gated Tier-A auto-publish).
2. **Schema & Taxonomy Authority**:
   - Always reference and extend vocabularies in `@aintonlyai/shared`.
   - Never hardcode entity types, predicates, or taxonomy lists in agent prompts or frontend templates.
3. **API-First Architecture**:
   - The web app is a view over `/api/v1`. Machine-readable endpoints (`/{type}/:slug.json` and `/{type}/:slug/ld.json`) mirror public entity pages.
4. **Non-Destructive Operations**:
   - Merging repoints historical references; entity deletions are tombstones (`status = 'deleted'`).

---

## Development Commands

Run all commands from the repository root using `pnpm`:

### Setup & Database
```bash
pnpm install
docker compose up -d                      # Start local PostgreSQL on :5432
cp .env.example apps/api/.env             # Configure API environment
cp .env.example apps/web/.env             # Configure Web environment
pnpm --filter @aintonlyai/api db:push     # Apply Drizzle schema to DB
pnpm --filter @aintonlyai/api seed        # Seed initial dataset
```

### Local Servers
```bash
pnpm dev                                  # Run both API and Web concurrently
pnpm --filter @aintonlyai/api dev         # Run API only (http://localhost:8787 via tsx watch)
pnpm --filter @aintonlyai/web dev         # Run Web only (http://localhost:5173 via vite)
```

### Database Management (API)
```bash
pnpm --filter @aintonlyai/api db:generate # Generate Drizzle migration files
pnpm --filter @aintonlyai/api db:push     # Push schema changes directly
pnpm --filter @aintonlyai/api db:migrate  # Run migration files
```

### Verification & Quality Gate
```bash
pnpm verify                               # Run full quality gate (lint + typecheck + build)
pnpm lint                                 # Run ESLint across monorepo
pnpm typecheck                            # Run TypeScript typechecks across api and web
pnpm build                                # Build api and web packages
```

> **Note**: Automated unit/integration tests (`*.test.ts`) are not currently present in the repository. The canonical quality gate is `pnpm verify`. Always ensure `pnpm verify` passes cleanly before committing.

---

## Code & Implementation Conventions

- **TypeScript**: Strict mode enabled. While `@typescript-eslint/no-explicit-any` is configured as a warning to accommodate Hono/Drizzle dynamics, avoid introducing unnecessary `any`s.
- **Environment & Config**:
  - API configuration is driven by environment variables (see `docs/ENV.md`).
  - LLM client (`apps/api/src/lib/llm.ts`) is provider-agnostic (OpenAI-compatible) with fallback/failover support.
  - SvelteKit frontend consumes the API URL dynamically via `$env/dynamic/public` (`PUBLIC_API_BASE`).
- **Database Schema**: Entity primary keys are slugs (`id`), matching public URL routes. Columns storing enum-like values use `text` with validation enforced through `@aintonlyai/shared` schemas.
- **Git & PR Workflow**:
  - `main` is protected and deploys automatically on push/merge.
  - Work on feature branches and create PRs. CI runs `pnpm verify` on all branches.
