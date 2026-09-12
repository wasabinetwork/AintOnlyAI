import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ url, fetch }) => {
  const q = url.searchParams.get("q") ?? "";
  const category = url.searchParams.get("category") ?? "";
  let results: Entity[];
  if (q) {
    const r = await apiGet<{ results: Entity[] }>(
      `/api/v1/browse/search?q=${encodeURIComponent(q)}`,
      fetch,
    );
    results = r.results;
  } else if (category) {
    const r = await apiGet<{ results: Entity[] }>(
      `/api/v1/entities?category=${encodeURIComponent(category)}`,
      fetch,
    );
    results = r.results;
  } else {
    // Bare /search is the Explore view: show recently updated entities,
    // curated only (thin rows filtered, same rule as homepage/directory).
    const r = await apiGet<{ results: Entity[] }>(
      "/api/v1/entities?sort=recent&limit=200",
      fetch,
    );
    results = r.results.filter((e) => (e.categories ?? []).length > 0).slice(0, 50);
  }
  return { q, category, results };
};
