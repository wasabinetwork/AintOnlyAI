import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ url, fetch }) => {
  const category = url.searchParams.get("category") ?? "";
  const [entities, crit, cats] = await Promise.all([
    apiGet<{ results: Entity[] }>(
      `/api/v1/entities?limit=200${category ? `&category=${encodeURIComponent(category)}` : ""}`,
      fetch,
    ),
    apiGet<{ results: { id: string; dependents: number; customers: number }[] }>(
      "/api/v1/browse/criticality?limit=100",
      fetch,
    ).catch(() => ({ results: [] })),
    apiGet<{ results: { category: string; count: number }[] }>(
      "/api/v1/browse/categories",
      fetch,
    ).catch(() => ({ results: [] })),
  ]);
  const dep = new Map(crit.results.map((r) => [r.id, r]));
  return {
    category,
    categories: cats.results,
    rows: entities.results.map((e) => ({
      slug: e.slug,
      name: e.name,
      type: e.type,
      ticker: e.ticker ?? "",
      adjacency: e.ai_adjacency_score ?? null,
      criticality: e.criticality_score ?? null,
      dependents: dep.get(e.id)?.dependents ?? 0,
      customers: dep.get(e.id)?.customers ?? 0,
    })),
  };
};
