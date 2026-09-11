import type { RequestHandler } from "./$types";
import { json, redirect } from "@sveltejs/kit";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

// Legacy shim for /company/:slug/ld.json → canonical /{type}/:slug/ld.json.
export const GET: RequestHandler = async ({ params, fetch }) => {
  try {
    const slug = params.slug.toLowerCase().trim();
    const entity = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
    throw redirect(301, `/${entity.type}/${slug}/ld.json`);
  } catch (e) {
    if (e && typeof e === "object" && "status" in e && (e as any).status >= 300 && (e as any).status < 400) throw e;
    return json({ message: "Entity not found" }, { status: 404, headers: { "cache-control": "no-store" } });
  }
};
