import type { RequestHandler } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

const BASE = "https://aintonlyai.world";

// Sitemap over canonical /{type}/{slug} URLs (plus top-level sections).
// Paginates to exhaustion (no cap); stubs excluded; lastmod from updated_at.
export const GET: RequestHandler = async ({ fetch }) => {
  const results: Entity[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = await apiGet<{ results: Entity[] }>(
      `/api/v1/entities?limit=200&offset=${offset}&hide_stubs=1`,
      fetch,
    ).catch(() => ({ results: [] as Entity[] }));
    results.push(...page.results);
    if (page.results.length < 200) break;
  }
  const sections = ["", "/search", "/directory", "/ecosystem", "/screener", "/compare", "/metrics", "/status", "/api-docs", "/export"];
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sections.map((u) => `  <url><loc>${BASE}${u}</loc></url>`),
    ...results.map(
      (e) =>
        `  <url><loc>${BASE}/${e.type}/${e.slug}</loc>${e.updated_at ? `<lastmod>${String(e.updated_at).slice(0, 10)}</lastmod>` : ""}</url>`,
    ),
    "</urlset>",
  ].join("\n");
  return new Response(xml, { headers: { "content-type": "application/xml" } });
};
