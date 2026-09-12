import { error, redirect } from "@sveltejs/kit";
import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity, Relationship, Claim } from "@aintonlyai/shared";

export const load: PageLoad = async ({ params, fetch }) => {
  const slug = params.slug.toLowerCase().trim();
  let entity: Entity;
  try {
    entity = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
  } catch {
    // Only a genuine entity-miss is a 404. Sub-fetch failures below surface
    // as 500s so a sick endpoint can never again disguise itself as missing
    // data (see: claims outage rendering every page "not found").
    throw error(404, "Entity not found");
  }
  // Canonical URLs are /{type}/{slug}: wrong-type URLs 301 to canonical
  // (e.g. /company/h100 -> /product/h100).
  if (entity.type !== params.type) {
    throw redirect(301, `/${entity.type}/${slug}`);
  }
  try {
    const [rels, clms, graph, hist] = await Promise.all([
      apiGet<{ results: Relationship[] }>(`/api/v1/entities/${slug}/relationships`, fetch),
      apiGet<{ results: Claim[] }>(`/api/v1/entities/${slug}/claims`, fetch),
      apiGet<{ nodes: Entity[]; edges: { subject_id: string; predicate: string; object_id: string }[] }>(
        `/api/v1/graph/${entity.id}?depth=2`,
        fetch,
      ).catch(() => ({ nodes: [], edges: [] })),
      apiGet<{ results: { field: string; old_value: unknown; new_value: unknown; created_at: string }[] }>(
        `/api/v1/browse/change-events?entity_id=${entity.id}&limit=30`,
        fetch,
      ).catch(() => ({ results: [] })),
    ]);
    return { entity, relationships: rels.results, claims: clms.results, graph, history: hist.results };
  } catch (e) {
    throw error(500, e instanceof Error ? e.message : "Failed to load entity data");
  }
};
