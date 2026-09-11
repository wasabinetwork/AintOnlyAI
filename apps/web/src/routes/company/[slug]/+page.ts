import { error, redirect } from "@sveltejs/kit";
import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

// Legacy shim: canonical URLs are /{type}/{slug}. Resolves the slug to its
// type and 301s (preserves indexed/shared /company/* links forever).
export const load: PageLoad = async ({ params, fetch }) => {
  try {
    const slug = params.slug.toLowerCase().trim();
    const entity = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
    throw redirect(301, `/${entity.type}/${slug}`);
  } catch (e) {
    if (e && typeof e === "object" && "status" in e && (e as any).status >= 300 && (e as any).status < 400) throw e;
    throw error(404, "Entity not found");
  }
};
