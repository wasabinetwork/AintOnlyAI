import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ fetch }) => {
  const [cats, all] = await Promise.all([
    apiGet<{ results: { category: string; count: number }[] }>(
      "/api/v1/browse/categories",
      fetch,
    ),
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=recent&limit=200", fetch),
  ]);
  // Thin rows (no categories) stay out of the default listing (same rule as
  // the homepage) so stubs don't lead the directory.
  const curated = all.results.filter((e) => (e.categories ?? []).length > 0);
  return { categories: cats.results, entities: curated.slice(0, 100) };
};
