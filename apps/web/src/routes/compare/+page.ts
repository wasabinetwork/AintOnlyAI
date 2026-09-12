import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const load: PageLoad = async ({ url, fetch }) => {
  const slugs = [url.searchParams.get("a"), url.searchParams.get("b"), url.searchParams.get("c"), url.searchParams.get("d")].filter(
    (s): s is string => !!s,
  ).slice(0, 4);
  const cols = await Promise.all(
    slugs.map(async (slug) => {
      try {
        const entity = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
        const [rels, clms] = await Promise.all([
          apiGet<{ results: unknown[] }>(`/api/v1/entities/${slug}/relationships`, fetch).catch(() => ({ results: [] })),
          apiGet<{ results: { verified?: boolean }[] }>(`/api/v1/entities/${slug}/claims`, fetch).catch(() => ({ results: [] })),
        ]);
        return {
          slug,
          entity,
          relationships: rels.results.length,
          claims: clms.results.length,
          verified: clms.results.filter((x) => x.verified).length,
          error: null as string | null,
        };
      } catch {
        return { slug, entity: null, relationships: 0, claims: 0, verified: 0, error: "not found" };
      }
    }),
  );
  return { cols };
};
