# API reference

Base path: `/api/v1`. Protected routes require header `x-api-key: <ADMIN_API_KEY>`.

## Entities
| Method | Path | Notes |
|--------|------|-------|
| GET | `/entities` | Query: `type`, `category`, `q`, `limit`, `offset`. |
| GET | `/entities/:type` | Entities filtered by type. |
| GET | `/entities/:slug` | Single entity. |
| GET | `/entities/:slug/relationships` | Incoming + outgoing relationships. |
| GET | `/graph/:entityId` | Relationship graph (`depth` query, default 3). |

## Browse / search
| Method | Path | Notes |
|--------|------|-------|
| GET | `/browse/search?q=` | Full-text search across entities + claims. |
| GET | `/browse/categories` | Categories with counts. |
| GET | `/browse/relationships` | Relationship list (filter `predicate`, `entity`). |
| GET | `/browse/claims` | Claims (filter `entity`, `verified`). |
| GET | `/browse/sources` | Sources. |

## Ingestion
| Method | Path | Notes |
|--------|------|-------|
| POST | `/ingestion/research` | Submit raw research → creates a **pending proposal**. |

## Proposals (protected)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/proposals` | Query `status` (`pending`/`approved`/`published`/`rejected`). |
| GET | `/proposals/:id` | Proposal + payload. |
| POST | `/proposals/:id/approve` | Materialize payload into the graph. |
| POST | `/proposals/:id/reject` | Reject. |

## Agents (protected)
| Method | Path | Notes |
|--------|------|-------|
| POST | `/agents/research` | `{ name }` → runs Research agent, returns `proposalId`. |
| POST | `/agents/discover` | `{ vertical }` → candidate entities for a layer. |
| GET | `/agents/status` | Reports search provider + LLM config (no auth). |

## Agent runs (protected)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/agent-runs` | Recent agent runs (status, metrics). |

## Media
| Method | Path | Notes |
|--------|------|-------|
| POST | `/media` | Multipart upload to R2 (returns 501 if R2 unconfigured). |

## Product metrics (PRD §39–40, public)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/browse/metrics?period=30` | Coverage, connectivity, freshness, evidence, confidence, review, discovery buckets, automation estimate, North Star. Rendered at `/metrics`. |
| GET | `/browse/queues` | Operational research queues (stale, low-confidence, orphans, unverified). |
| GET | `/browse/change-events` | Field-level change history. |

Definitions: researched = non-empty description; target period defaults to 30d
(`?period=` overrides); automation is estimated as the share of entities with
confidence < 0.8 (no origin column exists yet — see response `methodology`);
verified-relationships are reported as `null` (relationships carry no verified
flag yet — schema gap, not estimated). North Star ships two versions: v1 is the
literal PRD product (entities × verified claims × relationships × freshness
fraction — note entities algebraically cancels, so v1 rewards size over
curation); **v2** = researched × Laplace-smoothed verified share × connectivity
(capped at 5, orphan-penalized) × SLA freshness share (deadlines met), which
junk stubs dilute instead of inflate. `POST /browse/metrics/snapshot`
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
