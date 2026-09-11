import { error, redirect } from "@sveltejs/kit";
import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity, Relationship, Claim } from "@aintonlyai/shared";

export const load: PageLoad = async ({ params, fetch }) => {
  try {
    const slug = params.slug.toLowerCase().trim();
    const entity = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
    // Canonical URLs are /{type}/{slug}: wrong-type URLs 301 to canonical
    // (e.g. /company/h100 -> /product/h100).
    if (entity.type !== params.type) {
      throw redirect(301, `/${entity.type}/${slug}`);
    }
    const [rels, clms, graph] = await Promise.all([
      apiGet<{ results: Relationship[] }>(`/api/v1/entities/${slug}/relationships`, fetch),
      apiGet<{ results: Claim[] }>(`/api/v1/entities/${slug}/claims`, fetch),
      apiGet<{ nodes: Entity[]; edges: { subject_id: string; predicate: string; object_id: string }[] }>(
        `/api/v1/graph/${entity.id}?depth=2`,
        fetch,
      ).catch(() => ({ nodes: [], edges: [] })),
    ]);
    return { entity, relationships: rels.results, claims: clms.results, graph };
  } catch (e) {
    if (e && typeof e === "object" && "status" in e && (e as any).status >= 300 && (e as any).status < 400) throw e;
    throw error(404, "Entity not found");
  }
};
