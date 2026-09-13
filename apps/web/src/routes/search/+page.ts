import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ url, fetch }) => {
  const q = url.searchParams.get("q") ?? "";
  const category = url.searchParams.get("category") ?? "";
  const type = url.searchParams.get("type") ?? "";
  const sort = url.searchParams.get("sort") ?? "";
  const verified = url.searchParams.get("verified") === "1";
  const extra = `${type ? `&type=${encodeURIComponent(type)}` : ""}${sort ? `&sort=${encodeURIComponent(sort)}` : ""}${verified ? "&verified=1" : ""}`;
  let results: Entity[];
  let groups: Record<string, any[]> | null = null;
  if (q) {
    const r = await apiGet<{ results: Entity[]; groups?: Record<string, any[]> }>(
      `/api/v1/browse/search?q=${encodeURIComponent(q)}${extra}`,
      fetch,
    );
    results = r.results;
    groups = r.groups ?? null;
  } else if (category) {
    const r = await apiGet<{ results: Entity[] }>(
      `/api/v1/entities?category=${encodeURIComponent(category)}${type ? `&type=${encodeURIComponent(type)}` : ""}${verified ? "&verified=1" : ""}`,
      fetch,
    );
    results = r.results;
  } else {
    // Bare /search is the Explore view: show recently updated entities,
    // curated only (server-side quarantine).
    const r = await apiGet<{ results: Entity[] }>(
      `/api/v1/entities?sort=recent&limit=50&hide_stubs=1${verified ? "&verified=1" : ""}`,
      fetch,
    );
    results = r.results;
  }
  const cats = await apiGet<{ results: { category: string; count: number }[] }>(
    "/api/v1/browse/categories",
    fetch,
  ).catch(() => ({ results: [] as { category: string; count: number }[] }));
  return { q, category, type, sort, verified, results, groups, categories: cats.results };
};
