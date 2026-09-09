import type { RequestHandler } from "./$types";
import { json, error } from "@sveltejs/kit";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const GET: RequestHandler = async ({ params, fetch }) => {
  try {
    const e = await apiGet<Entity>(`/api/v1/entities/${params.slug}`, fetch);
    const ld = {
      "@context": "https://schema.org",
      "@type": "Organization",
      identifier: e.id,
      name: e.name,
      description: e.description,
      url: e.website || undefined,
      additionalType: e.type,
      areaServed: e.country || undefined,
      keywords: e.categories.join(", "),
      ...(e.ai_adjacency_score ? { interactionStatistic: e.ai_adjacency_score } : {}),
    };
    return json(ld);
  } catch {
    throw error(404, "Entity not found");
  }
};
