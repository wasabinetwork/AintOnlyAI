import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ fetch }) => {
  const [recent, connected, cats, created, growth, papers] = await Promise.all([
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=recent&limit=20", fetch),
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=connections&limit=8", fetch),
    apiGet<{ results: { category: string; count: number }[] }>("/api/v1/browse/categories", fetch),
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=created&limit=8", fetch),
    apiGet<{ results: { category: string; count: number }[] }>(
      "/api/v1/browse/category-growth?window=30d",
      fetch,
    ),
    apiGet<{ results: Entity[] }>("/api/v1/entities?type=paper&sort=created&limit=6", fetch),
  ]);
  return {
    // Thin rows (no categories) polluted this block after bulk approvals —
    // filter to curated entities only.
    recent: recent.results.filter((e) => (e.categories ?? []).length > 0).slice(0, 8),
    connected: connected.results,
    categories: cats.results,
    discovered: created.results,
    growth: growth.results,
    papers: papers.results,
  };
};
