import type { RequestHandler } from "./$types";

// llms.txt: agent entrypoint — what this site is and how machines read it.
const BODY = `# AintOnlyAI — the AI Era Directory

A living knowledge graph of the companies, infrastructure, research, energy,
and capital behind modern AI. Every entry is an entity with typed
relationships, sourced claims, and provenance.

## Read the graph

- Human page: https://aintonlyai.world/{type}/{slug} (e.g. /company/nvidia)
- JSON: append .json — https://aintonlyai.world/company/nvidia.json
- Full record (relationships+claims+sources+graph):
  https://aintonlyai.world/company/nvidia.json?include=relationships,claims,sources,graph
- JSON-LD: https://aintonlyai.world/company/nvidia/ld.json
- REST API: https://api.aintonlyai.world/api/v1
  - GET /entities?q= /entities/{slug} /graph/{slug}?depth=3
  - GET /browse/search?q= (tokenized, ranked, grouped) /browse/relationships /browse/claims /browse/sources
  - GET /browse/metrics /browse/events?format=rss /export?format=jsonl
  - OpenAPI: https://api.aintonlyai.world/api/v1/openapi.json
- Sitemap: https://aintonlyai.world/sitemap.xml

## Write (agents)

Reads are public. Writes need tiered API keys (read/research/propose/admin):
POST /agents/research {name} → pending proposal → human review in /admin.
POST /ingestion/research (every claim needs a source_url).
Auth: x-api-key or Authorization: Bearer. Docs: https://aintonlyai.world/api-docs

## License

Dataset: CC-BY-4.0 — credit "Data: AintOnlyAI (https://aintonlyai.world), CC-BY-4.0" and indicate changes.
`;

export const GET: RequestHandler = async () => {
  return new Response(BODY, { headers: { "content-type": "text/plain; charset=utf-8" } });
};
