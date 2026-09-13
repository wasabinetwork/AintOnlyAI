# API reference

Base path: `/api/v1`.

## Authentication
Send the key as `x-api-key: <KEY>` (or `Authorization: Bearer <KEY>`).
Two credential kinds exist:

- **Master key** (`ADMIN_API_KEY`, admin tier): unlocks everything, including
  approve/reject, key management, and the scheduled jobs. Never share it.
- **Agent keys** (`ak_…`, issued via `POST /keys`): tiered permissions —
  `read` (default), `research` (research/discover/monitor/announcement-scan),
  `propose` (adds ingestion + webhook subscription). Each key has an hourly
  request budget (`rateLimit`, default 1000); over-budget calls get `429`.
  Unknown keys get `401`, valid keys without the tier get `403`.

| Method | Path | Notes |
|--------|------|-------|
| POST | `/keys` | **Admin.** Issue a key: `{name, permissions[], rateLimit}`. Plaintext key shown **once**. |
| GET | `/keys` | **Admin.** List keys (hashes never leave the server). |
| DELETE | `/keys/:id` | **Admin.** Revoke immediately (lookups are per-request). |

## Entities (public reads)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/entities` | Query: `type`, `category`, `q`, `sort` (`recent`/`connections`/`created`), `limit`, `offset`. |
| GET | `/companies`, `/projects`, `/technologies`, `/research` | Entities filtered by type. |
| GET | `/entities/:slug` | Single entity. |
| GET | `/entities/:slug/relationships` | Incoming + outgoing relationships. |
| POST | `/entities/:slug/merge` | **Admin.** Merge into `{into}` slug: repoints rels/claims/events, unions categories/aliases, deletes loser. |
| DELETE | `/entities/:slug` | **Admin.** FK-safe delete (rels, claims, events go first). |
| GET | `/graph/:entityId` | Relationship graph: `depth` (default 3, max 6), `dir` (`outgoing`/`incoming`/`both`), `predicate` filter, `category` node filter (root always kept). |

## Browse / search
| Method | Path | Notes |
|--------|------|-------|
| GET | `/browse/search?q=` | Keyword search across entity name/description/categories (entities only). |
| GET | `/browse/categories` | Categories with counts. |
| GET | `/browse/relationships` | Relationship list (filter `predicate`, `entity`). |
| GET | `/browse/relationships/:id` | One relationship as a provenance-bearing record: endpoints + evidence + validity + agent. |
| GET | `/browse/claims` | Claims (filter `entity`, `verified`). |
| GET | `/browse/claims/:id` | One claim with its evidence chain (Claim → Evidence → Confidence). |
| GET | `/browse/sources` | Sources (typed: `web`, `news_article`, `press_release`, `sec_filing`, `github`, `academic_paper`, `social_media`, `financial_filing`, `industry_report`, `procurement_announcement`, `job_posting`, `dev_community`, … — see `SOURCE_TYPES`). Publisher derived from host. |
| GET | `/browse/sources/:id` | One source with everything citing it (claims + relationships). |
| POST | `/browse/sources/backfill` | **Admin.** Fill empty `content_hash` + default `reliability` on existing rows (`?limit`, default 500). |
| GET | `/browse/criticality` | Heuristic bottleneck ranking (dependents×2 + customers + verified×3). |
| GET | `/browse/events` | Public event feed (`?format=rss` default, or `json`). |

## Ingestion
| Method | Path | Notes |
|--------|------|-------|
| POST | `/ingestion/research` | Submit raw research → creates a **pending proposal**. |

## Proposals (reads public; writes admin-only)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/proposals` | Query `status` (`pending`/`approved`/`published`/`rejected`). |
| GET | `/proposals/:id` | Proposal + payload. |
| POST | `/proposals/:id/approve` | **Admin.** Materialize full payload into the graph. |
| POST | `/proposals/:id/approve-selected` | **Admin.** Materialize a selected subset (`{entities[], relationships[], claims[]}` indexes); unselected rows discarded (publish-once). |
| POST | `/proposals/:id/reject` | **Admin.** Reject (also reverts auto-published rows; graph data stays). Non-pending rows otherwise get `409`. |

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
| GET | `/agents/triggers` | Monitoring trigger kinds. |
| POST | `/agents/summarize` | `{ slug }` → summary staged as pending `entity_summary` proposal (`202`); approve writes `metrics`. |
| POST | `/agents/summarize-backlog` | `{ limit }` → stage summaries for entities lacking them (nightly). |
| POST | `/agents/extract` | `{ packet }` → standalone packet mapping, no proposal created. |
| POST | `/proposals/:id/verify` | Re-run verification on demand, returns the verdict (no publish). |
| GET | `/agents/status` | Reports search provider + LLM config (no auth). |

## Agent runs (public read)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/agent-runs` | Recent agent runs, newest first (`limit` default 100, `offset`). |

## Media
| Method | Path | Notes |
|--------|------|-------|
| POST | `/media` | **Admin.** Multipart upload to R2 (returns 501 if R2 unconfigured). |
| GET | `/media/url` | Public read URL helper. |

## Open dataset (PRD §5.6/§41, public reads)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/export?format=jsonl` | Full dump (`jsonl` default, also `csv`/`json`). Nightly snapshot in R2 (`dumps/aintonlyai-YYYY-MM-DD.jsonl`). |
| GET | `/export/dumps` | Public index of R2 dataset dumps (latest URL included). |
| POST | `/export/dump` | **Admin.** Upload the current full dump to R2 now. |

## Product metrics (PRD §39–40, public reads)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/browse/metrics?period=30` | Coverage, connectivity, freshness, evidence, confidence, review, discovery buckets, automation estimate, North Star v1 + v2. Rendered at `/metrics`. |
| POST | `/browse/metrics/snapshot` | **Admin.** Persist a trend-history row (nightly after the monitor run). |
| GET | `/browse/metrics/history?days=90` | Snapshot trend for the dashboard chart. |
| GET | `/browse/queues` | Operational research queues (stale, low-confidence, orphans, unverified). |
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
- Entity delete cascades emit `relationship.removed` / `claim.changed`
  (removed) events — no silent row loss. `valid_from/to` stay NULL when the
  evidence doesn't date them (never the materialize timestamp).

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
