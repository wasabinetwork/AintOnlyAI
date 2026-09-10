import { error } from "@sveltejs/kit";
import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity, Relationship, Claim } from "@aintonlyai/shared";

export const load: PageLoad = async ({ params, fetch }) => {
  try {
    const slug = params.slug.toLowerCase().trim();
    const entity = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
    const [rels, clms] = await Promise.all([
      apiGet<{ results: Relationship[] }>(`/api/v1/entities/${slug}/relationships`, fetch),
      apiGet<{ results: Claim[] }>(`/api/v1/entities/${slug}/claims`, fetch),
    ]);
    return { entity, relationships: rels.results, claims: clms.results };
  } catch {
    throw error(404, "Entity not found");
  }
};
