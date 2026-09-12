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
      "Agent-native knowledge graph of AI infrastructure. Reads are public; writes are tiered (read/research/propose/admin).",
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
        summary: "Delete entity FK-safe (admin)",
        security: [{ apiKey: [] }, { bearer: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Deleted" } },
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
        summary: "Keyword search (type/category/verified filters)",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "type", in: "query", schema: { type: "string" } },
          { name: "category", in: "query", schema: { type: "string" } },
          { name: "verified", in: "query", schema: { type: "string", enum: ["1"] } },
          { name: "limit", in: "query", schema: { type: "integer" } },
        ],
        responses: { "200": { description: "Results" } },
      },
    },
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
    "/browse/change-events": { get: { summary: "Field change history (entity_id filter)", responses: { "200": { description: "OK" } } } },
    "/export": { get: { summary: "Full dataset dump (jsonl/csv/json)", responses: { "200": { description: "OK" } } } },
    "/agents/research": { post: { summary: "Research agent (research tier)", security: [{ apiKey: [] }], responses: { "202": { description: "Proposal created" } } } },
    "/agents/discover": { post: { summary: "Discovery agent (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/monitor": { post: { summary: "Monitor stalest entities (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/announcements/scan": { post: { summary: "News scan (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/summarize": { post: { summary: "Entity summaries (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/agents/extract": { post: { summary: "Standalone packet mapping (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/proposals/{id}/verify": { post: { summary: "Re-run verification (research tier)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } } },
    "/proposals": { get: { summary: "List proposals (status filter)", responses: { "200": { description: "OK" } } } },
    "/keys": {
      get: { summary: "List keys (admin)", security: [{ apiKey: [] }], responses: { "200": { description: "OK" } } },
      post: { summary: "Issue key (admin)", security: [{ apiKey: [] }], responses: { "201": { description: "Created" } } },
    },
  },
};

openapiRouter.get("/openapi.json", (c) => c.json(doc));
