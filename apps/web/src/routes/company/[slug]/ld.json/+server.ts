import type { RequestHandler } from "./$types";
import { json } from "@sveltejs/kit";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const GET: RequestHandler = async ({ params, fetch }) => {
  try {
    const slug = params.slug.toLowerCase().trim();
    const e = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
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
    // Return (don't throw): lets us set no-store so browsers never cache
    // a transient 404 served during a deploy window.
    return json({ message: "Entity not found" }, { status: 404, headers: { "cache-control": "no-store" } });
  }
};
