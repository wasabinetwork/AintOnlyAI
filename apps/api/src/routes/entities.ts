import { Hono } from "hono";
import { eq, and, or, sql, desc } from "drizzle-orm";
import { db } from "../db";
import { entities, relationships, claims } from "../db/schema";
import {
  serializeEntity,
  serializeRelationship,
  serializeClaim,
} from "../lib/serialize";

function parseList(c: any) {
  const type = c.req.query("type");
  const category = c.req.query("category");
  const q = c.req.query("q");
  const limit = Math.min(Number(c.req.query("limit") ?? 50), 200);
  const offset = Number(c.req.query("offset") ?? 0);
  const rawSort = c.req.query("sort");
  const sort =
    rawSort === "connections" ? "connections" : rawSort === "created" ? "created" : "recent";
  return { type, category, q, limit, offset, sort };
}

async function listEntities(c: any, forcedType?: string) {
  const { type, category, q, limit, offset, sort } = parseList(c);
  const conditions = [];
  const t = forcedType ?? type;
  if (t) conditions.push(eq(entities.type, t));
  if (category)
    conditions.push(sql`${entities.categories} @> to_jsonb(ARRAY[${category}])`);
  if (q) {
    const like = `%${q}%`;
    conditions.push(
      sql`(${entities.name} ILIKE ${like} OR ${entities.description} ILIKE ${like})`,
    );
  }
  const rows = await db
    .select()
    .from(entities)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(
      // NULLS LAST: unscored rows must not outrank scored ones (Postgres
      // puts NULLs first on DESC by default).
      sort === "connections"
        ? sql`${entities.aiAdjacencyScore} DESC NULLS LAST`
        : sort === "created"
          ? desc(entities.createdAt)
          : desc(entities.updatedAt),
    )
    .limit(limit)
    .offset(offset);
  return c.json({ count: rows.length, results: rows.map(serializeEntity) });
}

export const entitiesRouter = new Hono();

entitiesRouter.get("/", (c) => listEntities(c));

entitiesRouter.get("/:id", async (c) => {
  const idOrSlug = c.req.param("id");
  const [row] = await db
    .select()
    .from(entities)
    .where(or(eq(entities.id, idOrSlug), eq(entities.slug, idOrSlug)))
    .limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json(serializeEntity(row));
});

entitiesRouter.get("/:id/relationships", async (c) => {
  const id = c.req.param("id");
  const rows = await db
    .select()
    .from(relationships)
    .where(or(eq(relationships.subjectId, id), eq(relationships.objectId, id)));
  return c.json({ count: rows.length, results: rows.map(serializeRelationship) });
});

entitiesRouter.get("/:id/claims", async (c) => {
  const id = c.req.param("id");
  const rows = await db
    .select()
    .from(claims)
    .where(or(eq(claims.subjectEntityId, id), eq(claims.objectEntityId, id)));
  return c.json({ count: rows.length, results: rows.map(serializeClaim) });
});

// Graph traversal: BFS up to `depth` following outgoing edges.
export async function graphHandler(c: any) {
  const entityId = c.req.param("entityId");
  const depth = Math.min(Number(c.req.query("depth") ?? 3), 6);
  const rows = await db.execute<{
    subject_id: string;
    predicate: string;
    object_id: string;
  }>(sql`
    WITH RECURSIVE g AS (
      SELECT subject_id, predicate, object_id, 1 AS depth
      FROM relationships WHERE subject_id = ${entityId}
      UNION
      SELECT r.subject_id, r.predicate, r.object_id, g.depth + 1
      FROM relationships r
      JOIN g ON r.subject_id = g.object_id
      WHERE g.depth < ${depth}
    )
    SELECT subject_id, predicate, object_id FROM g
  `);
  const rawEdges = (rows as any).rows ?? rows;
  // Dedupe by triple: the table has no unique constraint on
  // (subject, predicate, object), so the same edge can exist twice.
  const seen = new Set<string>();
  const edges = [];
  for (const e of rawEdges as any[]) {
    const key = `${e.subject_id}|${e.predicate}|${e.object_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ subject_id: e.subject_id, predicate: e.predicate, object_id: e.object_id });
  }
  const ids = new Set<string>([entityId]);
  for (const e of edges) {
    ids.add(e.subject_id);
    ids.add(e.object_id);
  }
  const nodes = await db
    .select()
    .from(entities)
    .where(sql`${entities.id} IN ${Array.from(ids)}`);
  return c.json({
    depth,
    nodes: nodes.map(serializeEntity),
    edges,
  });
}

export function buildTypeRouter(type: string) {
  const r = new Hono();
  r.get("/", (c) => listEntities(c, type));
  return r;
}
