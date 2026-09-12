import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ fetch }) => {
  const [cats, all] = await Promise.all([
    apiGet<{ results: { category: string; count: number }[] }>(
      "/api/v1/browse/categories",
      fetch,
    ),
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=recent&limit=100&hide_stubs=1", fetch),
  ]);
  return { categories: cats.results, entities: all.results };
};
