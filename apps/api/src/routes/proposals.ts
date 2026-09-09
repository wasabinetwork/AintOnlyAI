import { Hono } from "hono";
import { eq, and } from "drizzle-orm";
import { randomUUID } from "crypto";
import { db } from "../db";
import { proposals, entities, relationships, claims } from "../db/schema";
import { emitEvent } from "../lib/events";
import { protect } from "../lib/auth";
import { serializeEntity } from "../lib/serialize";
import type { EntityType } from "@aintonlyai/shared";

export const proposalsRouter = new Hono();

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

// Best-effort materialization of a proposal's payload into the canonical DB.
async function materialize(payload: any) {
  const idBySlug = new Map<string, string>();
  const ents: any[] = payload?.entities ?? [];
  for (const e of ents) {
    if (!e?.name) continue;
    const slug = e.slug ?? slugify(e.name);
    const id = e.id ?? slug;
    idBySlug.set(slug, id);
    await db
      .insert(entities)
      .values({
        id,
        type: (e.type ?? "company") as EntityType,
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
        confidence: e.confidence ?? "0",
        aiAdjacencyScore: e.ai_adjacency_score ?? null,
        ticker: e.ticker ?? null,
      })
      .onConflictDoNothing();
    await emitEvent("entity.created", id, { name: e.name });
  }

  const rels: any[] = payload?.relationships ?? [];
  for (const r of rels) {
    const subjectId = r.subject_id ?? idBySlug.get(r.subject_slug);
    const objectId = r.object_id ?? idBySlug.get(r.object_slug);
    if (!subjectId || !objectId) continue;
    await db
      .insert(relationships)
      .values({
        id: r.id ?? `rel_${randomUUID()}`,
        subjectId,
        predicate: r.predicate,
        objectId,
        confidence: r.confidence ?? "0.5",
        sourceIds: r.source_ids ?? [],
        validFrom: r.valid_from ?? null,
        validTo: r.valid_to ?? null,
      })
      .onConflictDoNothing();
    await emitEvent("relationship.created", subjectId, { object_id: objectId, predicate: r.predicate });
  }

  const cl: any[] = payload?.claims ?? [];
  for (const clm of cl) {
    const subjectId = clm.subject_entity_id ?? idBySlug.get(clm.subject_slug);
    if (!subjectId) continue;
    await db
      .insert(claims)
      .values({
        id: clm.id ?? `clm_${randomUUID()}`,
        subjectEntityId: subjectId,
        predicate: clm.predicate,
        objectEntityId: clm.object_entity_id ?? (clm.object_slug ? idBySlug.get(clm.object_slug) : null),
        objectText: clm.object_text ?? null,
        statement: clm.statement ?? "",
        confidence: clm.confidence ?? "0.5",
        verified: clm.verified ?? false,
        sourceIds: clm.source_ids ?? [],
        validFrom: clm.valid_from ?? null,
        validTo: clm.valid_to ?? null,
      })
      .onConflictDoNothing();
    await emitEvent("claim.created", subjectId, { statement: clm.statement });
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
  const [row] = await db.select().from(proposals).where(eq(proposals.id, c.req.param("id"))).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json(row);
});

proposalsRouter.post("/:id/approve", protect(), async (c) => {
  const id = c.req.param("id");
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
  await db
    .update(proposals)
    .set({ status: "rejected", reviewedAt: new Date() })
    .where(and(eq(proposals.id, id)));
  return c.json({ id, status: "rejected" });
});
