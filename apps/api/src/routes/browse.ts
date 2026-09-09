import { Hono } from "hono";
import { eq, and, sql } from "drizzle-orm";
import { db } from "../db";
import { entities, relationships, claims, sources } from "../db/schema";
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
