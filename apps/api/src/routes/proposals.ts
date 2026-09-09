import { Hono } from "hono";
import { eq, and } from "drizzle-orm";
import { randomUUID } from "crypto";
import { db } from "../db";
import { proposals, entities, relationships, claims, sources, agentRuns } from "../db/schema";
import { emitEvent } from "../lib/events";
import { protect } from "../lib/auth";

export const proposalsRouter = new Hono();

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

// Materialize a proposal's payload into the canonical DB.
// Accepts agent-style payloads: entities/relationships/claims referenced by slug,
// and claims/sources carrying URLs (sources are created on the fly).
export async function materialize(payload: any) {
  const idBySlug = new Map<string, string>();
  const usedIds = new Set<string>();

  // 1. entities
  for (const e of payload?.entities ?? []) {
    if (!e?.name) continue;
    const slug = e.slug ?? slugify(e.name);
    if (idBySlug.has(slug)) continue;
    let id = slug;
    while (usedIds.has(id)) id = `${slug}-${randomUUID().slice(0, 6)}`;
    usedIds.add(id);
    idBySlug.set(slug, id);
    await db
      .insert(entities)
      .values({
        id,
        type: (e.type ?? "company") as any,
        name: e.name,
        slug,
        aliases: e.aliases ?? [],
        description: e.description ?? "",
        website: e.website ?? "",
        country: e.country ?? "",
        founded: e.founded ?? null,
        status: e.status ?? "active",
        categories: e.categories ?? [],
        tags: e.tags ?? [],
        metrics: e.metrics ?? {},
        confidence: String(e.confidence ?? "0.5"),
        aiAdjacencyScore: e.ai_adjacency_score ?? null,
        ticker: e.ticker ?? null,
      })
      .onConflictDoNothing();
    await emitEvent("entity.created", id, { name: e.name });
  }

  // 2. sources
  const sourceByUrl = new Map<string, string>();
  for (const s of payload?.sources ?? []) {
    if (!s?.url) continue;
    if (sourceByUrl.has(s.url)) continue;
    const sid = `src_${randomUUID().slice(0, 10)}`;
    await db
      .insert(sources)
      .values({
        id: sid,
        type: (s.type ?? "web") as any,
        title: s.title ?? "",
        url: s.url,
        publisher: s.publisher ?? "",
        reliability: String(s.reliability ?? "0.7"),
      })
      .onConflictDoNothing();
    sourceByUrl.set(s.url, sid);
    await emitEvent("source.added", null, { url: s.url });
  }

  // Ensure any referenced slug has a corresponding entity row (LLM payloads may
  // reference relationship/claim targets that were not listed in `entities`).
  async function ensureEntity(slug: string | undefined): Promise<string | undefined> {
    if (!slug) return undefined;
    if (idBySlug.has(slug)) return idBySlug.get(slug);
    // Reuse an entity that already owns this slug (seed import or prior run).
    const [existing] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(eq(entities.slug, slug))
      .limit(1);
    if (existing) {
      idBySlug.set(slug, existing.id);
      return existing.id;
    }
    const id = slug;
    await db
      .insert(entities)
      .values({
        id,
        type: "company",
        name: slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        slug,
        aliases: [],
        description: "",
        website: "",
        country: "",
        founded: null,
        status: "active",
        categories: [],
        tags: [],
        confidence: "0.4",
      })
      .onConflictDoNothing();
    emitEvent("entity.created", id, { name: slug, stub: true });
    idBySlug.set(slug, id);
    return id;
  }

  // 3. relationships (slug-based)
  for (const r of payload?.relationships ?? []) {
    const subjectId = await ensureEntity(r.subject_slug ?? r.subject_id);
    const objectId = await ensureEntity(r.object_slug ?? r.object_id);
    if (!subjectId || !objectId) continue;
    await db
      .insert(relationships)
      .values({
        id: r.id ?? `rel_${randomUUID()}`,
        subjectId,
        predicate: r.predicate,
        objectId,
        confidence: String(r.confidence ?? "0.5"),
        sourceIds: [],
        validFrom: r.valid_from ?? null,
        validTo: r.valid_to ?? null,
      })
      .onConflictDoNothing();
    await emitEvent("relationship.created", subjectId, {
      object_id: objectId,
      predicate: r.predicate,
    });
  }

  // 4. claims (slug-based, with source URLs)
  for (const c of payload?.claims ?? []) {
    const subjectId = await ensureEntity(c.subject_slug ?? c.subject_id);
    if (!subjectId) continue;
    const objectId = await ensureEntity(c.object_slug ?? c.object_id);
    const sourceIds = (c.source_urls ?? c.source_ids ?? [])
      .map((u: string) => sourceByUrl.get(u) ?? u)
      .filter(Boolean);
    await db
      .insert(claims)
      .values({
        id: c.id ?? `clm_${randomUUID()}`,
        subjectEntityId: subjectId,
        predicate: c.predicate ?? "ENABLES",
        objectEntityId: objectId ?? null,
        objectText: c.object_text ?? null,
        statement: c.statement ?? "",
        confidence: String(c.confidence ?? "0.6"),
        verified: c.verified ?? false,
        sourceIds,
      })
      .onConflictDoNothing();
    await emitEvent("claim.created", subjectId, { statement: c.statement });
  }
}

proposalsRouter.get("/", async (c) => {
  const status = c.req.query("status");
  const rows = await db
    .select()
    .from(proposals)
    .where(status ? eq(proposals.status, status) : undefined)
    .limit(200);
  return c.json({ count: rows.length, results: rows });
});

proposalsRouter.get("/:id", async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json(row);
});

proposalsRouter.post("/:id/approve", protect(), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  if (row.status === "approved" || row.status === "published") {
    return c.json({ id, status: row.status });
  }
  await materialize(row.payload);
  await db
    .update(proposals)
    .set({ status: "published", reviewedAt: new Date() })
    .where(eq(proposals.id, id));
  return c.json({ id, status: "published" });
});

proposalsRouter.post("/:id/reject", protect(), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  await db
    .update(proposals)
    .set({ status: "rejected", reviewedAt: new Date() })
    .where(and(eq(proposals.id, id)));
  return c.json({ id, status: "rejected" });
});

// ---- agent run log (read) ----
export const agentRunsRouter = new Hono();

agentRunsRouter.get("/", async (c) => {
  const rows = await db.select().from(agentRuns).orderBy(agentRuns.startedAt).limit(100);
  return c.json({ count: rows.length, results: rows.reverse() });
});
