import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ fetch }) => {
  const [recent, connected, cats] = await Promise.all([
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=recent&limit=8", fetch),
    apiGet<{ results: Entity[] }>("/api/v1/entities?sort=connections&limit=8", fetch),
    apiGet<{ results: { category: string; count: number }[] }>("/api/v1/browse/categories", fetch),
  ]);
  return {
    recent: recent.results,
    connected: connected.results,
    categories: cats.results,
  };
};
