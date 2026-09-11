import type { RequestHandler } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

const BASE = "https://aintonlyai.world";

// Sitemap over canonical /{type}/{slug} URLs (plus top-level sections).
export const GET: RequestHandler = async ({ fetch }) => {
  const { results } = await apiGet<{ results: Entity[] }>(
    "/api/v1/entities?limit=200",
    fetch,
  ).catch(() => ({ results: [] as Entity[] }));
  const urls = [
    "",
    "/search",
    "/directory",
    "/metrics",
    ...results.map((e) => `/${e.type}/${e.slug}`),
  ];
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map((u) => `  <url><loc>${BASE}${u}</loc></url>`),
    "</urlset>",
  ].join("\n");
  return new Response(xml, { headers: { "content-type": "application/xml" } });
};
