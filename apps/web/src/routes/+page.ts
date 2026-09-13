import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ fetch }) => {
  const [recent, connected, cats, created, growth, papers, flows, news] = await Promise.all([
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=recent&limit=8&hide_stubs=1", fetch),
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=connections&limit=8", fetch),
    apiGet<{ results: { category: string; count: number }[] }>("/api/v1/browse/categories", fetch),
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=created&limit=8", fetch),
    apiGet<{ results: { category: string; count: number }[] }>(
      "/api/v1/browse/category-growth?window=30d",
      fetch,
    ),
    apiGet<{ results: Entity[] }>("/api/v1/entities?type=paper&sort=created&limit=6", fetch),
    apiGet<{ results: { from: string; to: string; count: number }[] }>(
      "/api/v1/browse/layer-flows",
      fetch,
    ).catch(() => ({ results: [] })),
    apiGet<{
      results: { id: string; type: string; entity_id: string | null; payload: any; created_at: string }[];
    }>("/api/v1/browse/events?format=json&limit=8", fetch).catch(() => ({ results: [] })),
  ]);
  return {
    // hide_stubs=1 keeps thin rows out server-side (single source of truth).
    recent: recent.results,
    connected: connected.results,
    categories: cats.results,
    discovered: created.results,
    growth: growth.results,
    papers: papers.results,
    flows: flows.results,
    news: news.results,
  };
};
