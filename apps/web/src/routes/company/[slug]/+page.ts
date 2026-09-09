import { error } from "@sveltejs/kit";
import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity, Relationship, Claim } from "@aintonlyai/shared";

export const load: PageLoad = async ({ params, fetch }) => {
  try {
    const entity = await apiGet<Entity>(`/api/v1/entities/${params.slug}`, fetch);
    const [rels, clms] = await Promise.all([
      apiGet<{ results: Relationship[] }>(`/api/v1/entities/${params.slug}/relationships`, fetch),
      apiGet<{ results: Claim[] }>(`/api/v1/entities/${params.slug}/claims`, fetch),
    ]);
    return { entity, relationships: rels.results, claims: clms.results };
  } catch (e) {
    throw error(404, "Entity not found");
  }
};
