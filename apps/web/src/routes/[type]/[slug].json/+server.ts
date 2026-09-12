import type { RequestHandler } from "./$types";
import { json, redirect } from "@sveltejs/kit";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

export const GET: RequestHandler = async ({ params, fetch }) => {
  try {
    const slug = params.slug.toLowerCase().trim();
    const entity = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
    if (entity.type !== params.type) {
      throw redirect(301, `/${entity.type}/${slug}.json`);
    }
    return json(entity);
  } catch (e) {
    if (e && typeof e === "object" && "status" in e && (e as any).status >= 300 && (e as any).status < 400) throw e;
    const msg = e instanceof Error ? e.message : "";
    // Genuine entity-miss (API 404) stays 404; anything else is an outage.
    if (/failed: 404\b/.test(msg)) {
      return json({ message: "Entity not found" }, { status: 404, headers: { "cache-control": "no-store" } });
    }
    return json({ message: "Upstream API error", detail: msg }, { status: 502, headers: { "cache-control": "no-store" } });
  }
};
