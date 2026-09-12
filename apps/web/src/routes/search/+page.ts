import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ url, fetch }) => {
  const q = url.searchParams.get("q") ?? "";
  const category = url.searchParams.get("category") ?? "";
  const verified = url.searchParams.get("verified") === "1";
  const v = verified ? "&verified=1" : "";
  let results: Entity[];
  if (q) {
    const r = await apiGet<{ results: Entity[] }>(
      `/api/v1/browse/search?q=${encodeURIComponent(q)}${v}`,
      fetch,
    );
    results = r.results;
  } else if (category) {
    const r = await apiGet<{ results: Entity[] }>(
      `/api/v1/entities?category=${encodeURIComponent(category)}${v}`,
      fetch,
    );
    results = r.results;
  } else {
    // Bare /search is the Explore view: show recently updated entities,
    // curated only (server-side quarantine).
    const r = await apiGet<{ results: Entity[] }>(
      `/api/v1/entities?sort=recent&limit=50&hide_stubs=1${v}`,
      fetch,
    );
    results = r.results;
  }
  return { q, category, verified, results };
};
