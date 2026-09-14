import { Hono } from "hono";
import { eq, and, or, sql, desc, inArray } from "drizzle-orm";
import { db } from "../db";
import { entities, relationships, claims, changeEvents, events, sources, proposals } from "../db/schema";
import {
  serializeEntity,
  serializeRelationship,
  serializeClaim,
  serializeSource,
} from "../lib/serialize";
import { PREDICATES, canonicalCategories, canonicalSubcategories } from "@aintonlyai/shared";
import { agentAuth, orgVisibility } from "../lib/auth";
import { emitEvent } from "../lib/events";
import { computeAdjacency } from "../lib/adjacency";
import { computeCriticality, impactSimulation } from "../lib/criticality";

// List pagination contract: limit ≤ 200, offset ≤ 5000, NaN-safe.
// Every list endpoint returns {count, results}.
export function parsePagination(c: any, def = 50, max = 200): { limit: number; offset: number } {
  const rawLimit = Number(c.req.query("limit") ?? def);
  const rawOffset = Number(c.req.query("offset") ?? 0);
  return {
    limit: Math.min(Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : def, max),
    offset: Math.min(Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0, 5000),
  };
}

function parseList(c: any) {
  const type = c.req.query("type");
  const category = c.req.query("category");
  const q = c.req.query("q");
  const { limit, offset } = parsePagination(c, 50, 200);
  const rawSort = c.req.query("sort");
  const sort =
    rawSort === "connections" ? "connections" : rawSort === "created" ? "created" : "recent";
  // Stub quarantine for public surfaces: ?hide_stubs=1 excludes rows with
  // empty categories (metrics/queues/review keep counting them).
  const hideStubs = c.req.query("hide_stubs") === "1";
  return { type, category, q, limit, offset, sort, hideStubs };
}

async function listEntities(c: any, forcedType?: string) {
  const { type, category, q, limit, offset, sort, hideStubs } = parseList(c);
  // Tombstoned rows never appear in public lists (history/evidence still
  // query them by id). Visibility: public rows for everyone, private rows
  // only for the matching org (§35 Enterprise).
  const conditions = [sql`${entities.status} <> 'deleted'`];
  const vis = orgVisibility(c.get("orgId" as never));
  if (vis) conditions.push(vis);
  const t = forcedType ?? type;
  if (t) conditions.push(eq(entities.type, t));
  if (hideStubs) conditions.push(sql`jsonb_array_length(${entities.categories}) > 0`);
  if (c.req.query("verified") === "1") {
    conditions.push(sql`${entities.lastVerifiedAt} IS NOT NULL`);
  }
  if (c.req.query("has_ticker") === "1") {
    conditions.push(sql`${entities.ticker} IS NOT NULL AND ${entities.ticker} <> ''`);
  }
  if (category)
    conditions.push(sql`${entities.categories} @> to_jsonb(ARRAY[${category}])`);
  const subcategory = c.req.query("subcategory");
  if (subcategory)
    conditions.push(sql`${entities.subcategories} @> to_jsonb(ARRAY[${subcategory}])`);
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
  if (!row || row.status === "deleted") return c.json({ error: "not found" }, 404);
  // Private rows 404 for callers outside the org (§35 Enterprise).
  const orgId = c.get("orgId" as never) as string | undefined;
  if (
    (row as any).visibility === "private" &&
    orgId !== "*" &&
    (row as any).orgId !== orgId
  ) {
    return c.json({ error: "not found" }, 404);
  }
  const base = serializeEntity(row);
  // ?explain=1 — full score provenance (spec §19: never a black box).
  // The stored score is recomputed from live graph signals; the breakdown
  // shows every component, weight, and the formula version.
  if (c.req.query("explain") === "1") {
    const breakdown = await computeAdjacency(row.id);
    return c.json({
      ...base,
      adjacency_explanation: {
        stored_score: base.ai_adjacency_score,
        computed: breakdown,
        provenance:
          "Calculated v1 score: recomputed on every materialize touching this entity plus nightly reconciliation. Seed baselines are superseded on first recompute.",
      },
    });
  }
  return c.json(base);
});

entitiesRouter.get("/:id/relationships", async (c) => {
  const id = c.req.param("id");
  const rows = await db
    .select()
    .from(relationships)
    .where(or(eq(relationships.subjectId, id), eq(relationships.objectId, id)));
  return c.json({ count: rows.length, results: rows.map(serializeRelationship) });
});

// GET /api/v1/entities/:id/history?at=ISO — best-effort reconstruction of
// the entity as of time T: current values rewound through change-events newer
// than T. Honest about gaps: unwatched fields, pre-tracking history, and
// relationships/claims are NOT rewound (listed in `gaps`).
entitiesRouter.get("/:id/history", async (c) => {
  const idOrSlug = c.req.param("id");
  const atRaw = c.req.query("at");
  const at = atRaw ? new Date(atRaw) : null;
  if (!at || Number.isNaN(at.getTime())) {
    return c.json({ error: "valid ?at=ISO timestamp required" }, 400);
  }
  const [row] = await db
    .select()
    .from(entities)
    .where(or(eq(entities.id, idOrSlug), eq(entities.slug, idOrSlug)))
    .limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  const evts = await db
    .select()
    .from(changeEvents)
    .where(eq(changeEvents.entityId, row.id));
  const newer = evts
    .filter((e) => e.createdAt && new Date(e.createdAt) > at)
    .sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime());
  const recon: Record<string, any> = {
    description: row.description,
    website: row.website,
    country: row.country,
    name: row.name,
    ticker: row.ticker,
    founded: row.founded,
    status: row.status,
    categories: row.categories,
    metrics: { ...((row.metrics ?? {}) as Record<string, unknown>) },
  };
  for (const e of newer) {
    const v = e.oldValue as any;
    if (e.field.startsWith("metrics.")) {
      recon.metrics[e.field.slice(8)] = v;
    } else if (e.field in recon) {
      (recon as any)[e.field] = v;
    }
  }
  return c.json({
    id: row.id,
    slug: row.slug,
    at: at.toISOString(),
    applied_events: newer.length,
    entity: {
      ...serializeEntity(row),
      description: recon.description,
      website: recon.website,
      country: recon.country,
      name: recon.name,
      ticker: recon.ticker,
      founded: recon.founded,
      status: recon.status,
      categories: recon.categories,
      metrics: recon.metrics,
    },
    gaps: [
      "relationships/claims not rewound (creation timestamps only)",
      "fields never recorded in change-events cannot be rewound",
      `no visibility before first tracked event (${evts.length ? "see change-events" : "none recorded"})`,
    ],
  });
});

entitiesRouter.get("/:id/claims", async (c) => {
  const id = c.req.param("id");
  const rows = await db
    .select()
    .from(claims)
    .where(or(eq(claims.subjectEntityId, id), eq(claims.objectEntityId, id)));
  const serialized = rows.map(serializeClaim);
  // Embed source rows so evidence renders without N extra round-trips.
  const ids = [...new Set(serialized.flatMap((x) => x.source_ids ?? []))];
  const srcRows =
    ids.length > 0
      ? await db
          .select()
          .from(sources)
          .where(sql`${sources.id} IN ${ids}`)
      : [];
  const byId = new Map(srcRows.map((s) => [s.id, serializeSource(s)]));
  // Event-time ordering (§24): sources sorted by publication date (fallback
  // retrieval), not ingest order.
  const byTime = (a: any, b: any) =>
    (b?.published_at ?? b?.retrieved_at ?? "").localeCompare(a?.published_at ?? a?.retrieved_at ?? "");
  return c.json({
    count: serialized.length,
    results: serialized.map((x) => ({
      ...x,
      sources: (x.source_ids ?? [])
        .map((sid: string) => byId.get(sid))
        .filter(Boolean)
        .sort(byTime),
    })),
  });
});

// Graph traversal: BFS up to `depth`. `?dir=outgoing` (default) follows
// dependents-of-dependents outward; `?dir=incoming` walks reverse (who depends
// on this entity, transitively — the downstream-of-capex direction);
// `?dir=both` unions both. `?predicate=` filters to one predicate.
// `?category=` keeps only nodes in that category (root always kept) —
// layer-constrained traversal, e.g. energy nodes upstream of a hyperscaler.
export async function graphHandler(c: any) {
  // Accepts slug or id: resolve slugs to canonical ids first (seed rows and
  // human-readable URLs use slugs; relationship FKs use ids).
  const idOrSlug = c.req.param("entityId");
  let entityId = idOrSlug;
  const [root] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(or(eq(entities.id, idOrSlug), eq(entities.slug, idOrSlug)))
    .limit(1);
  if (!root) return c.json({ error: "not found" }, 404);
  entityId = root.id;
  const rawDepth = Number(c.req.query("depth") ?? 3);
  const depth = Math.min(Number.isFinite(rawDepth) && rawDepth > 0 ? rawDepth : 3, 6);
  const category = c.req.query("category") ?? null;
  const dirRaw = c.req.query("dir");
  const dir = dirRaw === "incoming" ? "incoming" : dirRaw === "both" ? "both" : "outgoing";
  const rawPred = c.req.query("predicate");
  const predicate =
    typeof rawPred === "string" && (PREDICATES as readonly string[]).includes(rawPred)
      ? rawPred
      : null;
  type Edge = { subject_id: string; predicate: string; object_id: string };
  const run = async (incoming: boolean) => {
    const base = incoming
      ? sql`SELECT subject_id, predicate, object_id, 1 AS depth FROM relationships WHERE object_id = ${entityId}`
      : sql`SELECT subject_id, predicate, object_id, 1 AS depth FROM relationships WHERE subject_id = ${entityId}`;
    const step = incoming
      ? sql`SELECT r.subject_id, r.predicate, r.object_id, g.depth + 1 FROM relationships r JOIN g ON r.object_id = g.subject_id WHERE g.depth < ${depth}`
      : sql`SELECT r.subject_id, r.predicate, r.object_id, g.depth + 1 FROM relationships r JOIN g ON r.subject_id = g.object_id WHERE g.depth < ${depth}`;
    const rows = await db.execute<Edge>(sql`
      WITH RECURSIVE g AS (${base} UNION ${step})
      SELECT subject_id, predicate, object_id FROM g
    `);
    return ((rows as any).rows ?? rows) as Edge[];
  };
  const collected: Edge[] =
    dir === "both"
      ? [...(await run(false)), ...(await run(true))]
      : await run(dir === "incoming");
  const rawEdges = predicate ? collected.filter((e) => e.predicate === predicate) : collected;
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
  const allNodes = await db
    .select()
    .from(entities)
    .where(sql`${entities.id} IN ${Array.from(ids)}`);
  const inCategory = (n: typeof allNodes[number]) =>
    !category || n.id === entityId || (n.categories ?? []).includes(category);
  const gOrg = c.get("orgId" as never) as string | undefined;
  const visible = (n: typeof allNodes[number]) =>
    n.id === entityId ||
    ((n as any).visibility !== "private" || gOrg === "*" || ((n as any).orgId && (n as any).orgId === gOrg));
  const nodes = allNodes.filter((n) => (n.id === entityId || n.status !== "deleted") && visible(n) && inCategory(n));
  const kept = new Set(nodes.map((n) => n.id));
  kept.add(entityId);
  const keptEdges = category
    ? edges.filter((e) => kept.has(e.subject_id) && kept.has(e.object_id))
    : edges;
  // Abuse floor (§35): BFS width is capped — dense neighborhoods truncate
  // with an explicit flag instead of ballooning the response.
  const GRAPH_EDGE_CAP = 500;
  const truncated = keptEdges.length > GRAPH_EDGE_CAP;
  return c.json({
    depth,
    dir,
    category: category ?? null,
    truncated,
    nodes: nodes.map(serializeEntity),
    edges: keptEdges.slice(0, GRAPH_EDGE_CAP),
  });
}

// GET /api/v1/graph/:entityId/impact — removal simulation (spec §20):
// "what happens if X disappears?" Downstream reachable with/without the
// node, criticality breakdown, and sample impact paths.
export async function impactHandler(c: any) {
  const idOrSlug = c.req.param("entityId");
  const [root] = await db
    .select({ id: entities.id, name: entities.name })
    .from(entities)
    .where(or(eq(entities.id, idOrSlug), eq(entities.slug, idOrSlug)))
    .limit(1);
  if (!root) return c.json({ error: "not found" }, 404);
  const [breakdown, sim] = await Promise.all([
    computeCriticality(root.id),
    impactSimulation(root.id),
  ]);
  if (!breakdown || !sim) return c.json({ error: "not found" }, 404);
  return c.json({
    entity_id: root.id,
    name: root.name,
    criticality: breakdown,
    disappearance: {
      direct_dependents: sim.direct_dependents,
      transitive_dependents: sim.transitive_dependents,
      sample_paths: sim.sample_paths,
    },
  });
}

// GET /api/v1/entities/:id/evidence — the spec §22 breakdown view:
// per-entity source composition by quality band, publisher independence,
// recency histogram, and stance agreement joined from recent proposal
// verifications (supports/refutes per matched claim statement).
const QUALITY_BANDS: Record<string, string[]> = {
  authoritative: ["sec_filing", "financial_filing", "academic_paper", "patent", "government_document", "regulatory_document", "dataset"],
  professional: ["news_article", "press_release", "industry_report", "investor_presentation", "technical_documentation", "conference_presentation", "company_website"],
  informal: ["web", "social_media", "dev_community", "job_posting", "procurement_announcement"],
};

entitiesRouter.get("/:id/evidence", async (c) => {
  const idOrSlug = c.req.param("id");
  const [row] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(or(eq(entities.id, idOrSlug), eq(entities.slug, idOrSlug)))
    .limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  const clms = await db.select().from(claims).where(eq(claims.subjectEntityId, row.id));
  const srcIds = [...new Set(clms.flatMap((x) => (x.sourceIds ?? []) as string[]))];
  const srcs = srcIds.length
    ? await db.select().from(sources).where(inArray(sources.id, srcIds))
    : [];
  const bands: Record<string, number> = { authoritative: 0, professional: 0, informal: 0, unknown: 0 };
  const publishers = new Set<string>();
  const recency = { under_90d: 0, under_365d: 0, older: 0, undated: 0 };
  const nowMs = Date.now();
  for (const s of srcs) {
    const band = Object.entries(QUALITY_BANDS).find(([, t]) => t.includes(s.type ?? ""))?.[0] ?? "unknown";
    bands[band]++;
    if (s.publisher) publishers.add(s.publisher);
    if (!s.publishedAt) recency.undated++;
    else {
      const age = nowMs - new Date(s.publishedAt).getTime();
      if (age < 90 * 86400000) recency.under_90d++;
      else if (age < 365 * 86400000) recency.under_365d++;
      else recency.older++;
    }
  }
  // Agreement join: match canonical claim statements against stances recorded
  // in recent proposal verifications (bounded scan, newest 100).
  const recentProps = await db
    .select({ payload: proposals.payload })
    .from(proposals)
    .orderBy(desc(proposals.createdAt))
    .limit(100);
  const stanceByStatement = new Map<string, { supports: number; refutes: number }>();
  for (const p of recentProps) {
    const pl = (p.payload ?? {}) as any;
    const pcl: any[] = pl.claims ?? [];
    for (const st of pl.verification?.stances ?? []) {
      const stmt = pcl[st.i]?.statement;
      if (!stmt) continue;
      const e = stanceByStatement.get(stmt) ?? { supports: 0, refutes: 0 };
      if (st.stance === "supports") e.supports++;
      else if (st.stance === "refutes") e.refutes++;
      stanceByStatement.set(stmt, e);
    }
  }
  const claimAgreement = clms.map((x) => {
    const a = stanceByStatement.get(x.statement ?? "");
    const total = (a?.supports ?? 0) + (a?.refutes ?? 0);
    return {
      claim_id: x.id,
      statement: (x.statement ?? "").slice(0, 120),
      verified: x.verified,
      asserted_confidence: Number(x.confidence ?? 0),
      supports: a?.supports ?? 0,
      refutes: a?.refutes ?? 0,
      corroborated: total > 0 ? (a!.supports / total) : null,
    };
  });
  const tot = claimAgreement.reduce((a, x) => a + x.supports + x.refutes, 0);
  const ref = claimAgreement.reduce((a, x) => a + x.refutes, 0);
  return c.json({
    entity_id: row.id,
    claims: clms.length,
    verified_share: clms.length
      ? clms.filter((x) => x.verified).length / clms.length
      : null,
    sources: {
      total: srcs.length,
      by_quality_band: bands,
      distinct_publishers: publishers.size,
      recency,
    },
    agreement: {
      stances_recorded: tot,
      refute_rate: tot > 0 ? ref / tot : null,
      claims: claimAgreement,
    },
  });
});

// GET /api/v1/entities/:id/metrics/history?field=capacity_mw — the §24
// time series: every recorded transition of one metric key (or, without
// ?field=, all metrics.* transitions), oldest first. This is the
// 20MW → 50MW → 140MW view; current value stays on the entity row.
entitiesRouter.get("/:id/metrics/history", async (c) => {
  const idOrSlug = c.req.param("id");
  const field = c.req.query("field");
  const [row] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(or(eq(entities.id, idOrSlug), eq(entities.slug, idOrSlug)))
    .limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  const rows = await db
    .select()
    .from(changeEvents)
    .where(
      and(
        eq(changeEvents.entityId, row.id),
        field
          ? or(eq(changeEvents.field, field), eq(changeEvents.field, `metrics.${field}`))
          : sql`${changeEvents.field} LIKE 'metrics.%'`,
      ),
    )
    .orderBy(changeEvents.createdAt);
  return c.json({
    entity_id: row.id,
    field: field ?? "metrics.*",
    count: rows.length,
    series: rows.map((e) => ({
      at: e.createdAt,
      field: e.field,
      old_value: e.oldValue,
      new_value: e.newValue,
      confidence: e.confidence != null ? Number(e.confidence) : null,
      source_ids: e.sourceIds,
    })),
  });
});

// GET /api/v1/graph/query — structured multi-hop reasoning (§42):
// roots[]=slugs (multi-root union), dir, depth_min..depth_max hop window,
// predicates[] (ordered path or set), node filters (category/type/has_ticker
// pushed INTO the traversal), hop distance + path per node, optional
// benefit ranking (ai_revenue_exposure + adjacency + ticker) with bundled
// evidence (top claims+sources per node).
// Q3 answered in one call: roots=<hyperscalers>&dir=incoming&depth_min=2&
// depth_max=4&has_ticker=1. Q1: roots=<hyperscaler>&rank=benefit.
export interface GraphQueryOpts {
  roots: string[];
  dir?: "incoming" | "outgoing" | "both";
  depthMin?: number;
  depthMax?: number;
  predicates?: string[];
  category?: string | null;
  type?: string | null;
  hasTicker?: boolean;
  rank?: "distance" | "benefit";
}

export async function runGraphQuery(o: GraphQueryOpts) {
  const rootSlugs = o.roots.map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 8);
  if (!rootSlugs.length) throw Object.assign(new Error("roots required (max 8)"), { status: 400 });
  const found = await db
    .select({ id: entities.id, slug: entities.slug })
    .from(entities)
    .where(sql`${entities.id} IN ${rootSlugs} OR ${entities.slug} IN ${rootSlugs}`);
  if (!found.length) throw Object.assign(new Error("no roots found"), { status: 404 });
  const rootIds = [...new Set(found.map((r) => r.id))];
  const dir = o.dir === "outgoing" ? "outgoing" : o.dir === "both" ? "both" : "incoming";
  const dMax = Math.min(Math.max(o.depthMax ?? 4, 1), 6);
  const dMin = Math.min(Math.max(o.depthMin ?? 0, 0), dMax);
  const preds = (o.predicates ?? []).filter((p) => (PREDICATES as readonly string[]).includes(p));
  const category = o.category ?? null;
  const type = o.type ?? null;
  const hasTicker = o.hasTicker ?? false;
  const rank = o.rank === "benefit" ? "benefit" : "distance";

  type WEdge = { subject_id: string; predicate: string; object_id: string; depth: number; path: string[] };
  const run = async (incoming: boolean) => {
    const joinCol = incoming ? sql`r.object_id = g.node_id` : sql`r.subject_id = g.node_id`;
    const nextCol = incoming ? sql`r.subject_id` : sql`r.object_id`;
    const base = incoming
      ? sql`SELECT subject_id, predicate, object_id, 1 AS depth, ARRAY[subject_id, object_id] AS path, object_id AS node_id FROM relationships WHERE object_id IN (${sql.join(rootIds.map((id) => sql`${id}`), sql`, `)})`
      : sql`SELECT subject_id, predicate, object_id, 1 AS depth, ARRAY[subject_id, object_id] AS path, subject_id AS node_id FROM relationships WHERE subject_id IN (${sql.join(rootIds.map((id) => sql`${id}`), sql`, `)})`;
    const step = sql`SELECT r.subject_id, r.predicate, r.object_id, g.depth + 1, (g.path || ${nextCol}), ${nextCol} FROM relationships r JOIN g ON ${joinCol} WHERE g.depth < ${dMax} AND NOT (${nextCol} = ANY(g.path))`;
    const rows = await db.execute<WEdge>(sql`
      WITH RECURSIVE g AS (${base} UNION ${step})
      SELECT subject_id, predicate, object_id, depth, path FROM g
    `);
    return ((rows as any).rows ?? rows) as WEdge[];
  };
  let collected: WEdge[] =
    dir === "both" ? [...(await run(false)), ...(await run(true))] : await run(dir === "incoming");
  if (preds.length) collected = collected.filter((e) => preds.includes(e.predicate));
  // Per-node: min distance + first path. Roots at distance 0.
  const dist = new Map<string, { distance: number; path: string[] }>();
  for (const id of rootIds) dist.set(id, { distance: 0, path: [id] });
  const seenE = new Set<string>();
  const edges: { subject_id: string; predicate: string; object_id: string }[] = [];
  for (const e of collected) {
    const key = `${e.subject_id}|${e.predicate}|${e.object_id}`;
    if (seenE.has(key)) continue;
    seenE.add(key);
    edges.push({ subject_id: e.subject_id, predicate: e.predicate, object_id: e.object_id });
    for (const nid of [e.subject_id, e.object_id]) {
      const cur = dist.get(nid);
      if (!cur || e.depth < cur.distance) dist.set(nid, { distance: e.depth, path: e.path ?? [] });
    }
  }
  const ids = [...dist.keys()].filter((id) => (dist.get(id)?.distance ?? 0) >= dMin);
  const allNodes = ids.length
    ? await db.select().from(entities).where(sql`${entities.id} IN ${ids}`)
    : [];
  const nodes = allNodes.filter((n) => {
    if (category && !(n.categories ?? []).includes(category) && !rootIds.includes(n.id)) return false;
    if (type && n.type !== type) return false;
    if (hasTicker && !n.ticker) return false;
    if (n.status === "deleted" && !rootIds.includes(n.id)) return false;
    return true;
  });
  const kept = new Set(nodes.map((n) => n.id));
  const keptEdges = edges.filter((e) => kept.has(e.subject_id) && kept.has(e.object_id)).slice(0, 500);
  // Benefit ranking (Q1): revenue-exposure evidence + adjacency + listing.
  let ranked = nodes.map((n) => {
    const m = (n.metrics ?? {}) as Record<string, unknown>;
    const hasExposure = m.ai_revenue_exposure ? 1 : 0;
    return {
      node: serializeEntity(n),
      distance: dist.get(n.id)?.distance ?? 0,
      path: dist.get(n.id)?.path ?? [],
      benefit: hasExposure * 40 + Math.min(n.aiAdjacencyScore ?? 0, 100) * 0.4 + (n.ticker ? 20 : 0),
    };
  });
  if (rank === "benefit") ranked = ranked.filter((r) => r.distance > 0).sort((a, b) => b.benefit - a.benefit);
  else ranked.sort((a, b) => a.distance - b.distance);
  // Bundled evidence map: top verified claims + sources for the top 15 nodes.
  const topIds = ranked.slice(0, 15).map((r) => (r.node as any).id);
  let evidence: Record<string, unknown> = {};
  if (topIds.length) {
    const clms = await db
      .select()
      .from(claims)
      .where(sql`${claims.subjectEntityId} IN ${topIds}`)
      .orderBy(sql`${claims.verified} DESC`)
      .limit(60);
    const sids = [...new Set(clms.flatMap((x) => (x.sourceIds ?? []) as string[]))].slice(0, 60);
    const srcs = sids.length
      ? await db.select().from(sources).where(sql`${sources.id} IN ${sids}`)
      : [];
    evidence = {
      claims: clms.map(serializeClaim),
      sources: srcs.map(serializeSource),
    };
  }
  return {
    roots: rootIds,
    dir,
    depth_min: dMin,
    depth_max: dMax,
    predicates: preds,
    rank,
    truncated: keptEdges.length >= 500,
    nodes: ranked.slice(0, 200),
    edges: keptEdges,
    evidence,
  };
}

export async function graphQueryHandler(c: any) {
  const rawRoots = c.req.query("roots") ?? c.req.query("root") ?? "";
  try {
    return c.json(
      await runGraphQuery({
        roots: rawRoots.split(","),
        dir: c.req.query("dir") as any,
        depthMax: Number(c.req.query("depth_max") ?? c.req.query("depth") ?? 4) || 4,
        depthMin: Number(c.req.query("depth_min") ?? 0) || 0,
        predicates: (c.req.query("predicates") ?? c.req.query("predicate") ?? "").split(","),
        category: c.req.query("category"),
        type: c.req.query("type"),
        hasTicker: c.req.query("has_ticker") === "1",
        rank: c.req.query("rank") as any,
      }),
    );
  } catch (e: any) {
    return c.json({ error: e?.message ?? "query failed" }, e?.status ?? 500);
  }
}

export function buildTypeRouter(type: string) {
  const r = new Hono();
  r.get("/", (c) => listEntities(c, type));
  return r;
}

// POST /api/v1/entities/:slug/merge (admin-only) — consolidate near-duplicates:
// repoints the loser's relationships, claims, change-events, and events at the
// winner (history is PRESERVED, never deleted), unions categories/aliases/tags/
// subcategories, fills empty winner fields (incl. ticker + metrics union),
// records the merge as a change-event, then deletes the loser row. The
// winner Timeline shows absorbed transitions. Returns counts.
entitiesRouter.post("/:id/merge", agentAuth("publish"), async (c) => {
  const loserSlug = c.req.param("id");
  if (!loserSlug) return c.json({ error: "missing id" }, 400);
  const body = await c.req.json().catch(() => ({}));
  const winnerSlug = body.into;
  if (!winnerSlug || winnerSlug === loserSlug) {
    return c.json({ error: "body.into must be a different entity slug" }, 400);
  }
  const [loser] = await db
    .select()
    .from(entities)
    .where(or(eq(entities.id, loserSlug), eq(entities.slug, loserSlug)))
    .limit(1);
  const [winner] = await db
    .select()
    .from(entities)
    .where(or(eq(entities.id, winnerSlug), eq(entities.slug, winnerSlug)))
    .limit(1);
  if (!loser) return c.json({ error: "loser not found" }, 404);
  if (!winner) return c.json({ error: "winner not found" }, 404);
  if (loser.id === winner.id) return c.json({ error: "same entity" }, 400);

  let rels = 0;
  for (const col of [relationships.subjectId, relationships.objectId] as const) {
    const moved = await db
      .update(relationships)
      .set(
        col === relationships.subjectId
          ? { subjectId: winner.id }
          : { objectId: winner.id },
      )
      .where(eq(col, loser.id))
      .returning({ id: relationships.id });
    rels += moved.length;
  }
  let claimsMoved = 0;
  for (const col of [claims.subjectEntityId, claims.objectEntityId] as const) {
    const moved = await db
      .update(claims)
      .set(
        col === claims.subjectEntityId
          ? { subjectEntityId: winner.id }
          : { objectEntityId: winner.id },
      )
      .where(eq(col, loser.id))
      .returning({ id: claims.id });
    claimsMoved += moved.length;
  }
  // History preservation: repoint (never delete) the loser's change-events
  // and events at the winner, so the winner Timeline absorbs them.
  const histMoved = await db
    .update(changeEvents)
    .set({ entityId: winner.id })
    .where(eq(changeEvents.entityId, loser.id))
    .returning({ id: changeEvents.id });
  const evMoved = await db
    .update(events)
    .set({ entityId: winner.id })
    .where(eq(events.entityId, loser.id))
    .returning({ id: events.id });

  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  const wCats = winner.categories ?? [];
  const lCats = loser.categories ?? [];
  const wM = ((winner.metrics ?? {}) as Record<string, unknown>);
  const lM = ((loser.metrics ?? {}) as Record<string, unknown>);
  const mergedMetrics = { ...wM };
  for (const [k, v] of Object.entries(lM)) {
    if (mergedMetrics[k] === undefined || mergedMetrics[k] === null || mergedMetrics[k] === "") {
      mergedMetrics[k] = v;
    }
  }
  await db
    .update(entities)
    .set({
      categories: union(wCats, lCats),
      subcategories: union(
        ((winner as any).subcategories ?? []) as string[],
        ((loser as any).subcategories ?? []) as string[],
      ),
      tags: union((winner.tags ?? []) as string[], (loser.tags ?? []) as string[]),
      aliases: union(winner.aliases ?? [], [...(loser.aliases ?? []), loser.name, loser.slug]),
      description: winner.description || loser.description,
      website: winner.website || loser.website,
      country: winner.country || loser.country,
      ticker: winner.ticker || loser.ticker,
      metrics: mergedMetrics,
      updatedAt: new Date(),
    })
    .where(eq(entities.id, winner.id));
  await db.insert(changeEvents).values({
    entityId: winner.id,
    field: "merged_from",
    oldValue: null,
    newValue: { slug: loser.slug, name: loser.name } as any,
    confidence: "1",
  });
  await emitEvent("entity.updated", winner.id, { merged_from: loser.slug });
  await db.delete(entities).where(eq(entities.id, loser.id));
  return c.json({
    loser: loser.slug,
    winner: winner.slug,
    merged: true,
    relationships_repointed: rels,
    claims_repointed: claimsMoved,
    history_repointed: histMoved.length,
    events_repointed: evMoved.length,
  });
});

// POST /api/v1/entities/:slug/retaxonomize (admin-only) — curator-driven
// re-tag: replaces categories/subcategories with canonical values (aliases
// resolved, unknowns dropped, free-form subs only under open-vocabulary
// categories) and records the transition as change-events. This is the
// backfill path for taxonomy evolution (e.g. data_centers -> cloud).
entitiesRouter.post("/:id/retaxonomize", agentAuth("publish"), async (c) => {
  const idOrSlug = c.req.param("id");
  if (!idOrSlug) return c.json({ error: "missing id" }, 400);
  const body = await c.req.json().catch(() => ({}));
  const categories = canonicalCategories(body.categories);
  if (categories.length === 0) return c.json({ error: "no valid categories" }, 400);
  const [row] = await db
    .select()
    .from(entities)
    .where(or(eq(entities.id, idOrSlug), eq(entities.slug, idOrSlug)))
    .limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  const subcategories = [
    ...new Set(categories.flatMap((cat) => canonicalSubcategories(cat, body.subcategories))),
  ];
  const oldCats = row.categories ?? [];
  const oldSubs = ((row as any).subcategories ?? []) as string[];
  if (JSON.stringify([...oldCats].sort()) === JSON.stringify([...categories].sort())) {
    return c.json({ slug: row.slug, changed: false });
  }
  await db
    .insert(changeEvents)
    .values({
      entityId: row.id,
      field: "categories",
      oldValue: oldCats as any,
      newValue: categories as any,
      confidence: "1",
    });
  if (JSON.stringify([...oldSubs].sort()) !== JSON.stringify([...subcategories].sort())) {
    await db
      .insert(changeEvents)
      .values({
        entityId: row.id,
        field: "subcategories",
        oldValue: oldSubs as any,
        newValue: subcategories as any,
        confidence: "1",
      });
  }
  await db
    .update(entities)
    .set({ categories, subcategories, updatedAt: new Date() })
    .where(eq(entities.id, row.id));
  await emitEvent("entity.updated", row.id, {
    slug: row.slug,
    fields: ["categories", "subcategories"],
    via: "retaxonomize",
  });
  return c.json({ slug: row.slug, changed: true, categories, subcategories });
});

// DELETE /api/v1/entities/:slug (admin-only) — TOMBSTONE, not destruction:
// the row flips to status=deleted and drops out of all public reads, but the
// row, its relationships, claims, change-events, and events are RETAINED and
// stay queryable via history/evidence endpoints. A `status` change-event
// records the tombstoning. Deletions stay deliberate, confirm-guarded,
// curator-driven acts — they just stop destroying history.
entitiesRouter.delete("/:id", agentAuth("publish"), async (c) => {
  const idOrSlug = c.req.param("id");
  if (!idOrSlug) return c.json({ error: "missing id" }, 400);
  const [row] = await db
    .select()
    .from(entities)
    .where(or(eq(entities.id, idOrSlug), eq(entities.slug, idOrSlug)))
    .limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  if (row.status === "deleted") return c.json({ id: row.slug, slug: row.slug, deleted: true });
  const [relCount] = await db
    .select({ n: sql`COUNT(*)::int` })
    .from(relationships)
    .where(or(eq(relationships.subjectId, row.id), eq(relationships.objectId, row.id)));
  const [clmCount] = await db
    .select({ n: sql`COUNT(*)::int` })
    .from(claims)
    .where(or(eq(claims.subjectEntityId, row.id), eq(claims.objectEntityId, row.id)));
  await db
    .insert(changeEvents)
    .values({
      entityId: row.id,
      field: "status",
      oldValue: row.status as any,
      newValue: "deleted" as any,
      confidence: "1",
    });
  await db
    .update(entities)
    .set({ status: "deleted", updatedAt: new Date() })
    .where(eq(entities.id, row.id));
  await emitEvent("entity.deleted", row.id, {
    slug: row.slug,
    relationships_retained: Number((relCount as any)?.n ?? 0),
    claims_retained: Number((clmCount as any)?.n ?? 0),
  });
  return c.json({
    id: row.slug,
    slug: row.slug,
    deleted: true,
    history_retained: true,
  });
});
