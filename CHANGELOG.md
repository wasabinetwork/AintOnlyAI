# Changelog

API + platform changes. Data changes (entities/relationships) are tracked via
`/browse/change-events`, not here.

## Unreleased
- `GET /entities` gains `has_ticker=1`; `/browse/search` gains faceted
  `type`/`category`/`verified` filters.
- New: `GET /api/v1/openapi.json`, `/status` page, `/export/dumps` index,
  `POST /webhooks/mine`, per-entity Timeline tab, sector screener, compare
  view, white-space section, `/{type}/{slug}` canonical URLs + sitemap.

## 2026-09-11 — Provenance & history
- Source classifier + 4 new source types; `relationships.verified` flag;
  sourceless-claim ingestion gate; claim `agent_id`; stub-enrich change events.

## 2026-09-10 — Review & agents
- Selective approve, proposal detail pages, Tier-A auto-publish (scoped),
  verification stage, announcement ingress, monitor + summaries schedules.
