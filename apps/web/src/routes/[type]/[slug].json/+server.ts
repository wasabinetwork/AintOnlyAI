import type { RequestHandler } from "./$types";
import { json, redirect } from "@sveltejs/kit";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

// Machine-readable entity record. Base shape is the bare entity (compat);
// ?include=relationships,claims,sources,graph embeds the human page's full
// context for agents that want it in one fetch.
export const GET: RequestHandler = async ({ params, url, fetch }) => {
  try {
    const slug = params.slug.toLowerCase().trim();
    const entity = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
    if (entity.type !== params.type) {
      throw redirect(301, `/${entity.type}/${slug}.json`);
    }
    const include = new Set((url.searchParams.get("include") ?? "").split(",").map((s) => s.trim()).filter(Boolean));
    if (include.size === 0) return json(entity);
    const out: Record<string, unknown> = { ...entity };
    const jobs: Promise<void>[] = [];
    if (include.has("relationships")) {
      jobs.push(
        apiGet<{ results: unknown[] }>(`/api/v1/entities/${slug}/relationships`, fetch)
          .then((r) => {
            out.relationships = r.results;
          })
          .catch(() => {}),
      );
    }
    if (include.has("claims")) {
      jobs.push(
        apiGet<{ results: unknown[] }>(`/api/v1/entities/${slug}/claims`, fetch)
          .then((r) => {
            out.claims = r.results;
          })
          .catch(() => {}),
      );
    }
    if (include.has("graph")) {
      jobs.push(
        apiGet<unknown>(`/api/v1/graph/${entity.id}?depth=2`, fetch)
          .then((g) => {
            out.graph = g;
          })
          .catch(() => {}),
      );
    }
    if (include.has("sources")) {
      jobs.push(
        apiGet<{ results: unknown[] }>(`/api/v1/entities/${slug}/claims`, fetch)
          .then((r) => {
            const seen = new Map<string, unknown>();
            for (const c of r.results as any[]) {
              for (const s of c.sources ?? []) if (s?.url && !seen.has(s.url)) seen.set(s.url, s);
            }
            out.sources = [...seen.values()];
          })
          .catch(() => {}),
      );
    }
    await Promise.all(jobs);
    return json(out);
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
