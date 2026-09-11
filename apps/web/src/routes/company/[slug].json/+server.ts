import type { RequestHandler } from "./$types";
import { json } from "@sveltejs/kit";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const GET: RequestHandler = async ({ params, fetch }) => {
  try {
    const slug = params.slug.toLowerCase().trim();
    const entity = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
    return json(entity);
  } catch {
    // Return (don't throw): lets us set no-store so browsers never cache
    // a transient 404 served during a deploy window.
    return json({ message: "Entity not found" }, { status: 404, headers: { "cache-control": "no-store" } });
  }
};
