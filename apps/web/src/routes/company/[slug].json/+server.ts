import type { RequestHandler } from "./$types";
import { json, error } from "@sveltejs/kit";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const GET: RequestHandler = async ({ params, fetch }) => {
  try {
    const entity = await apiGet<Entity>(`/api/v1/entities/${params.slug}`, fetch);
    return json(entity);
  } catch {
    throw error(404, "Entity not found");
  }
};
