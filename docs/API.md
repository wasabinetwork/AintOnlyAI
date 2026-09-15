# API reference

## Conventions
- Base: `https://api.aintonlyai.world/api/v1`. Auth: `x-api-key` or
  `Authorization: Bearer` (agent keys `ak_…` with tiers
  `read/research/propose/publish/admin`, or the master `ADMIN_API_KEY`).
  Curated writes (approve, merge, retax, tombstone, reconciles, backfills,
  snapshots, dumps) need the `publish` tier; key management stays
  master-only.
- Lists return `{count, results}`; singles return the object; graph/queues/
  metrics return documented shapes. Pagination: `limit` (≤200) + `offset`
  (≤5000), NaN-safe.
- Errors return `{error, detail?}` with status: `400` bad input (incl.
  sourceless claims, empty webhook types), `401` missing/unknown/expired key
  or unconfigured admin gate, `403` wrong tier, `404` not found, `409`
  proposal closed, `429` hourly budget exhausted (with `Retry-After`), `500`
  agent failure, `501` R2/vector unconfigured.
- Search: tokenized recall + hybrid ranking (`ranking.weights` in every
  response), grouped payload, `?country=` facet, prefix autocomplete at
  `/browse/search/suggest`, semantic blend when embeddings are backfilled.

Base path: `/api/v1`.

## Authentication
Send the key as `x-api-key: <KEY>` (or `Authorization: Bearer <KEY>`).
Two credential kinds exist:

- **Master key** (`ADMIN_API_KEY`, admin tier): unlocks everything, including
  approve/reject, key management, and the scheduled jobs. Never share it.
- **Agent keys** (`ak_…`, issued via `POST /keys`): stable `agent_id`
  identity + tiered permissions — `read` (default), `research`
  (research/discover/monitor/scans/backlogs), `propose` (adds ingestion +
  webhook subscription), `publish` (adds approve/merge/retax/tombstone/
  reconciles/backfills/snapshots/dumps). Keys carry owner contact, optional
  expiry, org scope, and last-used stamps; issuance/revocation and auth
  failures audit logged as `agent_runs` rows.
- **Volume tiers** (orthogonal to permissions): `developer` (1k/h), `research`
  (10k/h), `agent` (100k/h), `enterprise` (1M/h + custom override). Omit
  `rateLimit` at issuance to inherit the tier default; set it for a custom
  Enterprise budget. Every keyed call deducts its endpoint cost (reads 1,
  verify/extract 2, ingestion 5, agent scans 10) from the hourly budget.
  Responses carry `RateLimit-Limit/Remaining/Reset`; over-budget calls get
  `429` + `Retry-After` + an `upgrade_url`, and fire `quota.warning` (80%)
  / `quota.exhausted` webhook events. Usage: `GET /keys/:id/usage`
  (per-endpoint aggregates; own key or admin).
- Keyless **Public** traffic: 600 req/h per IP across reads (429 beyond —
  request a key for more). Unknown/expired keys get `401`, valid keys
  without the tier get `403`. Schedules should use scoped keys, not the
  master key.
- **Self-serve**: `POST /keys/request {email, use_case, tier?}` (max 3/day
  per email) → owner approves (`POST /keys/:id/approve-request`, key shown
  once) or rejects in `/admin`.
- **Enterprise orgs**: `POST /keys/orgs {id, name}` (admin); assign keys via
  `PATCH /keys/:id {org_id}`. Entities carry `visibility` (`public` default)
  + `org_id`; org-scoped keys read their org's private rows everywhere
  public surfaces stay public-only (lists, search, graph, dumps, sitemap).

| Method | Path | Notes |
|--------|------|-------|
| POST | `/keys` | **Admin.** Issue key (`{name, agent_id?, permissions[], tier?, rateLimit?, ownerContact?, expiresInDays?}`; plaintext shown once). |
| GET | `/keys` | **Admin.** List (hashes never leave; shows agent_id, tier, expiry, last-used, org). |
| PATCH | `/keys/:id` | **Admin.** Update org, tier, budget, contact, expiry. |
| DELETE | `/keys/:id` | **Admin.** Revoke immediately (lookups are per-request; audit logged). |
| GET | `/keys/:id/usage` | Own key or admin. Per-endpoint aggregates + totals. |
| POST | `/keys/request` | Public. Self-serve key request (`{email, use_case, tier?}`). |
| GET | `/keys/requests` | **Admin.** Pending request queue. |
| POST | `/keys/:id/approve-request` | **Admin.** Issues the key (shown once). |
| POST | `/keys/:id/reject-request` | **Admin.** Rejects the request. |
| POST | `/keys/orgs` | **Admin.** Create org (`{id, name}`). |
| GET | `/keys/orgs` | **Admin.** List orgs. |
| GET | `/billing/plans` | Public price list, rails, token tiers. |
| POST | `/billing/checkout` | `{plan, provider: stripe\|paypal, cycle?: monthly\|annual, key_id?, email?, token_address?}` → approval URL (201). Annual = 10× monthly (2 months free). |
| POST | `/billing/webhook/stripe` | Signature-verified fulfillment. |
| POST | `/billing/webhook/paypal` | Order-verified fulfillment. |
| — | Crypto runs on **x402** (no accounts): metered calls (`/agents/ask` $0.10, `/agents/forecast` $0.20) return `402` with payment requirements (USDC on Base); pay with any x402 wallet and retry with the payment header. |
| GET | `/billing/token-tier` | `?address=` → balance, tier, discount. |
| GET | `/billing/status` | Own key or admin. Plan, subscriptions, 30d usage. |
| GET | `/browse/forecast` | `?metric=&months=` least-squares trend extrapolation ±1σ (documentary, not a prediction). |
| POST | `/agents/forecast` | LLM scenario outlook grounded in graph evidence, disclaimer included (research tier). |

## Entities (public reads)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/entities` | Query: `type`, `category`, `subcategory`, `q`, `verified=1`, `has_ticker=1`, `hide_stubs=1`, `sort` (`recent`/`connections`/`created`), `limit` (≤200), `offset` (≤5000). Lists enveloped `{count, results}`. |
| GET | `/companies`, `/projects`, `/technologies`, `/research` | Entities filtered by type. |
| GET | `/entities/:slug` | Single entity (`?explain=1` adds the full adjacency breakdown: stored score, per-component contributions, weights, formula version). |
| GET | `/entities/:slug/relationships` | Incoming + outgoing relationships. |
| GET | `/entities/:slug/claims` | Claims with embedded sources. |
| GET | `/entities/:slug/history?at=ISO` | Best-effort entity state as of T (rewound change-events incl. ticker/status/founded/name + explicit gaps). |
| GET | `/entities/:slug/metrics/history?field=` | Per-metric time series (e.g. `capacity_mw`: 20→50→140MW), oldest first. |
| POST | `/entities/:slug/retaxonomize` | **Admin.** `{categories[], subcategories[]?}` re-tag with change-events. |
| POST | `/entities/:slug/merge` | **Admin.** Merge into `{into}` slug: repoints rels/claims/history/events, unions categories/aliases/tags/metrics, fills ticker, records merge event, deletes loser row. |
| DELETE | `/entities/:slug` | **Admin.** Tombstone (`status=deleted`): hidden from reads, rows + history retained and queryable via history/evidence. |
| GET | `/graph/:entityId` | Relationship graph: slug or id accepted, `depth` (default 3, max 6), `dir` (`outgoing`/`incoming`/`both`), `predicate` filter, `category` node filter (root always kept). |
| GET | `/graph/:entityId/impact` | Removal simulation: downstream with/without the node, criticality breakdown, sample impact paths. |
| GET | `/entities/:slug/evidence` | §22 breakdown: source quality bands, publisher independence, recency, per-claim agreement. |

## Browse / search
| Method | Path | Notes |
|--------|------|-------|
| GET | `/browse/search?q=` | Tokenized multi-word search (`sort=relevance|recent|connections`, filters `type/category/subcategory/verified/has_ticker/hide_stubs`). Grouped payload: `groups.entities{companies, technologies, labs, products, facilities, projects, other}`, `groups.relationships`, `groups.research`, `groups.recent_developments` — plus flat `results` for compat. Typo fallback suggests when zero hits. |
| GET | `/browse/search/stats` | Query telemetry (count, avg latency — in-memory since boot). |
| GET | `/browse/categories` | Categories with counts. |
| GET | `/browse/category-growth?window=` | New entities per category (`7d/30d/90d`). |
| GET | `/browse/layer-flows` | Relationship counts between categories. |
| GET | `/browse/changelog` | CHANGELOG.md passthrough. |
| GET | `/browse/relationships` | Relationship list (filter `subject`, `object`, `predicate`, `verified`; `limit`/`offset`). |
| GET | `/browse/relationships/:id` | One relationship as a provenance-bearing record: endpoints + evidence + validity + agent. |
| GET | `/browse/claims` | Claims (filter `subject`, `predicate`, `verified`; `limit`/`offset`). |
| GET | `/browse/claims/:id` | One claim with its evidence chain (Claim → Evidence → Confidence). |
| GET | `/browse/sources` | Sources (typed: `web`, `news_article`, `press_release`, `sec_filing`, `github`, `academic_paper`, `social_media`, `financial_filing`, `industry_report`, `procurement_announcement`, `job_posting`, `dev_community`, … — see `SOURCE_TYPES`). Publisher derived from host. |
| GET | `/browse/sources/:id` | One source with everything citing it (claims + relationships). |
| POST | `/browse/sources/backfill` | **Admin.** Fill empty `content_hash` + default `reliability` on existing rows (`?limit`, default 500). |
| POST | `/browse/freshness/backfill` | **Admin.** Repair NULL research timestamps (`lastResearchedAt=createdAt`, kind-aware next deadline). |
| POST | `/browse/validity/backfill?dry=1` | **Admin.** Preview/apply `valid_from` repair (earliest cited publication). |
| GET | `/browse/criticality` | Heuristic bottleneck ranking (dependents×2 + customers + verified×3). |
| GET | `/browse/events` | Public event feed (`?format=rss` default, or `json`; `?kind=` filters news kinds, per-kind RSS). News items carry real headlines. |

## Ingestion (`propose` tier)
| Method | Path | Notes |
|--------|------|-------|
| POST | `/ingestion/research` | Submit raw research → creates a **pending proposal** (`202 {proposal_id, status, review_tier}`). Body: `{agent_id?, entity_hint?, research_type?, sources[]?, findings[]?, claims[]?, relationships[]?}` (all optional). Claims WITHOUT `source_urls`/`source_ids` are rejected with `400 {error: "sourceless claims rejected", count}`. |

## Proposals (reads need `research`-tier key; writes admin-only)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/proposals` | Query `status` (`pending`/`published`/`rejected`). Anonymous → `401`. |
| GET | `/proposals/:id` | Proposal + payload (key required). |
| POST | `/proposals/:id/approve` | **Admin.** Materialize full payload into the graph. Returns the `materialize` report (`{entities, relationships, dropped[]}` — unknown predicates rejected with reasons, never coerced). |
| POST | `/proposals/:id/approve-selected` | **Admin.** Materialize a selected subset (`{entities[], relationships[], claims[]}` indexes); unselected rows discarded (publish-once). Closure rule: rels/claims apply only if every endpoint is selected or in-DB. |
| POST | `/proposals/:id/reject` | **Admin.** Reject (reverts auto-publishes; rolls back monitored `approved` rows; graph data stays). Non-pending rows otherwise get `409`. |
| POST | `/proposals/:id/approve-monitored` | **Admin.** Tier-B publish with watch deadline (`{days}`, default 14): status `approved`, rollback via reject. |

## Agents (`research` tier; status public)
| Method | Path | Notes |
|--------|------|-------|
| POST | `/agents/research` | `{ name }` → runs Research agent, returns `proposalId`. |
| POST | `/agents/discover` | `{ vertical }` → grounded candidates persisted as a `vertical_discovery` proposal (+ `runId`). |
| POST | `/agents/enrich` | `{ slug }` → enrichment (tags/products/competitors/suppliers/tech/geo/financials) as pending proposal. |
| POST | `/agents/enrich-backlog` | `{ limit }` → enrich tag-less entities (weekly). |
| POST | `/agents/monitor` | `{ limit }` (default 4, max 10) → researches stalest entities; nightly via schedule. |
| POST | `/agents/announcements/scan` | `{ limit, trigger }` → news-driven proposals per trigger kind; weekly via schedule (rotating). |
| POST | `/agents/releases/scan` | `{ limit }` → unseen GitHub tags as `release_watch` proposals; hourly via schedule. |
| POST | `/agents/lowconf/scan` | `{ limit }` → re-research lowest-confidence rows. |
| POST | `/agents/conflicts/recheck` | `{ limit }` → counter-evidence `conflict_watch` proposals for contradicted rows. |
| POST | `/agents/monitored/recheck` | `{ limit }` → re-verify past-deadline Tier-B publishes; reports verdicts. |
| POST | `/agents/digest` | **Publish tier.** Nightly review digest email (`NOTIFICATIONS_TO`). |
| POST | `/agents/jobs/enqueue` | `{type, payload?, idempotency?}` → durable job (`202`; overlapping ticks dedupe). Types: monitor, announcements_scan, releases_scan, lowconf_scan, enrich_backlog, summarize_backlog, conflicts_recheck, monitored_recheck, adjacency_reconcile, criticality_reconcile. |
| GET | `/agents/jobs` | Job queue (`?status=`, failed rows are the DLQ). |
| POST | `/agents/jobs/run-next` | `{types[]?}` → atomically claim + run the oldest queued job (retry/backoff server-side). |
| GET | `/agents/triggers` | Monitoring trigger kinds. |
| POST | `/agents/summarize` | `{ slug }` → summary staged as pending `entity_summary` proposal (`202`); approve writes `metrics`. |
| POST | `/agents/summarize-backlog` | `{ limit }` → stage summaries for entities lacking them (nightly). |
| POST | `/agents/extract` | `{ packet }` → standalone packet mapping, no proposal created. |
| POST | `/agents/adjacency/reconcile` | **Admin.** Recompute stored AI Adjacency scores (`{limit}`, default 50); writes only on change, each as a change-event. |
| POST | `/agents/criticality/reconcile` | **Admin.** Same for Criticality scores. |
| POST | `/proposals/:id/verify` | Re-run verification on demand, returns the verdict (no publish). |
| GET | `/agents/status` | Reports search provider + LLM config (no auth). |

## Agent runs (key required — metrics carry errors + staged URLs)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/agent-runs` | Recent runs, newest first (`limit`, `offset`, `?status=`). Standard envelope: task, model, duration_ms, proposal links, discovered/accepted, proposed/rejected, confidence. |
| GET | `/agent-runs/:id/trace` | Run → child runs → proposal → verification → materialize report → publish outcome, one join. |

## Media
| Method | Path | Notes |
|--------|------|-------|
| POST | `/media/upload` | **Admin.** Multipart upload to R2 (returns 501 if R2 unconfigured). |
| GET | `/media/url?key=` | Public read-URL helper. |

## Webhooks (`propose` tier to subscribe; list is admin)
| Method | Path | Notes |
|--------|------|-------|
| POST | `/webhooks/subscribe` | `{url, event_types[], secret?}` → `201 {id}`. `event_types` must be non-empty and valid (see catalogue); empty/unknown → `400` with the valid list. |
| POST | `/webhooks/mine` | `{secret}` → your subscriptions (self-serve audit, no admin needed). |
| DELETE | `/webhooks/:id` | Unsubscribe self-serve (`{secret}` proves ownership) or admin master key. |
| GET | `/webhooks` | **Admin.** All subscriptions (secrets masked). |
| GET | `/webhooks/events` | Public catalogue of the 25 event types with descriptions. |
| GET | `/webhooks/deliveries` | **Admin.** Delivery log (`?status=`; failed rows are the DLQ). |
| POST | `/webhooks/deliveries/:id/replay` | **Admin.** Re-fire a failed delivery. |

Subscribed events: `entity.created/updated/deleted`, `claim.created/changed`,
`relationship.created/removed`, `source.added`, `research.completed`,
`verification.completed`, `proposal.published/rejected`. Deliveries are signed
with your secret (`X-Webhook-Signature`, sha256).

## Open dataset (PRD §5.6/§41, public reads)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/export?format=jsonl` | Full dump (`jsonl` default, also `csv`/`json`). Nightly snapshot in R2 (`dumps/aintonlyai-YYYY-MM-DD.jsonl`). |
| GET | `/export/table/:table` | Cursor walk past the 5k cap (`entities\|relationships\|claims\|sources`, `?cursor=&limit≤1000` → `next_cursor`). |
| GET | `/export/dumps` | Public index of open graph dumps; `ops-*.jsonl` backups listed only for keyed callers (URLs remain bucket-public — secrets never ship in dumps). |
| POST | `/export/dump` | **Admin.** Upload graph + ops backups to R2 now (`graph.jsonl` + `ops.jsonl`; restore = replay graph, then ops). |
| GET | `/graph/query` | Multi-root BFS: `roots[]`, `dir`, `depth_min/max` (≤6), `predicates[]`, `category/type/has_ticker` filters, hop distance + path per node, `rank=benefit` with bundled evidence. |
| GET | `/browse/bottlenecks` | Stored criticality made queryable (`category`, `min_dependents`, `max_substitutes`). |
| GET | `/browse/substitutes` | 2-hop substitution join for `technology=` (producers, competitors, labs). |
| GET | `/browse/screener` | Server-side screen (`category`, `sort`, `format=csv`) with criticality/substitutes/verified-share. |
| POST | `/agents/ask` | Natural-language reasoning (`{question}` → operator + cited answer). |
| POST | `/agents/analyses` | Save analysis (`{title, op, params}`). |
| POST | `/agents/analyses/:id/refresh` | Re-run a saved analysis live. |
| POST | `/agents/watchlists` | Save watchlist (`{name, entity_ids[], category?}`). |
| GET | `/agents/watchlists` | List watchlists. |
| GET | `/agents/watchlists/:id/events` | Recent events touching the watchlist. |

## Product metrics (PRD §39–40, public reads)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/browse/metrics?period=30` | Coverage, connectivity, freshness, evidence, confidence, review, discovery buckets, automation estimate, North Star v1 + v2. Rendered at `/metrics`. |
| POST | `/browse/metrics/snapshot` | **Admin.** Persist a trend-history row (nightly after the monitor run). |
| GET | `/browse/metrics/history?days=90` | Snapshot trend for the dashboard chart. |
| GET | `/browse/queues` | Operational research queues (stale, low-confidence, orphans, unverified, conflicting_sources, duplicates). |
| GET | `/browse/change-events` | Field-level change history. |

## Provenance model (spec §§9–11)
- **Relationships are addressable records** (`/browse/relationships/:id`) with
  endpoints, `agent_id`, confidence, `source_ids`, and `valid_from/to`.
  Predicates are canonicalized (`DEVELOPED` → `DEVELOPS`); unknown predicates
  are **rejected with an itemized reason** — never silently dropped (rels) or
  coerced to `ENABLES` (claims). Approve responses include a `materialize`
  report (`{entities, relationships, dropped[]}`).
- **Sources are first-class**: `{id, type, title, url, publisher,
  published_at, retrieved_at, content_hash, reliability}`. Types are snake_case
  canonical (`company_filing` aliases to `sec_filing`); reliability defaults to
  a per-type v1 prior (filings/academic ≈ 0.9, social ≈ 0.5) instead of a
  blanket 0.7; rows dedup by normalized URL across proposals.
- **Claims carry stances**: the verify judge emits per claim↔source
  `supports/refutes/unclear` stances plus claim↔claim `contradicts` pairs,
  persisted on `payload.verification`. Any contradiction forces `needs_review`
  and blocks Tier-A auto-publish. Claim objects use entity-link XOR literal
  `object_text` (e.g. `"100MW"`).
- Entity deletes are tombstones: one `entity.deleted` event fires (with
  retained rel/claim counts); related rows are kept, so no per-row
  `relationship.removed` / `claim.changed` cascade — history stays intact.
  `valid_from/to` stay NULL when the evidence doesn't date them (never the
  materialize timestamp). Name mapping: `claim.changed` ≈ spec
  `claim.updated`, `source.added` ≈ `source.ingested`,
  `relationship.created` ≈ `relationship.discovered`.

Definitions: researched = non-empty description; target period defaults to 30d
(`?period=` overrides); automation is estimated as the share of entities with
confidence < 0.8 (no origin column exists yet — see response `methodology`);
verified-relationships are counted live (`verified` flag stamped on materialize
for verified batches; backfilled where evidence supports). North Star ships two versions: v1 is the
literal PRD product (entities × verified claims × relationships × freshness
fraction — note entities algebraically cancels, so v1 rewards size over
curation); **v2** = researched × Laplace-smoothed verified share × connectivity
(capped at 5, orphan-penalized) × SLA freshness share (deadlines met), which
junk stubs dilute instead of inflate. The `evidence` bucket also reports
`claims_multi_source(_pct)`, `sources_hashed(_pct)`, and
`proposals_with_conflicts` (spec §§10–11 auditability). `POST /browse/metrics/snapshot`
(protected) persists a row for trend history (nightly after the monitor run);
`GET /browse/metrics/history?days=90` reads it back. Nothing auto-publishes:
review counts reflect the human gate.

## Example
```bash
curl https://api.aintonlyai.world/api/v1/graph/nvidia
curl https://api.aintonlyai.world/api/v1/browse/metrics
curl -H "x-api-key: $ADMIN_API_KEY" \
  -X POST https://api.aintonlyai.world/api/v1/agents/research \
  -H 'content-type: application/json' -d '{"name":"Coherent"}'
```
