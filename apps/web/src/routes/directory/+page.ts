import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ fetch }) => {
  const [cats, all, gaps] = await Promise.all([
    apiGet<{ results: { category: string; count: number; color?: string; label?: string }[] }>(
      "/api/v1/browse/categories",
      fetch,
    ),
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=recent&limit=100&hide_stubs=1", fetch),
    apiGet<{
      orphans: { count: number; sample: { slug: string; name: string; type: string }[] };
      unverified_claims: { count: number };
    }>("/api/v1/browse/queues?limit=8", fetch).catch(() => ({
      orphans: { count: 0, sample: [] },
      unverified_claims: { count: 0 },
    })),
  ]);
  return { categories: cats.results, entities: all.results, gaps };
};
