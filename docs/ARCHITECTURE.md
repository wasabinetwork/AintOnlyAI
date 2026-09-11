# Architecture

AintOnlyAI is a pnpm-workspace monorepo. Three packages share types through `@aintonlyai/shared`.

## Packages

### `packages/shared`
Source of truth for the data model. Exports `Entity`, `Relationship`, `Claim`, `Source`,
`Event`, `Proposal` types plus the controlled vocabularies used everywhere else:
`ENTITY_TYPES`, `PREDICATES`, `SOURCE_TYPES`, `EVENT_TYPES`, `MVP_CATEGORIES`.
Keeping these here means the API, web, and (future) agents all agree on the schema.

### `apps/api` — Hono + Drizzle + Postgres
A single Hono app mounted under `/api/v1`:

```
src/
  index.ts            # app wiring, /api/v1 router
  db/schema.ts        # 11 Drizzle tables
  db/index.ts         # drizzle() client (DATABASE_URL)
  lib/
    auth.ts           # master gate (ADMIN_API_KEY) + tiered agent keys/roles/rate limits
    serialize.ts      # entity -> JSON / JSON-LD
    r2.ts             # media upload (graceful 501 if unconfigured)
    events.ts         # change-event emitter
    llm.ts            # OpenAI-compatible chat client (provider-agnostic)
    search.ts         # Tavily / Exa web search
    agents.ts         # Discovery + Research + Extraction stages
    verify.ts         # Standalone Verification (advisory verdicts, never publishes)
  routes/
    entities.ts       # list / type / get / relationships / graph
    browse.ts         # search, categories, relationships, claims, sources
    ingestion.ts      # stub ingestion -> proposal
    proposals.ts      # list / approve / approve-selected (materialize) / reject
    agents.ts         # /agents/research, /discover, /monitor, /announcements/scan, /status
    keys.ts           # agent key issuance / listing / revocation (admin-only)
    webhooks.ts       # inbound webhooks
    media.ts          # media upload
```

**Schema (11 tables):** `entities`, `sources`, `claims`, `relationships`, `events`,
`change_events`, `agent_runs`, `api_keys`, `proposals`, `webhook_subscriptions`,
`metric_snapshots`.
Entity `id` is the slug, so URLs stay clean (`/company/nvidia`).

> Note: entity/relationship/predicate columns use `text` (not Postgres enums) because the
> Drizzle `pgEnum` emit was unreliable in the pinned toolchain; values are enforced in
> application code via the `@aintonlyai/shared` unions.

### `apps/web` — SvelteKit → Cloudflare Pages
SSR pages plus machine-readable siblings:
- `/` homepage (graph overview + featured entities)
- `/search` entity explorer
- `/company/:slug` human page (renders relationships, claims, sources)
- `/company/:slug.json` raw entity JSON
- `/company/:slug/ld.json` JSON-LD (currently always typed `Organization`)
- `/admin` review console (protected by `ADMIN_API_KEY`, server-side)

Build output is `.svelte-kit/cloudflare`, deployed to the Cloudflare Pages project
`aintonlyai-web`.

## Data flow

```
Agent (LLM + web search)
   │  POST /api/v1/agents/research
   ▼
creates → proposals (status=pending) + agent_runs
   │  reviewed in /admin
   ▼
approve → materialize() → entities / relationships / claims / sources in Postgres
   │
   ▼
served by API + rendered by web (incl. .json / ld.json)
```

## Infrastructure

| Concern    | Where |
|-----------|-------|
| API + Postgres | Coolify (project **GAMA**) on VPS `167.88.45.47` (`cerberus.gama.works`) |
| Web        | Cloudflare Pages project `aintonlyai-web` |
| Media      | Cloudflare R2 bucket `aintonlyai-media` |
| DNS        | `aintonlyai.world` + `www` → Pages; `api.aintonlyai.world` → VPS (grey-cloud) |
| Git        | `https://git.gama.works/wasabi/AintOnlyAI` (Coolify git-pull deploy) |
