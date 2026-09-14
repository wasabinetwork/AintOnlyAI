import { Hono } from "hono";
import { ENTITY_TYPES, TAXONOMY_CATEGORIES } from "@aintonlyai/shared";

// Hand-maintained OpenAPI 3.1 document (see docs/API.md for prose).
// Auth: x-api-key or Authorization Bearer. Tiers: read/research/propose/admin.
// Type/category enums are generated from shared consts so docs track the
// taxonomy automatically.
export const openapiRouter = new Hono();

const doc = {
  openapi: "3.1.0",
  info: {
    title: "AintOnlyAI API",
    version: "0.1.0",
    description:
      "Agent-native knowledge graph of AI infrastructure. Reads are public; writes are tiered (read/research/propose/publish/admin). Dataset: CC-BY-4.0 — credit \"Data: AintOnlyAI (https://aintonlyai.world), CC-BY-4.0\".",
    license: { name: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  },
  servers: [{ url: "https://api.aintonlyai.world/api/v1" }],
  components: {
    securitySchemes: {
      apiKey: { type: "apiKey", in: "header", name: "x-api-key" },
      bearer: { type: "http", scheme: "bearer" },
    },
  },
  paths: {
    "/entities": {
      get: {
        summary: "List entities",
        parameters: [
          { name: "type", in: "query", schema: { type: "string", enum: [...ENTITY_TYPES] } },
          { name: "category", in: "query", schema: { type: "string", enum: [...TAXONOMY_CATEGORIES] } },
          { name: "subcategory", in: "query", schema: { type: "string" }, description: "Sub-area slug, e.g. gpus, hyperscale (free-form only under emerging_technologies)" },
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "sort", in: "query", schema: { type: "string", enum: ["recent", "connections", "created"] } },
          { name: "verified", in: "query", schema: { type: "string", enum: ["1"] }, description: "Only entities with verification stamp" },
          { name: "has_ticker", in: "query", schema: { type: "string", enum: ["1"] }, description: "Only entities with a ticker" },
          { name: "hide_stubs", in: "query", schema: { type: "string", enum: ["1"] }, description: "Exclude uncategorized rows" },
          { name: "limit", in: "query", schema: { type: "integer" } },
          { name: "offset", in: "query", schema: { type: "integer" } },
        ],
        responses: { "200": { description: "Entity list" } },
      },
    },
    "/entities/{id}": {
      get: {
        summary: "Get entity (add ?explain=1 for adjacency provenance)",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Entity" }, "404": { description: "Not found" } },
      },
      delete: {
        summary: "Delete entity FK-safe (admin; emits removal events)",
        security: [{ apiKey: [] }, { bearer: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Deleted" }, "401": { description: "Unauthorized" }, "404": { description: "Not found" } },
      },
    },
    "/entities/{id}/retaxonomize": {
      post: {
        summary: "Curator re-tag categories/subcategories (admin)",
        security: [{ apiKey: [] }, { bearer: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Retagged" }, "400": { description: "No valid categories" }, "404": { description: "Not found" } },
      },
    },
    "/entities/{id}/history": {
      get: {
        summary: "Entity state as of ?at=ISO (best-effort, explicit gaps)",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { name: "at", in: "query", required: true, schema: { type: "string", format: "date-time" } },
        ],
        responses: { "200": { description: "Historical state" }, "400": { description: "Bad timestamp" }, "404": { description: "Not found" } },
      },
    },
    "/entities/{id}/merge": {
      post: {
        summary: "Merge entity into {into} slug (admin)",
        security: [{ apiKey: [] }, { bearer: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Merged" } },
      },
    },
    "/entities/{id}/relationships": { get: { summary: "Entity relationships", responses: { "200": { description: "OK" } } } },
    "/entities/{id}/claims": { get: { summary: "Entity claims with embedded sources", responses: { "200": { description: "OK" } } } },
    "/graph/{entityId}": {
      get: {
        summary: "Graph traversal",
        parameters: [
          { name: "entityId", in: "path", required: true, schema: { type: "string" } },
          { name: "depth", in: "query", schema: { type: "integer" } },
          { name: "dir", in: "query", schema: { type: "string", enum: ["outgoing", "incoming", "both"] } },
          { name: "predicate", in: "query", schema: { type: "string" } },
          { name: "category", in: "query", schema: { type: "string" } },
        ],
        responses: { "200": { description: "Nodes + edges" } },
      },
    },
    "/browse/search": {
      get: {
        summary: "Tokenized ranked search with grouped payload",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "type", in: "query", schema: { type: "string", enum: [...ENTITY_TYPES] } },
          { name: "category", in: "query", schema: { type: "string", enum: [...TAXONOMY_CATEGORIES] } },
          { name: "subcategory", in: "query", schema: { type: "string" } },
          { name: "verified", in: "query", schema: { type: "string", enum: ["1"] } },
          { name: "sort", in: "query", schema: { type: "string", enum: ["relevance", "recent", "connections"] } },
          { name: "limit", in: "query", schema: { type: "integer" } },
          { name: "offset", in: "query", schema: { type: "integer" } },
        ],
        responses: { "200": { description: "{count, results, groups, suggestion?}" } },
      },
    },
    "/browse/search/stats": { get: { summary: "Search telemetry", responses: { "200": { description: "OK" } } } },
    "/browse/categories": { get: { summary: "Categories with counts", responses: { "200": { description: "OK" } } } },
    "/browse/relationships": { get: { summary: "Filter by subject/object/predicate/verified", responses: { "200": { description: "OK" } } } },
    "/browse/relationships/{id}": { get: { summary: "Relationship as provenance record (endpoints + evidence + validity + agent)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Not found" } } } },
    "/browse/claims": { get: { summary: "Filter by subject/predicate/verified", responses: { "200": { description: "OK" } } } },
    "/browse/claims/{id}": { get: { summary: "Claim with evidence chain", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Not found" } } } },
    "/browse/sources": { get: { summary: "Sources, filter by type", responses: { "200": { description: "OK" } } } },
    "/browse/sources/{id}": { get: { summary: "Source with citing claims/relationships", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Not found" } } } },
    "/browse/sources/backfill": { post: { summary: "Backfill content_hash + reliability (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "OK" } } } },
    "/browse/criticality": { get: { summary: "Heuristic bottleneck ranking", responses: { "200": { description: "OK" } } } },
    "/browse/events": { get: { summary: "Public event feed (rss/json)", responses: { "200": { description: "OK" } } } },
    "/browse/queues": { get: { summary: "Research queues", responses: { "200": { description: "OK" } } } },
    "/browse/metrics": { get: { summary: "Product metrics + North Star", responses: { "200": { description: "OK" } } } },
    "/browse/metrics/snapshot": { post: { summary: "Persist metrics snapshot (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "OK" } } } },
    "/browse/metrics/history": { get: { summary: "Snapshot trend", responses: { "200": { description: "OK" } } } },
    "/browse/change-events": { get: { summary: "Field change history (entity_id filter, limit/offset)", responses: { "200": { description: "OK" } } } },
    "/browse/category-growth": { get: { summary: "New entities per category (7d/30d/90d)", responses: { "200": { description: "OK" } } } },
    "/browse/layer-flows": { get: { summary: "Relationship counts between categories", responses: { "200": { description: "OK" } } } },
    "/browse/changelog": { get: { summary: "CHANGELOG passthrough", responses: { "200": { description: "OK" } } } },
    "/export": { get: { summary: "Full dataset dump (jsonl/csv/json)", responses: { "200": { description: "OK" } } } },
    "/export/dumps": { get: { summary: "R2 dump index", responses: { "200": { description: "OK" } } } },
    "/export/dump": { post: { summary: "Upload dump to R2 now (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "OK" }, "501": { description: "R2 unconfigured" } } } },
    "/media/upload": { post: { summary: "Multipart upload to R2 (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "OK" }, "501": { description: "R2 unconfigured" } } } },
    "/media/url": { get: { summary: "Public read-URL helper (?key=)", responses: { "200": { description: "OK" } } } },
    "/agent-runs": { get: { summary: "Recent runs; research-tier key required (limit/offset/?status=)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } } } },
    "/agents/research": { post: { summary: "Research agent (research tier)", security: [{ apiKey: [] }], responses: { "202": { description: "Proposal created" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" }, "429": { description: "Rate limited" } } } },
    "/agents/discover": { post: { summary: "Grounded discovery → proposal (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/enrich": { post: { summary: "Enrichment → proposal (research tier)", security: [{ apiKey: [] }], responses: { "202": { description: "Proposal created" } } } },
    "/agents/enrich-backlog": { post: { summary: "Enrich tag-less entities (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/monitor": { post: { summary: "Monitor stalest entities (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/announcements/scan": { post: { summary: "News scan per trigger kind (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/releases/scan": { post: { summary: "GitHub release watch (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/triggers": { get: { summary: "Monitoring trigger kinds (public)", responses: { "200": { description: "OK" } } } },
    "/agents/summarize": { post: { summary: "Stage summary proposal (research tier)", security: [{ apiKey: [] }], responses: { "202": { description: "Proposal created" } } } },
    "/agents/summarize-backlog": { post: { summary: "Stage missing summaries (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/extract": { post: { summary: "Standalone packet mapping (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/status": { get: { summary: "Provider/model config (public)", responses: { "200": { description: "OK" } } } },
    "/agents/jobs/enqueue": { post: { summary: "Enqueue durable job (research tier)", security: [{ apiKey: [] }], responses: { "202": { description: "Queued" }, "400": { description: "Unknown type" } } } },
    "/agents/jobs": { get: { summary: "Job queue (?status=; research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/jobs/run-next": { post: { summary: "Claim + run oldest queued job (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "Ran or empty" } } } },
    "/agents/lowconf/scan": { post: { summary: "Re-research low-confidence rows (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/conflicts/recheck": { post: { summary: "Counter-evidence for conflicts (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/monitored/recheck": { post: { summary: "Re-verify watched publishes (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agent-runs/{id}/trace": { get: { summary: "Run → proposal → verdict → publish join (research tier)", security: [{ apiKey: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Not found" } } } },
    "/agents/adjacency/reconcile": { post: { summary: "Recompute stored adjacency scores (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "Checked + changed" } } } },
    "/agents/criticality/reconcile": { post: { summary: "Recompute stored criticality scores (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "Checked + changed" } } } },
    "/graph/{entityId}/impact": { get: { summary: "Removal simulation + criticality breakdown", parameters: [{ name: "entityId", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Not found" } } } },
    "/graph/query": { get: { summary: "Multi-root hop-window graph query + benefit rank", parameters: [{ name: "roots", in: "query", required: true, schema: { type: "string" } }, { name: "dir", in: "query", schema: { type: "string" } }, { name: "depth_min", in: "query", schema: { type: "integer" } }, { name: "depth_max", in: "query", schema: { type: "integer" } }, { name: "has_ticker", in: "query", schema: { type: "string" } }, { name: "rank", in: "query", schema: { type: "string" } }], responses: { "200": { description: "Nodes + edges + evidence" }, "400": { description: "No roots" } } } },
    "/browse/bottlenecks": { get: { summary: "Queryable criticality (category, dependents, substitutes)", responses: { "200": { description: "OK" } } } },
    "/browse/substitutes": { get: { summary: "2-hop substitution join (technology=)", responses: { "200": { description: "OK" }, "400": { description: "No technology" } } } },
    "/browse/screener": { get: { summary: "Server-side screen (sort, csv)", responses: { "200": { description: "OK" } } } },
    "/agents/ask": { post: { summary: "NL reasoning → operator + cited answer (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "Answered" } } } },
    "/agents/analyses": { post: { summary: "Save analysis (research tier)", security: [{ apiKey: [] }], responses: { "201": { description: "Saved" } } } },
    "/agents/watchlists": {
      get: { summary: "List watchlists (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } },
      post: { summary: "Save watchlist (research tier)", security: [{ apiKey: [] }], responses: { "201": { description: "Saved" } } },
    },
    "/entities/{id}/evidence": { get: { summary: "Evidence breakdown (quality, independence, recency, agreement)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Not found" } } } },
    "/browse/freshness/backfill": { post: { summary: "Repair NULL research timestamps (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "OK" } } } },
    "/ingestion/research": {
      post: {
        summary: "Submit raw research (propose tier)",
        security: [{ apiKey: [] }],
        responses: { "202": { description: "Proposal created" }, "400": { description: "Sourceless claims rejected" }, "401": { description: "Unauthorized" }, "403": { description: "Forbidden" } },
      },
    },
    "/proposals/{id}/verify": { post: { summary: "Re-run verification (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/proposals": { get: { summary: "List proposals — research-tier key required", security: [{ apiKey: [] }], responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" } } } },
    "/proposals/{id}": { get: { summary: "Proposal + payload (key required)", security: [{ apiKey: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Not found" } } } },
    "/proposals/{id}/approve": { post: { summary: "Materialize full payload (admin; returns report)", security: [{ apiKey: [] }, { bearer: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Published" }, "409": { description: "Proposal closed" } } } },
    "/proposals/{id}/approve-selected": { post: { summary: "Materialize subset (admin, closure rule)", security: [{ apiKey: [] }, { bearer: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Published" }, "400": { description: "Empty selection" }, "409": { description: "Proposal closed" } } } },
    "/proposals/{id}/reject": { post: { summary: "Reject, revert auto-publish (admin)", security: [{ apiKey: [] }, { bearer: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "409": { description: "Proposal closed" } } } },
    "/webhooks/subscribe": {
      post: {
        summary: "Subscribe (propose tier)",
        security: [{ apiKey: [] }],
        responses: { "201": { description: "Created" }, "400": { description: "Empty/unknown event types" } },
      },
    },
    "/webhooks/mine": { post: { summary: "Self-serve subscription lookup (propose tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/webhooks": { get: { summary: "All subscriptions, secrets masked (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "OK" } } } },
    "/webhooks/deliveries": { get: { summary: "Delivery log (?status=; admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "OK" } } } },
    "/webhooks/deliveries/{id}/replay": { post: { summary: "Re-fire failed delivery (admin)", security: [{ apiKey: [] }, { bearer: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "404": { description: "Not found" } } } },
    "/browse/search/suggest": { get: { summary: "Prefix autocomplete", parameters: [{ name: "q", in: "query", required: true, schema: { type: "string" } }, { name: "limit", in: "query", schema: { type: "integer" } }], responses: { "200": { description: "Suggestions" } } } },
    "/browse/embeddings/backfill": { post: { summary: "Backfill entity embeddings (publish tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" }, "501": { description: "No vector/embedding provider" } } } },
    "/webhooks/events": { get: { summary: "Event catalogue (public)", responses: { "200": { description: "OK" } } } },
    "/keys": {
      get: { summary: "List keys (admin)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } },
      post: { summary: "Issue key (admin)", security: [{ apiKey: [] }], responses: { "201": { description: "Created" } } },
    },
    "/keys/{id}/usage": { get: { summary: "Per-endpoint usage (own key or admin)", security: [{ apiKey: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" }, "403": { description: "Forbidden" } } } },
    "/keys/request": { post: { summary: "Self-serve key request (public)", responses: { "202": { description: "Queued" }, "429": { description: "Too many requests" } } } },
    "/keys/requests": { get: { summary: "Request queue (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "OK" } } } },
    "/keys/orgs": {
      get: { summary: "List orgs (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "200": { description: "OK" } } },
      post: { summary: "Create org (admin)", security: [{ apiKey: [] }, { bearer: [] }], responses: { "201": { description: "Created" } } },
    },
    "/keys/{id}": {
      delete: { summary: "Revoke key (admin)", security: [{ apiKey: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OK" } } },
    },
  },
};

openapiRouter.get("/openapi.json", (c) => c.json(doc));
