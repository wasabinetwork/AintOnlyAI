# Agents & admin console

AintOnlyAI is **agent-native**: LLM agents research the AI stack, propose graph updates,
and a human reviews them in the admin console before anything goes live.

## Pipeline

```
Discovery ──▶ Research ──▶ Extraction ──▶ Verification
   │             │              │              │
   └─────────────┴──────────────┴──────────────┘
            produces a pending Proposal (+ agent_run)
```

- **Discovery** (`runDiscovery`): given a vertical (e.g. *optical infrastructure*),
  asks the LLM for specific companies/labs/projects in that layer — deliberately
  ones NOT typically thought of as AI companies (component suppliers, equipment
  makers, energy/fiber/cooling providers, fabs, data-center sites), per the seed
  philosophy (PRD §44). Grounded: live web search + typed-connector evidence
  feeds the prompt, candidates must carry `evidence_urls`, and results persist
  as a `vertical_discovery` proposal (candidates become stubs on approve;
  in-DB ones flagged). Runs are persisted (`discovery-agent` /
  `vertical_discovery`) with a returned `runId`. Canonical taxonomy is the
  extensible `TAXONOMY` map in `@aintonlyai/shared` (top-level categories with
  sub-area vocab; `emerging_technologies` is open-vocabulary; legacy values
  construction/logistics/cooling/materials stay valid but are never emitted
  for new rows). Prompt allowlists are generated from shared consts — never
  hardcode type/category lists in prompts.
- **Research** (`researchEntity`): runs a live web search (Tavily advanced
  depth + low-signal domain exclusions, per-topic `DOMAIN_HINTS` allowlists
  where the topic is known) plus an ownership-angled second pass
  (subsidiaries/acquisitions), feeds the results to the LLM, and produces a
  structured packet — entity description, typed relationships, and sourced
  claims.
- **Extraction** (`extractResearch`): audited stage mapping the packet into
  `entities` / `relationships` / `claims` / `sources`, keyed by slug, plus
  structural metrics — logged as `extraction-agent` / `packet_extraction`.
- **Verification** (`verifyProposal`, advisory by default): judges claims against
  EXTRACTED cited-page content (Tavily Extract, query-focused chunks; title+URL
  fallback), plus deterministic schema/duplicate checks. Runs automatically on every
  new proposal — source presence + publisher diversity, schema validity,
  graph-overlap check, and an LLM judge scoring each claim against its cited
  sources. The judge also emits **stance edges** (per claim↔source
  supports/refutes/unclear) and claim↔claim `contradicts` pairs, persisted on
  `payload.verification`; any contradiction forces `needs_review`. Emits
  `verified` / `needs_review` / `rejected` with per-check notes,
  sets the display tier (A/B/C) and a §22-lite proposal confidence (supported
  share × diversity × depth × source reliability × recency), marks
  supported claims `verified`, and logs `verification-agent` /
  `proposal_verification` (+ `verification.completed` event).
- **Materialize policy (reject-with-visibility):** unknown predicates are
  rejected with itemized reasons, never coerced (`DEVELOPED` aliases to
  `DEVELOPS`); stubs inherit payload-declared types, never default to
  `company`; sources dedup by normalized URL with `content_hash` + per-type
  reliability prior; `valid_from/to` stay NULL unless evidenced. Approve
  responses carry the `materialize` report.
- **Narrow Tier-A auto-publish** (PRD §46 step 15, scoped): a proposal publishes
  itself **iff** verification says `verified` **and** ≥2 independent publishers
  **and** it is announcement-sourced **and** the selection is closure-clean
  (no new stubs) **and** zero recorded contradictions. The receipt (`auto_publish.at/reason`) is stored on the
  proposal and shown in `/admin`; auto-published rows stay **revertible**
  (reject flips them back; graph data stays). Everything else still requires
  human approval — the §27 blanket auto-publish remains deliberately unbuilt.

## Provider-agnostic LLM client (`src/lib/llm.ts`)
Fully env-driven — no provider hardcoded:

- `OPENAI_BASE_URL` — any OpenAI-compatible endpoint.
- `OPENAI_API_KEY`
- `OPENAI_MODEL_*` — per-role models (`DISCOVERY`, `RESEARCH`, `EXTRACT`, `VERIFICATION`),
  falling back to `OPENAI_MODEL`.

Point it at OpenAI, OpenRouter, Together, a local vLLM, etc.

**Quota failover:** when `ORCA_*` / `BAI_*` are configured, 429/5xx/timeouts walk
each provider's models in order then move to the next provider (400/401/404 fail
fast). See [ENV.md](ENV.md#fallback-providers-quota-failover).

## Web search (`src/lib/search.ts`)
Uses **Tavily** if `TAVILY_API_KEY` is set, else **Exa** if `EXA_API_KEY` is set. Falls
back to model knowledge (empty results) when neither is configured.

## Source connectors (`src/lib/connectors/`)
Typed evidence fetchers that run alongside web search inside `researchEntity`
(bounded, parallel, soft-failing — a dead source never breaks research).
Pre-typed results flow through extraction with provenance intact.

| Connector | API (cost) | Source types produced |
|-----------|-----------|----------------------|
| `edgar` | SEC EDGAR full-text (free, keyless) | `sec_filing`, `financial_filing` |
| `github` | GitHub repos (free tier; `GITHUB_TOKEN` raises quota) | `github` |
| `arxiv` | arXiv API (free, keyless) | `academic_paper` |
| `openalex` | OpenAlex works (free, keyless) | `academic_paper` |
| `patents` | USPTO PatentsView (free tier) | `patent` |
| `stackexchange` | Stack Exchange API (free, keyless) | `dev_community` |
| `govinfo` | GovInfo + SAM.gov (free signup keys; skipped if unset) | `government_document`, `procurement_announcement` |

## Endpoints
- `POST /api/v1/agents/research { name }` → `202` with `proposalId`.
- `POST /api/v1/agents/discover { vertical }` → candidate list (+ `runId`).
- `POST /api/v1/agents/monitor { limit }` → researches the stalest entities
  (bounded, default 4, max 10); each result is a pending proposal.
- `POST /api/v1/agents/announcements/scan { limit, trigger }` → time-boxed
  news scan for fresh infrastructure announcements (bounded, default 3, max 5);
  `trigger` pins a monitoring kind (facility, funding, acquisition,
  partnership, product_launch, earnings, leadership, publication, regulatory —
  see `GET /agents/triggers`). Extended NER (company/facility/capacity/
  amount/counterparty/event), URL dedupe against canonical sources AND pending
  payloads, then the standard chain per item; announcement staged as a
  `news_article` source in the pending payload (never inserted directly).
  Weekly via `announcements.yml` with a rotating trigger.
- `POST /api/v1/agents/releases/scan { limit }` → GitHub release watch:
  unseen tags on tracked `github_repository` entities become pending
  `release_watch` proposals. Hourly via `triggers.yml`.
- `POST /api/v1/agents/enrich { slug }` → enrichment agent (tags, products,
  competitors, suppliers, technologies, geography, financials) as a pending
  `entity_enrichment` proposal; approve merges tags/metrics/rels.
- `POST /api/v1/agents/enrich-backlog { limit }` → enrich tag-less entities
  (weekly via `monitor.yml`).
- `GET  /api/v1/browse/queues` → research queues (`stale`, `low_confidence`,
  `orphans`, `unverified_claims`, `conflicting_sources`, `duplicates`,
  `new_entities`, `new_events`, `new_technologies`, `thin_graph`) with counts
  + samples. Consumers: monitor (stale/orphans), `/lowconf/scan`,
  `/conflicts/recheck`, backlogs.
- `GET  /api/v1/browse/change-events` → field-level change history.
- `POST /api/v1/agents/summarize { slug }` → LLM What-They-Do / Why-It-Matters
  summary staged as a pending `entity_summary` proposal (`202`); approving
  writes entity `metrics` (proposal-gated — never direct). Rendered on the
  entity page.
- `POST /api/v1/agents/extract { packet }` → standalone packet mapping
  (no proposal created). `POST /api/v1/proposals/:id/verify` → re-run
  verification on demand, returns the verdict.
- `GET  /api/v1/agents/triggers` → monitoring trigger kinds.
- `GET  /api/v1/agents/status` → current provider/model config.

## External-agent quickstart
External agents authenticate with tiered keys (`ak_…`, issued by the project
owner — there is no self-serve signup yet). Tiers: `read` (default), `research`
(research/discover/monitor/scans/backlogs/jobs), `propose` (adds ingestion +
webhook subscription), `publish` (adds approve/merge/retax/tombstone/
reconciles/backfills/snapshots/dumps; implies research); key management stays
master-only. Keys carry stable `agent_id`, owner contact, optional expiry, and
last-used stamps; issuance/revocation and auth failures audit-log as runs.
Hourly budgets apply (`429` + `Retry-After` when exhausted); unknown/expired
keys get `401`, wrong tier `403`. Schedules use a scoped publish key
(`AGENT_PUBLISH_KEY`, falling back to master until the secret exists).

1. **Read the graph**: `GET /api/v1/entities/nvidia`, `/graph/nvidia?depth=2`,
   `/browse/search?q=optical`, `/company/nvidia.json`.
2. **Propose research**: `POST /api/v1/agents/research {"name": "…"}` →
   poll `GET /api/v1/proposals/<id>` until `payload.verification` lands.
3. **Submit findings**: `POST /api/v1/ingestion/research` (every claim needs a
   `source_url`, else `400`).
4. **Follow the data**: `GET /api/v1/browse/change-events`, `/export?format=jsonl`,
   `/browse/events?format=rss`.

## Nightly loop
`.gitea/workflows/monitor.yml` runs at 02:00 UTC daily: it calls
`POST /api/v1/agents/monitor {"limit":10}` (authenticated with the
`ADMIN_API_KEY` repo secret), then the summarize backlog (`{"limit":5}`),
the enrich backlog (`{"limit":5}`), a metrics snapshot, and the R2 dataset
dump. Every monitored entity goes through the full
research → extract → verify chain and lands as a **pending proposal** — the
monitor never publishes; review happens in `/admin` each morning. Entity
freshness (`last_researched_at` / `next_research_at`, tiered 7/30/90d by AI
adjacency) is stamped on every materialize, so the loop always picks the
stalest work first. `.gitea/workflows/triggers.yml` runs the GitHub release
watch hourly; `announcements.yml` rotates trigger kinds weekly.

## AI Adjacency Score (§19)
Calculated v1 (`apps/api/src/lib/adjacency.ts`, never hand-assigned):
`0.25·in-degree/20 + 0.20·out-degree/15 + 0.20·verified-share (Laplace) +
0.15·category-weight + 0.10·freshness (90d) + 0.10·growth (change-events/30d)`,
0–100. Recomputed on every materialize touching the entity (bounded, writes
only on change, each change a change-event) plus nightly
`POST /agents/adjacency/reconcile`. Tier thresholds recalibrated to the
computed distribution (top ~90, median ~27): ≥60 weekly / ≥40 monthly / else
quarterly. `GET /entities/:slug?explain=1` returns the full
breakdown (components + weights + formula version) — the score is never a
black box; the entity page has a "why?" toggle rendering it.

## Criticality Score (§20)
Calculated v1 (`apps/api/src/lib/criticality.ts`): "what happens if X
disappears?" — `0.30·transitive-dependents/30 + 0.25·inverse-substitutes
(COMPETES_WITH) + 0.20·category-concentration + 0.15·geo-concentration +
0.10·uniqueness`, 0–100, stored + reconciled like adjacency (writes only on
change, each a change-event). `GET /graph/:id/impact` runs the removal
simulation (downstream with/without the node + sample paths).
`switching_cost` / `lead_time_days` / `market_share_pct` are conventional
`metrics.*` keys when evidenced. Screener sorts by it; entity pages show an
"if X disappeared" card. Heuristic — labeled as such.

## Freshness cadence (§21)
`researchTier()` in `lib/freshness.ts`: critical infra (data_center /
facility / energy_project, score≥60) daily; public companies (ticker) at
least weekly; labs / universities at least monthly; papers / events /
inactive / historical quarterly-or-less (365d low); else score tiers (≥60
weekly / ≥40 monthly / else quarterly). Applied at every materialize write,
stub creation, and the `/freshness/backfill` repair job. Monitor leads with
overdue infra; SLA splits by tier. Entity payloads carry `overdue`.

## Confidence (§22)
Proposal confidence adds a refute-rate penalty (`−0.20 × refutes/stances`)
and Tier-A auto-publish now requires `proposal.confidence ≥ 0.6` (human
approve unaffected). `GET /entities/:id/evidence` is the breakdown view:
sources by quality band, publisher independence, recency histogram, and
per-claim asserted-vs-corroborated agreement joined from recent
verifications. `GET /browse/queues` gained `conflicting_sources`.

## Identity + history + news (§§23–25)
- **Identity**: extraction emits aliases (legal variants, ticker, domain);
  verify scores names + aliases + ticker + domain + location
  (`lib/identity.ts`; ≥0.7 flags, ≥0.9 strong); materialize checks
  slug → alias → ticker → host before creating rows. `GET /browse/queues`
  has a `duplicates` queue (ticker collisions + trigram pairs) and proposal
  pages link prefilled `/admin` merges. Merge repoints history (never
  deletes); deletes are tombstones (`status=deleted`, rows + history
  retained, hidden from reads).
- **Temporal**: `ticker/status/founded/name` are watched change-events and
  rewindable; `GET /entities/:id/metrics/history?field=` is the per-metric
  series (20→50→140MW); reads order by `published_at`; `POST
  /browse/validity/backfill?dry=1` previews `valid_from` repair (earliest
  cited publication; NULL means unknown).
- **News stream**: NER classifies into 13 closed kinds (triggers extended:
  `facility_opening`, `capacity_expansion`, `ipo`, `patent`, `production`;
  `earnings` extra). Approval materializes a `type:event` row + claim +
  typed emission (dual storage). Capacity transitions emit
  `facility_opening` / `capacity_expansion` automatically. Public:
  `/browse/events?kind=` (+ per-kind RSS), homepage Recent Developments from
  dated events, kind-aware search group.

## Review tiers (§27)
`verified → A, needs_review → B, rejected → C` (verify overwrites the initial
insert-time tier). **Tier A**: narrow auto-publish (announcement + 7 gates
incl. confidence ≥ 0.6). **Tier B**: publish-with-monitoring — manual
`approve-monitored` or automatic for strong rows (conf ≥ 0.85, ≥2 hosts, zero
contradicts, closure-clean); status `approved` (distinct from `published`)
with a watch deadline; `/agents/monitored/recheck` re-verifies past-deadline
rows; rollback = reject. Verify screens include `sensitive_screen` (PII /
secrets → Tier C) and `unusual_screen` (first-seen predicates, conf≥0.9 on
≤1 source → Tier C). Statuses: `pending → published` (approve) /
`approved` (monitored) / `rejected`; `published` auto-rows revert via reject.

## Observability + work queue (§§29–30)
Every run uses the standard envelope (`lib/runs.ts`: task, model,
duration_ms, proposal links, discovered/accepted, proposed/rejected,
confidence, failed step). `GET /agent-runs/:id/trace` joins run → proposal →
verification → materialize report → publish outcome; the console trace toggle
renders it inline. Schedules post idempotent jobs (`/agents/jobs/enqueue`)
and workers run them (`/agents/jobs/run-next`) with retry/backoff/DLQ —
direct endpoints stay for one-offs. Connectors report per-source
count/ms/error in run metrics. `GET /agent-runs` needs a `research`-tier key.

## Search + events + jobs (§§30–33)
Search is a dedicated layer (`lib/graph-search.ts`): tokenized recall over
name/description/aliases/ticker/categories, FTS rank + semantic blend
(pgvector, backfilled via `/browse/embeddings/backfill`), prefix autocomplete
(`/browse/search/suggest`), documented hybrid weights, grouped payload.
Events emit on every mutation path (curated merges, retax, reconciles,
backfills, news rows); deliveries persist with DLQ + replay
(`/webhooks/deliveries`). Schedules enqueue idempotent jobs and workers run
them (`/agents/jobs/*`).

## Monetization (§billing)
Plans are code (`TIER_PLANS`): Developer $9/mo · Research $29/mo · Agent
$49/mo · Enterprise $199/mo, mapped to volume budgets (1k/10k/100k/1M req/h);
annual billing costs 10× monthly (2 months free, `cycle: annual`). Developer
is keyed — keyless traffic stays on the 600 req/h-per-IP public floor; the
self-serve key request issues a 7-day trial Developer key, full keys come
from checkout fulfillment. Three rails share one fulfillment path: Stripe
Checkout (inline price_data, monthly/yearly) + webhook, PayPal orders +
capture webhook, and x402 crypto micropayments (`/agents/ask` $0.10,
`/agents/forecast` $0.20 — no account: 402 requirements → pay USDC → retry
with the payment header, verified + settled via facilitator, recorded as
provider `x402`). Token discount tiers (1M/5M/25M → 10/25/50% off) resolve
via `balanceOf` and apply at checkout. Research/Agent carry a 7-day
money-back guarantee. `GET /billing/status` (own key) shows plan + usage +
renewal. Pricing lives at `/pricing` (the 429 `upgrade_url` target).
Secrets needed: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`PAYPAL_CLIENT_ID/SECRET`, treasury addresses, `TOKEN_CONTRACT`, `RPC_*` —
every rail 501s cleanly when unconfigured, so deploy order is independent.
Go-live: swap test keys for live keys in Coolify (Stripe needs a *live-mode*
webhook endpoint + its own secret; PayPal defaults to the live API), redeploy,
verify with one real purchase and refund it.
Unit economics live in `docs/COSTS.md`: per-completion LLM costs attribute to
`llm_costs` (keyed) or platform burn (schedules), monthly spend caps per tier
(Dev $2 · Res $8 · Agent $15 · Ent $60) enforce in `agentAuth` (80% warning,
100% `429 spend_cap_exceeded`), x402 rides `X402_MODEL` under a 3× floor rule,
and Tavily credits accumulate in `vendor_usage` with a 70%-of-free-tier alert.

## Invariant (§13)
Agents propose; evidence supports; validation decides; the database publishes.
No agent-reachable path writes canonical tables directly: summaries, releases,
enrichments, and announcement sources all stage inside pending proposals and
land only via approve/materialize (or narrow Tier-A). Auth is fail-closed —
gates open only with `ALLOW_OPEN_GATE=1` (local dev); pending proposal reads
require a `research`-tier key.

## Review console (`/admin`)
Edge-gated by Cloudflare Access (allowlisted emails); server calls use
`ADMIN_API_KEY`. Deliberately unlisted from the public nav:
- **Run Research** form (triggers `/agents/research`).
- **API Keys** card — issue (`research`/`propose` tiers + hourly budget, key
  shown once) and revoke agent credentials (`POST/GET/DELETE /api/v1/keys`).
- **Agent Runs** feed (from `/agent-runs`, links to resulting proposals).
- **Pending Proposals** queue → per-proposal detail pages (`/admin/proposals/[id]`)
  with NEW-vs-EXISTS badges, stub-risk tiers, verification verdict, and
  **Approve all / Approve selected / Reject** (closed proposals are read-only;
  auto-published rows stay revertible).

Approving a proposal runs `materialize()` — it upserts entities (by slug), creates
relationships and sourced claims, and emits change-events. Nothing reaches the public site
until a human approves (except narrow Tier-A auto-publish for verified
multi-source announcements, which stays revertible).

## Typical loop
1. `POST /agents/research { name: "Coherent" }`
2. Open `/admin` → see the pending proposal.
3. Review relationships/claims → **Approve**.
4. Entity + graph now live at `api.aintonlyai.world` and rendered on the site.
