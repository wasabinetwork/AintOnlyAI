# Architecture

AintOnlyAI is a pnpm-workspace monorepo. Three packages share types through `@aintonlyai/shared`.

## Packages

### `packages/shared`
Source of truth for the data model. Exports `Entity`, `Relationship`, `Claim`, `Source`,
`Event`, `Proposal` types plus the controlled vocabularies used everywhere else:
`ENTITY_TYPES`, `PREDICATES`, `SOURCE_TYPES`, `EVENT_TYPES`, `TAXONOMY` (+
`TAXONOMY_CATEGORIES`, `CATEGORY_ALIASES`, `canonicalCategories`,
`canonicalSubcategories`, `isEntityType`). The taxonomy is data, not prose:
top-level categories carry labels, sub-area vocab, and open-vocabulary flags;
`optics` displays as "Optical Infrastructure". Keeping these here means the
API, web, and agents all agree on the schema — prompt allowlists are generated
from these consts, never hardcoded.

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
    verify.ts         # Standalone Verification (advisory verdicts + narrow Tier-A auto-publish)
    announce.ts       # Announcement ingress (news scan → NER → proposals)
    summarize.ts      # Entity summary generator (What-They-Do / Why-It-Matters)
  routes/
    entities.ts       # list / type / get / relationships / graph
    browse.ts         # search, categories, relationships, claims, sources, queues, metrics, history
    ingestion.ts      # stub ingestion -> proposal
    proposals.ts      # list / approve / approve-selected (materialize) / reject
    agents.ts         # /agents/research, /discover, /monitor, /announcements/scan, /summarize, /status
    keys.ts           # agent key issuance / listing / revocation (admin-only)
    webhooks.ts       # inbound webhooks
    media.ts          # media upload
```

**Schema (12 tables):** `entities`, `sources`, `claims`, `relationships`, `events`,
`change_events`, `agent_runs`, `agent_jobs`, `api_keys`, `proposals`, `webhook_subscriptions`,
`metric_snapshots`.
Entity `id` is the slug, so URLs stay clean (`/company/nvidia`).

> Spec deviations, documented deliberately: there is no `users` table —
> identity is tiered API keys (`api_keys`) plus Cloudflare Access emails for
> humans. There is no `ingestion_jobs` table — ingestion submits proposals
> (the holding area) and every attempt writes an `agent_runs` row
> (`ingestion_submit`, failed on 400s), so jobs are proposals + runs.
Relationships carry `agent_id` + evidence + validity and are addressable
(`GET /browse/relationships/:id`); claims and sources likewise
(`/browse/claims/:id`, `/browse/sources/:id` with citing items). Sources store
`content_hash` + per-type reliability; claim↔source stances and claim↔claim
contradictions live on the proposal verification payload.

> Note: entity/relationship/predicate columns use `text` (not Postgres enums) because the
> Drizzle `pgEnum` emit was unreliable in the pinned toolchain; values are enforced in
> application code via the `@aintonlyai/shared` unions.

### `apps/web` — SvelteKit → Cloudflare Pages
SSR pages plus machine-readable siblings:
- `/` homepage (hero, search, stack grid, recent/connected/growth/research/discovered)
- `/search` entity explorer (query, category filter, or full browse)
- `/directory` category index + full entity listing
- `/metrics` knowledge-quality dashboard (North Star v2 + trend)
- `/{type}/:slug` human page (renders relationships, claims, sources, generated summaries, ecosystem map)
- `/{type}/:slug.json` raw entity JSON (legacy `/company/*` 301s to canonical)
- `/{type}/:slug/ld.json` JSON-LD with per-type `@type` mapping
- `/sitemap.xml` + `/robots.txt` (all canonical entity URLs)
- `/admin` review console (edge-gated by Cloudflare Access; server calls use `ADMIN_API_KEY`)
- `/admin/proposals/[id]` per-proposal curation (selective approve, stub-risk review)

Build output is `.svelte-kit/cloudflare`, deployed to the Cloudflare Pages project
`aintonlyai-web`.

## Data flow

```
Agent (LLM + web search)
   │  POST /api/v1/agents/research (or nightly monitor / weekly announcement scan)
   ▼
creates → proposals (status=pending) + agent_runs
   │  verification runs in background (verdict + tier, never publishes —
   │  except narrow Tier-A auto-publish for verified multi-source announcements)
   │  reviewed in /admin (selective approve / reject / revert)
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
| Admin gate | Cloudflare Zero Trust Access app on `…/admin` (allowlisted emails, OTP login) |
| Schedules  | Gitea Actions: nightly monitor (`monitor.yml`), weekly announcements (`announcements.yml`) |
| Media      | Cloudflare R2 bucket `aintonlyai-media` |
| DNS        | `aintonlyai.world` + `www` → Pages; `api.aintonlyai.world` → VPS (grey-cloud) |
| Git        | `https://git.gama.works/wasabi/AintOnlyAI` (Coolify git-pull deploy) |
