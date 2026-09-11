import { Hono } from "hono";
import { eq, and, sql, desc } from "drizzle-orm";
import { db } from "../db";
import { entities, relationships, claims, sources, changeEvents } from "../db/schema";
import {
  serializeSource,
  serializeClaim,
  serializeRelationship,
  serializeEntity,
} from "../lib/serialize";

export const browseRouter = new Hono();

// GET /api/v1/search?q=
browseRouter.get("/search", async (c) => {
  const q = c.req.query("q") ?? "";
  const limit = Math.min(Number(c.req.query("limit") ?? 30), 100);
  const like = `%${q}%`;
  const rows = await db
    .select()
    .from(entities)
    .where(
      sql`(${entities.name} ILIKE ${like} OR ${entities.description} ILIKE ${like} OR ${entities.categories}::text ILIKE ${like})`,
    )
    .limit(limit);
  return c.json({ count: rows.length, results: rows.map(serializeEntity) });
});

// GET /api/v1/categories
browseRouter.get("/categories", async (c) => {
  const rows = await db.execute<{ category: string; count: number }>(sql`
    SELECT value AS category, COUNT(*)::int AS count
    FROM entities, jsonb_array_elements_text(entities.categories) AS value
    GROUP BY value ORDER BY count DESC
  `);
  const results = (rows as any).rows ?? rows;
  return c.json({ count: results.length, results });
});

// GET /api/v1/relationships?subject=&object=&predicate=
browseRouter.get("/relationships", async (c) => {
  const conditions = [];
  const subject = c.req.query("subject");
  const object = c.req.query("object");
  const predicate = c.req.query("predicate");
  if (subject) conditions.push(eq(relationships.subjectId, subject));
  if (object) conditions.push(eq(relationships.objectId, object));
  if (predicate) conditions.push(eq(relationships.predicate, predicate));
  const rows = await db
    .select()
    .from(relationships)
    .where(conditions.length ? and(...conditions) : undefined)
    .limit(200);
  return c.json({ count: rows.length, results: rows.map(serializeRelationship) });
});

// GET /api/v1/claims?subject=&predicate=
browseRouter.get("/claims", async (c) => {
  const conditions = [];
  const subject = c.req.query("subject");
  const predicate = c.req.query("predicate");
  if (subject) conditions.push(eq(claims.subjectEntityId, subject));
  if (predicate) conditions.push(eq(claims.predicate, predicate));
  const rows = await db
    .select()
    .from(claims)
    .where(conditions.length ? and(...conditions) : undefined)
    .limit(200);
  return c.json({ count: rows.length, results: rows.map(serializeClaim) });
});

// GET /api/v1/sources?type=
browseRouter.get("/sources", async (c) => {
  const type = c.req.query("type");
  const rows = await db
    .select()
    .from(sources)
    .where(type ? eq(sources.type, type) : undefined)
    .limit(200);
  return c.json({ count: rows.length, results: rows.map(serializeSource) });
});

// GET /api/v1/category-growth?window=30d — new entities per category inside
// the window, fastest-growing first (PRD §38 homepage block).
browseRouter.get("/category-growth", async (c) => {
  const window = c.req.query("window") ?? "30d";
  const days = window === "7d" ? 7 : window === "90d" ? 90 : 30;
  const rows = await db.execute<{ category: string; count: number }>(sql`
    SELECT value AS category, COUNT(*)::int AS count
    FROM entities, jsonb_array_elements_text(entities.categories) AS value
    WHERE entities.created_at > NOW() - (${days}::int * INTERVAL '1 day')
    GROUP BY value ORDER BY count DESC
  `);
  const results = (rows as any).rows ?? rows;
  return c.json({ window: `${days}d`, count: results.length, results });
});

// GET /api/v1/queues — research queues driving the monitor (PRD §26)
browseRouter.get("/queues", async (c) => {
  const sample = Math.min(Number(c.req.query("limit") ?? 10), 50);
  const q = async <T>(s: ReturnType<typeof sql>): Promise<T[]> => {
    const r = (await db.execute(s)) as any;
    return (r.rows ?? r) as T[];
  };
  const staleCount = await q<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM entities WHERE next_research_at IS NULL OR next_research_at < NOW()`,
  );
  const staleSample = await q(
    sql`SELECT id, slug, name, next_research_at FROM entities WHERE next_research_at IS NULL OR next_research_at < NOW() ORDER BY next_research_at ASC NULLS FIRST LIMIT ${sample}`,
  );
  const lowCount = await q<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM entities WHERE confidence < 0.6`,
  );
  const lowSample = await q(
    sql`SELECT id, slug, name, confidence FROM entities WHERE confidence < 0.6 ORDER BY confidence ASC LIMIT ${sample}`,
  );
  const orphanCount = await q<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM entities e WHERE NOT EXISTS (SELECT 1 FROM relationships r WHERE r.subject_id = e.id OR r.object_id = e.id)`,
  );
  const orphanSample = await q(
    sql`SELECT e.id, e.slug, e.name FROM entities e WHERE NOT EXISTS (SELECT 1 FROM relationships r WHERE r.subject_id = e.id OR r.object_id = e.id) LIMIT ${sample}`,
  );
  const unverCount = await q<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM claims WHERE verified = false`,
  );
  const unverSample = await q(
    sql`SELECT c.id, LEFT(c.statement, 140) AS statement, c.subject_entity_id AS subject FROM claims c WHERE c.verified = false ORDER BY c.created_at DESC LIMIT ${sample}`,
  );
  return c.json({
    stale: { count: Number(staleCount[0]?.count ?? 0), sample: staleSample },
    low_confidence: { count: Number(lowCount[0]?.count ?? 0), sample: lowSample },
    orphans: { count: Number(orphanCount[0]?.count ?? 0), sample: orphanSample },
    unverified_claims: { count: Number(unverCount[0]?.count ?? 0), sample: unverSample },
  });
});

// GET /api/v1/change-events — field-level change history (PRD §24)
browseRouter.get("/change-events", async (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 50), 200);
  const rows = await db
    .select()
    .from(changeEvents)
    .orderBy(desc(changeEvents.createdAt))
    .limit(limit);
  return c.json({
    count: rows.length,
    results: rows.map((r) => ({
      id: r.id,
      entity_id: r.entityId,
      field: r.field,
      old_value: r.oldValue,
      new_value: r.newValue,
      source_ids: r.sourceIds,
      created_at: r.createdAt,
    })),
  });
});
