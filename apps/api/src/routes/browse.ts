import { Hono } from "hono";
import { eq, and, or, sql, desc, inArray } from "drizzle-orm";
import { db } from "../db";
import { entities, relationships, claims, sources, changeEvents, metricSnapshots, events } from "../db/schema";
import { agentAuth } from "../lib/auth";
import { emitEvent } from "../lib/events";
import { parsePagination } from "./entities";
import {
  serializeSource,
  serializeClaim,
  serializeRelationship,
  serializeEntity,
} from "../lib/serialize";
import { contentHashFor, reliabilityFor } from "../lib/sources";
import { nextResearchDate } from "../lib/freshness";
import { runSearch, suggest, searchStats, embedQuery, resetFulltextCaps } from "../lib/graph-search";

export const browseRouter = new Hono();

// Short-TTL cache for heavy aggregate reads (§35 abuse floor): queues,
// metrics, growth, and flows each fan out to ~10 aggregate queries.
// In-memory per instance; TTLs 60s–5min. Mutations don't invalidate —
// staleness within TTL is the documented trade.
const heavyCache = new Map<string, { at: number; body: unknown }>();
async function cached(key: string, ttlMs: number, fn: () => Promise<unknown>): Promise<unknown> {
  const hit = heavyCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.body;
  const body = await fn();
  heavyCache.set(key, { at: Date.now(), body });
  if (heavyCache.size > 200) heavyCache.clear();
  return body;
}

// GET /api/v1/search?q= — delegated to the dedicated search layer
// (lib/graph-search.ts): tokenized recall, hybrid ranking, grouped payload.
browseRouter.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const { limit, offset } = parsePagination(c, 30, 100);
  const sortRaw = c.req.query("sort");
  return c.json(
    await runSearch({
      q,
      orgId: (c.get("orgId" as never) as string | undefined) ?? null,
      type: c.req.query("type"),
      category: c.req.query("category"),
      subcategory: c.req.query("subcategory"),
      country: c.req.query("country"),
      verified: c.req.query("verified") === "1",
      hasTicker: c.req.query("has_ticker") === "1",
      hideStubs: c.req.query("hide_stubs") === "1",
      sort: sortRaw === "recent" || sortRaw === "connections" ? sortRaw : "relevance",
      limit,
      offset,
    }),
  );
});

// GET /api/v1/search/suggest?q= — prefix autocomplete (§32).
browseRouter.get("/search/suggest", async (c) => {
  const q = c.req.query("q") ?? "";
  const limit = Math.min(Number(c.req.query("limit") ?? 8) || 8, 20);
  const results = await suggest(q, limit);
  return c.json({ q, count: results.length, results });
});

// GET /api/v1/search/stats — query telemetry (in-memory since boot).
browseRouter.get("/search/stats", (c) => {
  return c.json(searchStats());
});

// GET /api/v1/categories
browseRouter.get("/categories", async (c) => {
  const rows = await db.execute<{ category: string; count: number }>(sql`
    SELECT value AS category, COUNT(*)::int AS count
    FROM entities, jsonb_array_elements_text(entities.categories) AS value
    GROUP BY value ORDER BY count DESC
  `);
  const results = (rows as any).rows ?? rows;
  const { categoryColor, TAXONOMY } = await import("@aintonlyai/shared");
  return c.json({
    count: results.length,
    results: results.map((r: any) => ({
      ...r,
      color: categoryColor(r.category),
      label: (TAXONOMY as any)[r.category]?.label ?? r.category,
    })),
  });
});

// GET /api/v1/relationships?subject=&object=&predicate=&verified=
browseRouter.get("/relationships", async (c) => {
  const conditions = [];
  const subject = c.req.query("subject");
  const object = c.req.query("object");
  const predicate = c.req.query("predicate");
  if (subject) conditions.push(eq(relationships.subjectId, subject));
  if (object) conditions.push(eq(relationships.objectId, object));
  if (predicate) conditions.push(eq(relationships.predicate, predicate));
  if (c.req.query("verified") === "1") conditions.push(eq(relationships.verified, true));
  const { limit, offset } = parsePagination(c, 100, 200);
  const rows = await db
    .select()
    .from(relationships)
    .where(conditions.length ? and(...conditions) : undefined)
    .limit(limit)
    .offset(offset);
  return c.json({ count: rows.length, results: rows.map(serializeRelationship) });
});

// GET /api/v1/relationships/:id — a relationship as an addressable,
// provenance-bearing record (spec §9): endpoints + evidence + validity.
browseRouter.get("/relationships/:id", async (c) => {
  const id = c.req.param("id");
  const [row] = await db.select().from(relationships).where(eq(relationships.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  const relSrcIds = (row.sourceIds ?? []) as string[];
  const [subj, object, srcs] = await Promise.all([
    db.select().from(entities).where(eq(entities.id, row.subjectId!)).limit(1),
    db.select().from(entities).where(eq(entities.id, row.objectId!)).limit(1),
    relSrcIds.length ? db.select().from(sources).where(inArray(sources.id, relSrcIds)) : [],
  ]);
  return c.json({
    ...serializeRelationship(row),
    subject: subj[0] ? serializeEntity(subj[0]) : null,
    object: object[0] ? serializeEntity(object[0]) : null,
    sources: srcs.map(serializeSource),
  });
});

// GET /api/v1/claims?subject=&predicate=&verified=
browseRouter.get("/claims", async (c) => {
  const conditions = [];
  const subject = c.req.query("subject");
  const predicate = c.req.query("predicate");
  if (subject) conditions.push(eq(claims.subjectEntityId, subject));
  if (predicate) conditions.push(eq(claims.predicate, predicate));
  if (c.req.query("verified") === "1") conditions.push(eq(claims.verified, true));
  const { limit: claimLimit, offset: claimOffset } = parsePagination(c, 100, 200);
  const rows = await db
    .select()
    .from(claims)
    .where(conditions.length ? and(...conditions) : undefined)
    .limit(claimLimit)
    .offset(claimOffset);
  return c.json({ count: rows.length, results: rows.map(serializeClaim) });
});

// GET /api/v1/claims/:id — claim with its evidence chain
// (Claim → Evidence → Confidence, spec §11).
browseRouter.get("/claims/:id", async (c) => {
  const id = c.req.param("id");
  const [row] = await db.select().from(claims).where(eq(claims.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  const claimSrcIds = (row.sourceIds ?? []) as string[];
  const [subj, object, srcs] = await Promise.all([
    db.select().from(entities).where(eq(entities.id, row.subjectEntityId!)).limit(1),
    row.objectEntityId
      ? db.select().from(entities).where(eq(entities.id, row.objectEntityId)).limit(1)
      : [],
    claimSrcIds.length ? db.select().from(sources).where(inArray(sources.id, claimSrcIds)) : [],
  ]);
  return c.json({
    ...serializeClaim(row),
    subject: subj[0] ? serializeEntity(subj[0]) : null,
    object: (object as any[])[0] ? serializeEntity((object as any[])[0]) : null,
    sources: srcs.map(serializeSource),
  });
});

// GET /api/v1/sources?type=
browseRouter.get("/sources", async (c) => {
  const type = c.req.query("type");
  const { limit: srcLimit, offset: srcOffset } = parsePagination(c, 100, 200);
  const rows = await db
    .select()
    .from(sources)
    .where(type ? eq(sources.type, type) : undefined)
    .orderBy(sql`${sources.publishedAt} DESC NULLS LAST, ${sources.retrievedAt} DESC`)
    .limit(srcLimit)
    .offset(srcOffset);
  return c.json({ count: rows.length, results: rows.map(serializeSource) });
});

// GET /api/v1/sources/:id — source with everything that cites it
// (auditability: which claims/relationships rest on this evidence).
browseRouter.get("/sources/:id", async (c) => {
  const id = c.req.param("id");
  const [row] = await db.select().from(sources).where(eq(sources.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  const [citingClaims, citingRels] = await Promise.all([
    db.execute(sql`SELECT id, statement FROM claims WHERE source_ids @> to_jsonb(ARRAY[${id}]) LIMIT 100`),
    db.execute(sql`SELECT id, predicate FROM relationships WHERE source_ids @> to_jsonb(ARRAY[${id}]) LIMIT 100`),
  ]);
  const rowsOf = (r: unknown) => ((r as any).rows ?? r) as any[];
  return c.json({
    ...serializeSource(row),
    cited_by: {
      claims: rowsOf(citingClaims),
      relationships: rowsOf(citingRels),
    },
  });
});

// POST /api/v1/sources/backfill (admin-only) — one-off auditability
// backfill: fills empty content_hash + default reliability on existing
// source rows using the same v1 rules as materialize. Bounded per call.
browseRouter.post("/sources/backfill", agentAuth("publish"), async (c) => {
  await ensureSchemaColumns();
  const limit = Math.min(Number(c.req.query("limit") ?? 500), 2000);
  const rows = await db
    .select({ id: sources.id, url: sources.url, title: sources.title, type: sources.type })
    .from(sources)
    .where(sql`${sources.contentHash} = ''`)
    .limit(limit);
  let updated = 0;
  for (const r of rows) {
    await db
      .update(sources)
      .set({
        contentHash: contentHashFor(r.url, r.title ?? ""),
        reliability: String(reliabilityFor(r.type ?? "web")),
      })
      .where(eq(sources.id, r.id));
    updated++;
  }
  await emitEvent("entity.updated", null, { backfill: "sources", updated }).catch(() => {});
  return c.json({ updated, remaining_hint: rows.length === limit ? "more remain, call again" : "done" });
});

// POST /api/v1/freshness/backfill (admin-only) — one-off timestamp repair:
// rows with NULL last/next_research_at (seed/stub legacy) get
// lastResearchedAt=createdAt and a kind-appropriate next deadline.
browseRouter.post("/freshness/backfill", agentAuth("publish"), async (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 500), 2000);
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(sql`${entities.lastResearchedAt} IS NULL OR ${entities.nextResearchAt} IS NULL`)
    .limit(limit);
  let updated = 0;
  for (const r of rows) {
    const [full] = await db.select().from(entities).where(eq(entities.id, r.id)).limit(1);
    if (!full) continue;
    await db
      .update(entities)
      .set({
        lastResearchedAt: full.lastResearchedAt ?? full.createdAt,
        nextResearchAt:
          full.nextResearchAt ??
          nextResearchDate(full.aiAdjacencyScore, {
            type: full.type,
            ticker: full.ticker,
            status: full.status,
          }),
      })
      .where(eq(entities.id, r.id));
    updated++;
  }
  await emitEvent("entity.updated", null, { backfill: "freshness", updated }).catch(() => {});
  return c.json({ updated, remaining_hint: rows.length === limit ? "more remain, call again" : "done" });
});

// POST /api/v1/validity/backfill (admin-only) — conservative valid_from
// repair (§24): claims with NULL validity whose cited sources carry
// publication dates get valid_from = earliest cited published_at.
// ?dry=1 previews without writing. NULL semantics documented: unknown,
// never "since forever".
browseRouter.post("/validity/backfill", agentAuth("publish"), async (c) => {
  const dry = c.req.query("dry") === "1";
  const limit = Math.min(Number(c.req.query("limit") ?? 500), 2000);
  const rows = await db
    .select({ id: claims.id, sourceIds: claims.sourceIds })
    .from(claims)
    .where(sql`${claims.validFrom} IS NULL`)
    .limit(limit);
  let updated = 0;
  const sample: { claim_id: string; valid_from: string }[] = [];
  for (const r of rows) {
    const ids = (r.sourceIds ?? []) as string[];
    if (!ids.length) continue;
    const srcs = await db.select({ publishedAt: sources.publishedAt }).from(sources).where(inArray(sources.id, ids));
    const dates = srcs
      .map((s) => (s.publishedAt ? new Date(s.publishedAt).getTime() : NaN))
      .filter((t) => !Number.isNaN(t));
    if (!dates.length) continue;
    const earliest = new Date(Math.min(...dates));
    if (!dry) {
      await db.update(claims).set({ validFrom: earliest }).where(eq(claims.id, r.id));
    }
    updated++;
    if (sample.length < 10) sample.push({ claim_id: r.id, valid_from: earliest.toISOString() });
  }
  return c.json({ dry, updated, sample, remaining_hint: rows.length === limit ? "more remain, call again" : "done" });
});

// POST /api/v1/embeddings/backfill (publish tier) — semantic layer fill:
// embeds name+description for entities lacking vectors (bounded). Requires
// an OpenAI-compatible embeddings endpoint (EMBEDDING_MODEL, default
// text-embedding-3-small); rows stay NULL when unconfigured.
browseRouter.post("/embeddings/backfill", agentAuth("publish"), async (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 20) || 20, 100);
  let rows: { id: string; name: string; description: string }[];
  try {
    rows = (await db.execute(sql`
      SELECT id, name, description FROM entities
      WHERE embedding IS NULL AND status <> 'deleted' AND jsonb_array_length(categories) > 0
      ORDER BY updated_at DESC NULLS LAST LIMIT ${limit}
    `).then((r) => (r as any).rows ?? r)) as { id: string; name: string; description: string }[];
  } catch {
    return c.json({ error: "vector extension unavailable", updated: 0 }, 501);
  }
  let updated = 0;
  const failures: string[] = [];
  for (const r of rows) {
    try {
      const vec = await embedQuery(`${r.name}\n${r.description ?? ""}`);
      if (!vec) {
        failures.push(`${r.id}: no embedding provider`);
        continue;
      }
      await db.execute(sql`UPDATE entities SET embedding = ${`[${vec.join(",")}]`}::vector WHERE id = ${r.id}`);
      updated++;
    } catch (err) {
      failures.push(`${r.id}: ${String(err).slice(0, 120)}`);
    }
  }
  resetFulltextCaps();
  return c.json({ checked: rows.length, updated, failures: failures.slice(0, 10) });
});

// GET /api/v1/browse/bottlenecks (§42 Q2) — the stored disappearance score
// made queryable: filter by category, minimum downstream dependents, and
// maximum substitutes; sorted by criticality. Thin wrapper over stored
// criticality_score + live COMPETES_WITH degree + dependent counts.
// (The legacy /browse/criticality heuristic stays for compat; v2 stored
// score is the documented ranking.)
export interface BottleneckParams {
  category?: string;
  minDependents?: number;
  maxSubstitutes?: number | null;
  limit?: number;
}

export async function runBottlenecks(p: BottleneckParams) {
  const category = p.category;
  const minDep = Math.max(p.minDependents ?? 0, 0);
  const maxSubN = p.maxSubstitutes ?? null;
  const limit = Math.min(p.limit ?? 20, 100);
  const rows = await db.execute(sql`
    SELECT e.id, e.slug, e.name, e.type, e.country, e.ticker, e.criticality_score,
      (SELECT COUNT(DISTINCT r.subject_id) FROM relationships r WHERE r.object_id = e.id) AS dependents,
      (SELECT COUNT(*) FROM relationships r WHERE r.predicate = 'COMPETES_WITH' AND (r.subject_id = e.id OR r.object_id = e.id)) AS substitutes
    FROM entities e
    WHERE e.status <> 'deleted' AND e.visibility = 'public'
      AND e.criticality_score IS NOT NULL
      ${category ? sql`AND e.categories @> to_jsonb(ARRAY[${category}])` : sql``}
    ORDER BY e.criticality_score DESC NULLS LAST LIMIT 200`);
  let list = (((rows as any).rows ?? rows) as any[]).map((r) => ({
    ...r,
    dependents: Number(r.dependents ?? 0),
    substitutes: Number(r.substitutes ?? 0),
  }));
  list = list.filter((r) => r.dependents >= minDep && (maxSubN == null || r.substitutes <= maxSubN));
  return { count: list.length, results: list.slice(0, limit) };
}

browseRouter.get("/bottlenecks", async (c) => {
  const maxSub = c.req.query("max_substitutes");
  return c.json(
    await runBottlenecks({
      category: c.req.query("category"),
      minDependents: Math.max(Number(c.req.query("min_dependents") ?? 0) || 0, 0),
      maxSubstitutes: maxSub === undefined || maxSub === "" ? null : Math.max(Number(maxSub) || 0, 0),
      limit: Math.min(Number(c.req.query("limit") ?? 20) || 20, 100),
    }),
  );
});

// GET /api/v1/browse/substitutes (§42 Q4) — 2-hop substitution join for a
// technology: producers (DEVELOPS/ENABLES/MANUFACTURES X), competing
// producers + competing tech (COMPETES_WITH), and labs working on X.
// Tech-COMPETES_WITH documents substitution intent (no SUBSTITUTES_FOR
// predicate — same relation, tech scope).
export async function runSubstitutes(techIn: string) {
  const tech = techIn.toLowerCase().trim();
  if (!tech) throw Object.assign(new Error("technology=slug required"), { status: 400 });
  const [t] = await db
    .select()
    .from(entities)
    .where(or(eq(entities.id, tech), eq(entities.slug, tech)))
    .limit(1);
  if (!t) throw Object.assign(new Error("technology not found"), { status: 404 });
  const rels = await db
    .select()
    .from(relationships)
    .where(or(eq(relationships.subjectId, t.id), eq(relationships.objectId, t.id)))
    .limit(200);
  const ids = [...new Set(rels.flatMap((r) => [r.subjectId, r.objectId]).filter(Boolean) as string[])].filter(
    (id) => id !== t.id,
  );
  const nodes = ids.length
    ? await db
        .select()
        .from(entities)
        .where(sql`${entities.id} IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`)
    : [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const rel = (r: (typeof rels)[number], otherId: string | null) =>
    otherId && byId.get(otherId)
      ? { ...serializeRelationship(r), other: serializeEntity(byId.get(otherId)!) }
      : null;
  const producers = rels
    .filter((r) => ["DEVELOPS", "ENABLES", "MANUFACTURES"].includes(r.predicate ?? "") && r.objectId === t.id)
    .map((r) => rel(r, r.subjectId))
    .filter(Boolean);
  const competing = rels
    .filter((r) => r.predicate === "COMPETES_WITH")
    .map((r) => rel(r, r.subjectId === t.id ? r.objectId : r.subjectId))
    .filter(Boolean);
  const labs = nodes
    .filter((n) => ["research_lab", "university"].includes(n.type))
    .map(serializeEntity);
  return {
    technology: serializeEntity(t),
    producers,
    competing,
    labs,
    note: "COMPETES_WITH on tech nodes documents substitution intent.",
  };
}

browseRouter.get("/substitutes", async (c) => {
  try {
    return c.json(await runSubstitutes(c.req.query("technology") ?? ""));
  } catch (e: any) {
    return c.json({ error: e?.message ?? "failed" }, e?.status ?? 500);
  }
});

// GET /api/v1/browse/screener (§42 server-side screen): category filter,
// sort by adjacency/criticality/dependents, verified-share + substitutes
// columns, JSON or CSV (?format=csv).
browseRouter.get("/screener", async (c) => {
  const category = c.req.query("category");
  const sortRaw = c.req.query("sort");
  const sort = sortRaw === "criticality" || sortRaw === "dependents" ? sortRaw : "adjacency";
  const limit = Math.min(Number(c.req.query("limit") ?? 200) || 200, 500);
  const format = c.req.query("format") ?? "json";
  const rows = await db.execute(sql`
    SELECT e.id, e.slug, e.name, e.type, e.country, e.ticker, e.ai_adjacency_score, e.criticality_score,
      (SELECT COUNT(DISTINCT r.subject_id) FROM relationships r WHERE r.object_id = e.id) AS dependents,
      (SELECT COUNT(*) FROM relationships r WHERE r.predicate = 'COMPETES_WITH' AND (r.subject_id = e.id OR r.object_id = e.id)) AS substitutes,
      (SELECT COUNT(*) FILTER (WHERE verified = true)::int FROM claims cl WHERE cl.subject_entity_id = e.id)::float / NULLIF((SELECT COUNT(*) FROM claims cl2 WHERE cl2.subject_entity_id = e.id), 0) AS verified_share
    FROM entities e
    WHERE e.status <> 'deleted' AND e.visibility = 'public'
      ${category ? sql`AND e.categories @> to_jsonb(ARRAY[${category}])` : sql``}
    ORDER BY ${sort === "criticality" ? sql`e.criticality_score DESC NULLS LAST` : sort === "dependents" ? sql`dependents DESC` : sql`e.ai_adjacency_score DESC NULLS LAST`}
    LIMIT ${limit}`);
  const list = (((rows as any).rows ?? rows) as any[]).map((r) => ({
    ...r,
    dependents: Number(r.dependents ?? 0),
    substitutes: Number(r.substitutes ?? 0),
    verified_share: r.verified_share != null ? Number(r.verified_share) : null,
  }));
  if (sort === "dependents") list.sort((a, b) => b.dependents - a.dependents);
  if (format === "csv") {
    const head = "slug,name,type,country,ticker,adjacency,criticality,dependents,substitutes,verified_share";
    const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [head, ...list.map((r) => [r.slug, r.name, r.type, r.country, r.ticker, r.ai_adjacency_score, r.criticality_score, r.dependents, r.substitutes, r.verified_share].map(cell).join(","))];
    c.header("content-type", "text/csv");
    return c.text(lines.join("\n"));
  }
  return c.json({ count: list.length, sort, results: list });
});

// GET /api/v1/browse/forecast (§Phase-4 scenarios, part 1: extrapolation)
// Linear least-squares trend over metric snapshots with a confidence band
// (±1 residual stddev). Descriptive of what is documented, honest about
// uncertainty — not a prediction. metric=entities|relationships|claims,
// months 1..24.
browseRouter.get("/forecast", async (c) => {
  const metric = c.req.query("metric") ?? "entities";
  if (!["entities", "relationships", "claims"].includes(metric)) {
    return c.json({ error: "metric must be entities|relationships|claims" }, 400);
  }
  const months = Math.min(Math.max(Number(c.req.query("months") ?? 6) || 6, 1), 24);
  const col = metric === "entities" ? sql`entities` : metric === "relationships" ? sql`relationships` : sql`total_claims`;
  const rows = (await db.execute(sql`
    SELECT generated_at AS at, ${col} AS v FROM metric_snapshots ORDER BY generated_at ASC LIMIT 500
  `).then((r) => (r as any).rows ?? r)) as { at: string; v: number }[];
  const pts = rows.map((r) => ({ t: new Date(r.at).getTime(), v: Number(r.v ?? 0) })).filter((p) => p.t > 0);
  if (pts.length < 3) {
    return c.json({ metric, months, forecast: [], note: "need ≥3 snapshots for a trend" });
  }
  const t0 = pts[0].t;
  const xs = pts.map((p) => (p.t - t0) / 86400000);
  const ys = pts.map((p) => p.v);
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  const denom = xs.reduce((a, x) => a + (x - mx) ** 2, 0) || 1;
  const slope = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / denom;
  const intercept = my - slope * mx;
  const resid = Math.sqrt(ys.reduce((a, y, i) => a + (y - (slope * xs[i] + intercept)) ** 2, 0) / n);
  const lastT = xs[n - 1];
  const forecast = [];
  for (let m = 1; m <= months; m++) {
    const x = lastT + (m * 365) / 12;
    const v = Math.max(0, Math.round(slope * x + intercept));
    forecast.push({
      month: new Date(t0 + x * 86400000).toISOString().slice(0, 7),
      value: v,
      band_low: Math.max(0, Math.round(v - resid)),
      band_high: Math.round(v + resid),
    });
  }
  return c.json({
    metric,
    months,
    method: "least-squares extrapolation ±1σ (descriptive of documented data, not a prediction)",
    disclaimer: "Trend extrapolation of what is documented — not a prediction of what will happen.",
    slope_per_day: Math.round(slope * 1000) / 1000,
    points_used: n,
    forecast,
  });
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

// GET /api/v1/browse/criticality — heuristic bottleneck surface (PRD §20 v1).
// Derived, not modeled: dependents (×2) + supplied customers (×1) +
// verified claims (×3). Formula shipped in the response; see docs/API.md.
browseRouter.get("/criticality", async (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 20), 100);
  const hideStubs = c.req.query("hide_stubs") === "1";
  const r = (await db.execute(sql`
    SELECT e.id, e.slug, e.name, e.type,
      COUNT(DISTINCT CASE WHEN r.predicate IN ('DEPENDS_ON','USES') AND r.object_id = e.id THEN r.subject_id END)::int AS dependents,
      COUNT(DISTINCT CASE WHEN r.predicate = 'SUPPLIES' AND r.subject_id = e.id THEN r.object_id END)::int AS customers,
      COUNT(DISTINCT CASE WHEN cl.verified = true AND cl.subject_entity_id = e.id THEN cl.id END)::int AS verified_claims
    FROM entities e
    LEFT JOIN relationships r ON (r.object_id = e.id OR r.subject_id = e.id)
    LEFT JOIN claims cl ON cl.subject_entity_id = e.id
    ${hideStubs ? sql`WHERE jsonb_array_length(e.categories) > 0` : sql``}
    GROUP BY e.id
  `)) as any;
  const rows = (r.rows ?? r) as {
    id: string;
    slug: string;
    name: string;
    type: string;
    dependents: number;
    customers: number;
    verified_claims: number;
  }[];
  const scored = rows
    .map((e) => ({
      ...e,
      dependents: Number(e.dependents),
      customers: Number(e.customers),
      verified_claims: Number(e.verified_claims),
      criticality:
        Number(e.dependents) * 2 + Number(e.customers) + Number(e.verified_claims) * 3,
    }))
    .sort((a, b) => b.criticality - a.criticality)
    .slice(0, limit);
  return c.json({
    formula: "dependents×2 + supplied_customers×1 + verified_claims×3 (heuristic v1, not a modeled score)",
    count: scored.length,
    results: scored,
  });
});

// GET /api/v1/browse/events?format=rss|json&kind= — public event feed (open
// alternative to gated webhooks): typed news (§25) + graph/research events.
// ?kind= filters to one news kind (e.g. funding, capacity_expansion).
browseRouter.get("/events", async (c) => {
  const format = c.req.query("format") ?? "rss";
  const limit = Math.min(Number(c.req.query("limit") ?? 50), 200);
  const kind = c.req.query("kind");
  const rows = await db
    .select()
    .from(events)
    .where(kind ? eq(events.type, kind) : undefined)
    .orderBy(desc(events.createdAt))
    .limit(limit);
  const items = rows.map((e) => ({
    id: e.id,
    type: e.type,
    entity_id: e.entityId,
    payload: e.payload,
    created_at: e.createdAt,
  }));
  if (format === "json") return c.json({ count: items.length, results: items });
  const esc = (s: string) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  const newsTitle = (e: (typeof items)[number]) => {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    if (typeof p.title === "string" && p.title) return p.title;
    if (typeof p.statement === "string" && p.statement) return p.statement.slice(0, 140);
    return null;
  };
  const titleOf = (e: (typeof items)[number]) =>
    newsTitle(e) ?? (e.entity_id ? `${e.type}: ${e.entity_id}` : e.type);
  // Canonical per-type links: resolve entity types in one batched query
  // instead of hardcoding /company/ for every kind of entry.
  const ids = [...new Set(items.map((e) => e.entity_id).filter(Boolean))] as string[];
  const typeRows =
    ids.length > 0
      ? await db
          .select({ id: entities.id, type: entities.type, slug: entities.slug })
          .from(entities)
          .where(sql`${entities.id} IN ${ids}`)
      : [];
  const typeById = new Map(typeRows.map((r) => [r.id, r]));
  const linkOf = (e: (typeof items)[number]) => {
    const t = e.entity_id ? typeById.get(e.entity_id) : undefined;
    return t ? `https://aintonlyai.world/${t.type}/${t.slug}` : "https://aintonlyai.world/";
  };
  const rss = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0"><channel>',
    "<title>AintOnlyAI graph events</title>",
    "<link>https://aintonlyai.world/</link>",
    "<description>Entity, claim, relationship, research and verification events from the AI-era knowledge graph.</description>",
    ...items.map(
      (e) => `<item><title>${esc(titleOf(e))}</title><link>${esc(linkOf(e))}</link><guid>${esc(e.id)}</guid><pubDate>${new Date(e.created_at).toUTCString()}</pubDate></item>`,
    ),
    "</channel></rss>",
  ].join("\n");
  // Headers passed here: c.text() would otherwise overwrite content-type
  // with text/plain.
  return c.text(rss, 200, {
    "content-type": "application/rss+xml; charset=utf-8",
    "x-content-type-options": "nosniff",
  });
});

// GET /api/v1/browse/layer-flows — DIRECTIONAL cross-category edge counts
// for the stack diagram + ecosystem chain (§18): {from, to, count} follows
// the relationship subject→object direction (self-pairs excluded), so arrows
// point the way dependencies actually flow.
browseRouter.get("/layer-flows", async (c) => {
  const r = (await db.execute(sql`
    WITH ec AS (
      SELECT e.id, v AS category
      FROM entities e, jsonb_array_elements_text(e.categories) AS v
    )
    SELECT a.category AS a, b.category AS b, COUNT(*)::int AS count
    FROM relationships r
    JOIN ec a ON a.id = r.subject_id
    JOIN ec b ON b.id = r.object_id
    WHERE a.category <> b.category
    GROUP BY 1, 2 ORDER BY count DESC
  `)) as any;
  const rows = (r.rows ?? r) as { a: string; b: string; count: number }[];
  return c.json({
    count: rows.length,
    results: rows.map((x) => ({ from: x.a, to: x.b, count: Number(x.count) })),
  });
});

// GET /api/v1/changelog — API/platform changelog (repo CHANGELOG.md).
browseRouter.get("/changelog", async (c) => {
  try {
    const { readFile } = await import("node:fs/promises");
    let text: string | null = null;
    for (const p of ["./CHANGELOG.md", "/app/CHANGELOG.md", "../CHANGELOG.md"]) {
      try {
        text = await readFile(p, "utf8");
        break;
      } catch {
        continue;
      }
    }
    if (!text) return c.json({ source: null, markdown: "" }, 404);
    return c.json({ source: "CHANGELOG.md", markdown: text });
  } catch {
    return c.json({ source: null, markdown: "" }, 404);
  }
});

// Zero-hit query queue (§42 usage→research loop): recent distinct queries
// that returned nothing — discovery fuel. Empty when logging is young.
async function zeroHitQueue(sample: number): Promise<Record<string, unknown>> {
  try {
    const r = (await db.execute(sql`
      SELECT q, COUNT(*)::int AS n, MAX(created_at) AS last
      FROM query_logs WHERE count = 0 AND created_at > NOW() - INTERVAL '7 days'
      GROUP BY q ORDER BY n DESC, last DESC LIMIT ${sample}
    `)) as any;
    const rows = (r.rows ?? r) as { q: string; n: number; last: string }[];
    return { zero_hit_queries: { count: rows.length, sample: rows } };
  } catch {
    return { zero_hit_queries: { count: 0, sample: [] } };
  }
}

// GET /api/v1/queues — research queues driving the monitor (PRD §26)
browseRouter.get("/queues", async (c) => {
  const sample = Math.min(Number(c.req.query("limit") ?? 10), 50);
  return c.json(
    await cached(`queues:${sample}`, 60_000, async () => {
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
    sql`SELECT e.id, e.slug, e.name, e.type FROM entities e WHERE NOT EXISTS (SELECT 1 FROM relationships r WHERE r.subject_id = e.id OR r.object_id = e.id) LIMIT ${sample}`,
  );
  const unverCount = await q<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM claims WHERE verified = false`,
  );
  const unverSample = await q(
    sql`SELECT c.id, LEFT(c.statement, 140) AS statement, c.subject_entity_id AS subject FROM claims c WHERE c.verified = false ORDER BY c.created_at DESC LIMIT ${sample}`,
  );
  // Conflicting-evidence queue: pending proposals whose verification recorded
  // claim↔claim contradictions — a reviewer must reconcile them.
  const confCount = await q<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM proposals WHERE status = 'pending' AND payload->'verification'->'contradicts' IS NOT NULL AND jsonb_array_length(payload->'verification'->'contradicts') > 0`,
  );
  const confSample = await q(
    sql`SELECT id, agent_id, research_type FROM proposals WHERE status = 'pending' AND payload->'verification'->'contradicts' IS NOT NULL AND jsonb_array_length(payload->'verification'->'contradicts') > 0 ORDER BY created_at DESC LIMIT ${sample}`,
  );
  // NEW ENTITY queue (§26): pending discovery proposals with unapproved
  // candidates — agents approved them into stubs later via the stale loop.
  const newEnt = await q(
    sql`SELECT id, payload->'vertical' AS vertical, payload->'entities' AS entities FROM proposals WHERE status = 'pending' AND research_type = 'vertical_discovery' ORDER BY created_at DESC LIMIT ${sample}`,
  );
  // NEW EVENT queue (§26): staged-but-unprocessed scan hits from recent
  // announcement/release runs, minus urls since sourced or staged pending.
  const recentRuns = await q<{ metrics: any }>(
    sql`SELECT metrics FROM agent_runs WHERE type IN ('announcement_scan', 'release_scan') ORDER BY started_at DESC LIMIT 5`,
  );
  const stagedHits: { title: string; url: string; trigger: string }[] = [];
  for (const r of recentRuns) {
    for (const s of (r.metrics as any)?.staged ?? []) {
      if (s && !s.processed && s.url) stagedHits.push({ title: s.title ?? "", url: s.url, trigger: s.trigger ?? "" });
    }
  }
  const srcUrls = new Set(
    (await q<{ url: string }>(sql`SELECT url FROM sources`)).map((r) => r.url),
  );
  const pendingUrls = new Set<string>();
  try {
    const pend = await q<{ payload: any }>(
      sql`SELECT payload FROM proposals WHERE status = 'pending' LIMIT 200`,
    );
    for (const p of pend) {
      for (const s of (p.payload as any)?.sources ?? []) if (s?.url) pendingUrls.add(s.url);
      if ((p.payload as any)?.announcement?.url) pendingUrls.add((p.payload as any).announcement.url);
    }
  } catch {
    // payload scan edge — fall back to sources-only dedup
  }
  const newEvents = stagedHits.filter((h) => !srcUrls.has(h.url) && !pendingUrls.has(h.url)).slice(0, sample);
  // NEW TECHNOLOGY queue (§26): recent emerging-tech entities + first-seen
  // sub-areas (≤3 uses overall) — novel graph vocabulary needing research.
  const newTech = await q(
    sql`SELECT e.id, e.slug, e.name, e.subcategories FROM entities e
      WHERE e.status <> 'deleted' AND e.categories @> to_jsonb(ARRAY['emerging_technologies'])
      AND e.created_at > NOW() - INTERVAL '30 days'
      ORDER BY e.created_at DESC LIMIT ${sample}`,
  );
  // THIN GRAPH (§26 missing-relationship): 1–2 edges — connected but
  // under-mapped, distinct from zero-edge orphans.
  const thinCount = await q<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM entities e
      WHERE e.status <> 'deleted' AND e.categories <> '[]'::jsonb
      AND (SELECT COUNT(*) FROM relationships r WHERE r.subject_id = e.id OR r.object_id = e.id) BETWEEN 1 AND 2`,
  );
  const thinSample = await q(
    sql`SELECT e.id, e.slug, e.name, e.type FROM entities e
      WHERE e.status <> 'deleted' AND e.categories <> '[]'::jsonb
      AND (SELECT COUNT(*) FROM relationships r WHERE r.subject_id = e.id OR r.object_id = e.id) BETWEEN 1 AND 2
      LIMIT ${sample}`,
  );
  // Duplicate-candidate queue (§23): exact-key collisions (ticker, shared
  // alias element) plus trigram name similarity (guarded — needs pg_trgm).
  // Each pair links straight into the prefilled merge action.
  const dupePairs: { a_slug: string; a_name: string; b_slug: string; b_name: string; signals: string }[] = [];
  try {
    const tickDupes = await q<{ a_slug: string; a_name: string; b_slug: string; b_name: string }>(
      sql`SELECT a.slug AS a_slug, a.name AS a_name, b.slug AS b_slug, b.name AS b_name
        FROM entities a JOIN entities b ON a.id < b.id AND a.ticker <> '' AND a.ticker = b.ticker
        WHERE a.status <> 'deleted' AND b.status <> 'deleted' LIMIT 10`,
    );
    for (const r of tickDupes) dupePairs.push({ ...r, signals: "ticker-exact" });
  } catch {
    // table/column edge — skip
  }
  try {
    const trigDubes = await q<{ a_slug: string; a_name: string; b_slug: string; b_name: string }>(
      sql`SELECT a.slug AS a_slug, a.name AS a_name, b.slug AS b_slug, b.name AS b_name
        FROM entities a JOIN entities b ON a.id < b.id AND a.name % b.name
        WHERE a.status <> 'deleted' AND b.status <> 'deleted'
        ORDER BY similarity(a.name, b.name) DESC LIMIT 10`,
    );
    for (const r of trigDubes) {
      if (!dupePairs.some((d) => d.a_slug === r.a_slug && d.b_slug === r.b_slug)) {
        dupePairs.push({ ...r, signals: "name-trigram" });
      }
    }
  } catch {
    // pg_trgm missing — trigram candidates unavailable
  }
  return {
    stale: { count: Number(staleCount[0]?.count ?? 0), sample: staleSample },
    low_confidence: { count: Number(lowCount[0]?.count ?? 0), sample: lowSample },
    orphans: { count: Number(orphanCount[0]?.count ?? 0), sample: orphanSample },
    unverified_claims: { count: Number(unverCount[0]?.count ?? 0), sample: unverSample },
    conflicting_sources: { count: Number(confCount[0]?.count ?? 0), sample: confSample },
    duplicates: { count: dupePairs.length, sample: dupePairs.slice(0, sample) },
    ...(await zeroHitQueue(sample)),
    new_entities: { count: newEnt.length, sample: newEnt },
    new_events: { count: newEvents.length, sample: newEvents },
    new_technologies: { count: newTech.length, sample: newTech },
    thin_graph: { count: Number(thinCount[0]?.count ?? 0), sample: thinSample },
  };
    })
  );
});

// GET /api/v1/metrics — product metrics (PRD §39) + North Star (§40).
// Definitions live in the `definitions` block of the response. Automation is
// an estimate (no origin column exists yet); verified-relationships is null
// for the same reason — both stated, never faked.
//
// North Star comes in two versions: v1 is the literal PRD product
// (entities × verified_claims × relationships × freshness_frac — note entities
// algebraically cancels, so v1 is blind to curation); v2 is the stub-proof
// revision (researched × verified_share × capped orphan-penalized
// connectivity × SLA freshness). The dashboard leads with v2.
async function historyDepth(): Promise<{
  history_transitions: number;
  entities_with_history: number;
}> {
  try {
    const r = (await db.execute(sql`
      SELECT COUNT(*)::int AS transitions, COUNT(DISTINCT entity_id)::int AS entities FROM change_events
    `)) as any;
    const row = (r.rows ?? r)[0] ?? {};
    return {
      history_transitions: Number(row.transitions ?? 0),
      entities_with_history: Number(row.entities ?? 0),
    };
  } catch {
    return { history_transitions: 0, entities_with_history: 0 };
  }
}

async function computeMetrics(period: number) {
  await ensureSchemaColumns();
  const one = async <T>(s: ReturnType<typeof sql>): Promise<T> => {
    const r = (await db.execute(s)) as any;
    const rows = (r.rows ?? r) as T[];
    return rows[0];
  };
  const ent = await one<{ total: string; researched: string; avg_conf: string; stubs: string }>(
    sql`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE description <> '')::int AS researched, COALESCE(AVG(confidence), 0)::float AS avg_conf, COUNT(*) FILTER (WHERE categories = '[]'::jsonb AND (description = '' OR description IS NULL))::int AS stubs FROM entities`,
  );
  const rel = await one<{ total: string }>(
    sql`SELECT COUNT(*)::int AS total FROM relationships`,
  );
  const orph = await one<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM entities e WHERE NOT EXISTS (SELECT 1 FROM relationships r WHERE r.subject_id = e.id OR r.object_id = e.id)`,
  );
  const fresh = await one<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM entities WHERE last_researched_at > NOW() - (${period}::int * INTERVAL '1 day')`,
  );
  // Tier-aware SLA freshness: share of entities meeting their next_research_at
  // deadline, split by cadence tier (daily infra / weekly / monthly /
  // quarterly+). Tiers mirror researchTier() in lib/freshness.
  const sla = await one<{ meeting: string }>(
    sql`SELECT COUNT(*) FILTER (WHERE next_research_at > NOW())::int AS meeting FROM entities`,
  );
  const slaTiers = await one<{ daily: string; weekly: string; monthly: string; rest: string }>(
    sql`SELECT
      COUNT(*) FILTER (WHERE next_research_at > NOW() AND type IN ('data_center', 'facility', 'energy_project'))::int AS daily,
      COUNT(*) FILTER (WHERE next_research_at > NOW() AND ticker IS NOT NULL AND ticker <> '' AND type NOT IN ('data_center', 'facility', 'energy_project'))::int AS weekly,
      COUNT(*) FILTER (WHERE next_research_at > NOW() AND type IN ('research_lab', 'university'))::int AS monthly,
      COUNT(*) FILTER (WHERE next_research_at > NOW() AND type NOT IN ('data_center', 'facility', 'energy_project', 'research_lab', 'university') AND (ticker IS NULL OR ticker = ''))::int AS rest
      FROM entities`,
  );
  const clm = await one<{ total: string; sourced: string; verified: string; avg_conf: string }>(
    sql`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE jsonb_array_length(source_ids) > 0)::int AS sourced, COUNT(*) FILTER (WHERE verified = true)::int AS verified, COALESCE(AVG(confidence), 0)::float AS avg_conf FROM claims`,
  );
  const relSrc = await one<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM relationships WHERE jsonb_array_length(source_ids) > 0`,
  );
  // Auditability metrics (spec §§10-11): multi-source claims, hashed
  // sources, conflict-flagged proposals.
  const audit = await one<{ multi: string; hashed: string; srctotal: string; conflicts: string }>(
    sql`SELECT
      (SELECT COUNT(*)::int FROM claims WHERE jsonb_array_length(source_ids) > 1) AS multi,
      (SELECT COUNT(*)::int FROM sources WHERE content_hash <> '') AS hashed,
      (SELECT COUNT(*)::int FROM sources) AS srctotal,
      (SELECT COUNT(*)::int FROM proposals WHERE payload->'verification'->'contradicts' IS NOT NULL AND jsonb_array_length(payload->'verification'->'contradicts') > 0) AS conflicts`,
  );
  const relVer = await one<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM relationships WHERE verified = true`,
  );
  const rev = await db.execute(
    sql`SELECT status, COUNT(*)::int AS count FROM proposals GROUP BY status`,
  );
  const revRows = ((rev as any).rows ?? rev) as { status: string; count: number }[];
  const byStatus: Record<string, number> = {};
  for (const r of revRows) byStatus[r.status] = Number(r.count);
  const reviewed = (byStatus["published"] ?? 0) + (byStatus["rejected"] ?? 0);
  const totalProps = Object.values(byStatus).reduce((a, b) => a + b, 0);
  const agentAdded = await one<{ count: string }>(
    sql`SELECT COUNT(*)::int AS count FROM entities WHERE confidence < 0.8`,
  );
  const disc = async (table: string) => {
    const r = (await db.execute(
      sql`SELECT to_char(created_at, 'YYYY-MM') AS month, COUNT(*)::int AS count FROM ${sql.raw(table)} GROUP BY 1 ORDER BY 1`,
    )) as any;
    return (r.rows ?? r) as { month: string; count: number }[];
  };
  const total = Number(ent.total);
  const researched = Number(ent.researched);
  const freshCount = Number(fresh.count);
  const verifiedClaims = Number(clm.verified);
  const totalClaims = Number(clm.total);
  const relTotal = Number(rel.total);
  const orphans = Number(orph.count);
  const freshFrac = total ? freshCount / total : 0;
  const slaMeeting = Number(sla.meeting);
  const slaFrac = total ? slaMeeting / total : 0;
  // v2: proportion-based (Laplace-smoothed), connectivity capped at 5 and
  // orphan-penalized, freshness as SLA share. Junk stubs dilute researched
  // share, verified share, connectivity, and SLA alike — correct incentive.
  const verifiedShare = (verifiedClaims + 1) / (totalClaims + 2);
  const connectivityV2 = total
    ? Math.min(relTotal / total, 5) * (1 - orphans / total)
    : 0;
  const compositeV2 = researched * verifiedShare * connectivityV2 * slaFrac;
  return {
    generated_at: new Date().toISOString(),
    period_days: period,
    coverage: {
      total,
      researched: Number(ent.researched),
      pct: total ? Number(ent.researched) / total : 0,
      stubs: Number(ent.stubs),
    },
    connectivity: {
      avg_relationships: total ? relTotal / total : 0,
      relationships: relTotal,
      orphans,
      // Compounding deltas (§43): connection density + validation share are
      // the moat's vital signs; history depth shows temporal coverage.
      density: total ? relTotal / total : 0,
      verified_share: totalClaims ? verifiedClaims / totalClaims : 0,
    },
    freshness: { in_target: freshCount, pct: freshFrac },
    freshness_sla: {
      meeting: slaMeeting,
      pct: slaFrac,
      by_tier: {
        daily_infra: Number(slaTiers.daily),
        weekly_public: Number(slaTiers.weekly),
        monthly_labs: Number(slaTiers.monthly),
        rest: Number(slaTiers.rest),
      },
    },
    evidence: {
      claims_pct: totalClaims ? Number(clm.sourced) / totalClaims : 0,
      claims_sourced: Number(clm.sourced),
      total_claims: totalClaims,
      claims_multi_source: Number(audit.multi),
      claims_multi_source_pct: totalClaims ? Number(audit.multi) / totalClaims : 0,
      relationships_pct: relTotal ? Number(relSrc.count) / relTotal : 0,
      sources_hashed: Number(audit.hashed),
      sources_hashed_pct: Number(audit.srctotal) ? Number(audit.hashed) / Number(audit.srctotal) : 0,
      proposals_with_conflicts: Number(audit.conflicts),
      // History depth (§43 compounding): total transitions + entities with
      // any recorded history — the temporal moat, measurable.
      ...(await historyDepth()),
    },
    confidence: { entities_avg: Number(ent.avg_conf), claims_avg: Number(clm.avg_conf) },
    review: {
      published: byStatus["published"] ?? 0,
      rejected: byStatus["rejected"] ?? 0,
      pending: byStatus["pending"] ?? 0,
      pct_reviewed: totalProps ? reviewed / totalProps : 0,
    },
    discovery: {
      entities_by_month: await disc("entities"),
      relationships_by_month: await disc("relationships"),
    },
    estimates: {
      automation_pct: total ? Number(agentAdded.count) / total : 0,
      automation_methodology:
        "No origin column exists; estimated as share of entities with confidence < 0.8 (seed baseline clusters ≥ 0.8).",
      verified_relationships: Number(relVer.count),
    },
    north_star: {
      entities: total,
      verified_claims: verifiedClaims,
      relationships: relTotal,
      freshness_frac: freshFrac,
      composite: total * verifiedClaims * relTotal * freshFrac,
      researched,
      verified_share: verifiedShare,
      connectivity_v2: connectivityV2,
      sla_frac: slaFrac,
      composite_v2: compositeV2,
      formula_v2:
        "researched × verified_share (Laplace-smoothed) × connectivity capped at 5, orphan-penalized × SLA freshness share",
    },
    definitions: {
      researched: "entity has a non-empty description",
      relevant: "n/a (not separately tracked; categorized entities power discovery surfaces)",
      target_period: `last_researched_at within the last ${period} days (PRD leaves the period undefined)`,
      freshness_sla: "share of entities meeting their next_research_at deadline (kind-aware tiers: daily infra, weekly public-co, monthly labs, quarterly+ rest; by_tier splits the meeting count)",
      verified_relationship: "edge approved via a verified proposal batch (stamped on materialize)",
    },
  };
}

browseRouter.get("/metrics", async (c) => {
  const period = Math.min(Math.max(Number(c.req.query("period") ?? 30) || 30, 1), 365);
  return c.json(await cached(`metrics:${period}`, 300_000, () => computeMetrics(period)));
});

// Additive-only schema ensures (no external migration needed — the API owns
// its schema here; drizzle schema.ts is source of truth). IF NOT EXISTS makes
// these safe to run on hot paths; Postgres short-circuits when present.
export async function ensureSchemaColumns() {
  await db.execute(sql`
    ALTER TABLE relationships ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT false
  `);
  await db.execute(sql`
    ALTER TABLE claims ADD COLUMN IF NOT EXISTS agent_id TEXT
  `);
  await db.execute(sql`
    ALTER TABLE sources ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ
  `);
  await db.execute(sql`
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS subcategories JSONB NOT NULL DEFAULT '[]'
  `);
  await db.execute(sql`
    ALTER TABLE relationships ADD COLUMN IF NOT EXISTS agent_id TEXT
  `);
  await db.execute(sql`
    ALTER TABLE sources ADD COLUMN IF NOT EXISTS content_hash TEXT NOT NULL DEFAULT ''
  `);
  // Search scale layer (each guarded: missing perms must never break boot).
  // pg_trgm powers typo-tolerant suggestions; search_tsv + GIN indexes power
  // ranked full-text recall alongside the AND-token ILIKE path.
  const guarded = async (s: ReturnType<typeof sql>) => {
    try {
      await db.execute(s);
    } catch {
      // extension/install privileges vary by host (Coolify vs local)
    }
  };
  await guarded(sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
  await guarded(sql`CREATE EXTENSION IF NOT EXISTS vector`);
  // FTS recall covers name + description + aliases + ticker + categories
  // (§32 entity resolution at query time). A generated column cannot be
  // altered in place: detect the OLD shape (name+description only) by its
  // generation expression and rebuild once.
  try {
    const expr = (await db.execute(sql`
      SELECT pg_get_expr(adbin, adrelid) AS e FROM pg_attrdef
      WHERE adrelid = 'entities'::regclass AND adnum = (
        SELECT attnum FROM pg_attribute WHERE attrelid = 'entities'::regclass AND attname = 'search_tsv')`)) as any;
    const cur = String((expr.rows ?? expr)[0]?.e ?? "");
    if (cur && !cur.includes("aliases") && !cur.includes("ticker")) {
      await db.execute(sql`ALTER TABLE entities DROP COLUMN search_tsv`);
    }
  } catch {
    // expression check edge — fall through to creation
  }
  await guarded(sql`
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS search_tsv tsvector
    GENERATED ALWAYS AS (to_tsvector('english', coalesce(name, '') || ' ' || coalesce(description, '') || ' ' || coalesce(aliases::text, '') || ' ' || coalesce(ticker, '') || ' ' || coalesce(categories::text, ''))) STORED
  `);
  // Semantic layer (§32): per-entity embedding + HNSW cosine index.
  // Backfilled by POST /browse/embeddings/backfill; queries blend when set.
  await guarded(sql`ALTER TABLE entities ADD COLUMN IF NOT EXISTS embedding vector(1536)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS entities_embedding_hnsw_idx ON entities USING hnsw (embedding vector_cosine_ops)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS entities_search_tsv_idx ON entities USING GIN (search_tsv)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS entities_name_trgm_idx ON entities USING GIN (name gin_trgm_ops)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS entities_desc_trgm_idx ON entities USING GIN (description gin_trgm_ops)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS entities_categories_gin_idx ON entities USING GIN (categories)`);
  // Hot-path indexes (§31): history/series reads, source-evidence joins,
  // research scheduling, dedup lookups, run feeds.
  await guarded(sql`CREATE INDEX IF NOT EXISTS change_events_entity_created_idx ON change_events (entity_id, created_at DESC)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS claims_source_ids_gin_idx ON claims USING GIN (source_ids)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS relationships_source_ids_gin_idx ON relationships USING GIN (source_ids)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS entities_next_research_idx ON entities (next_research_at ASC NULLS FIRST)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS entities_confidence_idx ON entities (confidence)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS sources_url_idx ON sources (url)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS agent_runs_started_idx ON agent_runs (started_at DESC)`);
  await guarded(sql`CREATE INDEX IF NOT EXISTS proposals_status_created_idx ON proposals (status, created_at DESC)`);
  await db.execute(sql`
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS criticality_score INTEGER
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      subscription_id TEXT,
      event_type TEXT NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS agent_id TEXT UNIQUE
  `);
  await db.execute(sql`
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS owner_contact TEXT
  `);
  await db.execute(sql`
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ
  `);
  await db.execute(sql`
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ
  `);
  await db.execute(sql`
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT 'developer'
  `);
  await db.execute(sql`
    ALTER TABLE api_keys ALTER COLUMN rate_limit DROP NOT NULL
  `);
  // Legacy rows predate tier defaults: NULL the old blanket 1000 so tier
  // budgets apply (custom overrides were impossible before, so nothing lost).
  await db.execute(sql`
    UPDATE api_keys SET rate_limit = NULL WHERE rate_limit = 1000
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS rate_buckets (
      key_id TEXT NOT NULL,
      window_start TIMESTAMPTZ NOT NULL,
      count INTEGER NOT NULL DEFAULT 0
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS rate_buckets_key_window_idx ON rate_buckets (key_id, window_start)
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS api_usage (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      key_id TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      requests INTEGER NOT NULL DEFAULT 0,
      cost_sum INTEGER NOT NULL DEFAULT 0
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS api_usage_key_endpoint_window_idx ON api_usage (key_id, endpoint, window_start)
  `);
  // Cost accounting (§sustainability): per-completion LLM log + vendor
  // credit counters. Mirrors the drizzle schema (llm_costs, vendor_usage).
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS llm_costs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      key_id TEXT,
      endpoint TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'research',
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      usd_micros BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS llm_costs_key_created_idx ON llm_costs (key_id, created_at DESC)
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vendor_usage (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      vendor TEXT NOT NULL,
      window_month TEXT NOT NULL,
      credits INTEGER NOT NULL DEFAULT 0,
      calls INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS vendor_usage_vendor_month_idx ON vendor_usage (vendor, window_month)
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS watchlists (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      entity_ids JSONB NOT NULL DEFAULT '[]',
      category TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'public'
  `);
  await db.execute(sql`
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS org_id TEXT
  `);
  await db.execute(sql`
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS org_id TEXT
  `);
  await db.execute(sql`
    ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS agent_id TEXT UNIQUE
  `);
  await db.execute(sql`
    UPDATE api_keys SET agent_id = 'agent-' || substr(id::text, 1, 8) WHERE agent_id IS NULL
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS subscriptions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      key_id TEXT,
      org_id TEXT,
      provider TEXT NOT NULL,
      provider_ref TEXT,
      plan TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      current_period_end TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS payments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      provider TEXT NOT NULL,
      provider_ref TEXT,
      amount_usd NUMERIC(12,2),
      currency TEXT,
      token_discount_pct INTEGER NOT NULL DEFAULT 0,
      key_id TEXT,
      plan TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS query_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      q TEXT NOT NULL,
      filters JSONB NOT NULL DEFAULT '{}',
      count INTEGER NOT NULL DEFAULT 0,
      ms INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS query_logs_created_idx ON query_logs (created_at DESC)
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS key_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT NOT NULL,
      use_case TEXT NOT NULL DEFAULT '',
      tier_requested TEXT NOT NULL DEFAULT 'developer',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS agent_jobs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      type TEXT NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      run_id TEXT,
      idempotency TEXT UNIQUE,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      claimed_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ
    )
  `);
}

// Metric snapshots table: created on first write (same pattern as above).
async function ensureSnapshotsTable() {
  await ensureSchemaColumns();
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS metric_snapshots (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      period_days INTEGER NOT NULL DEFAULT 30,
      entities INTEGER NOT NULL,
      researched INTEGER NOT NULL,
      verified_claims INTEGER NOT NULL,
      total_claims INTEGER NOT NULL,
      relationships INTEGER NOT NULL,
      orphans INTEGER NOT NULL,
      fresh_count INTEGER NOT NULL,
      sla_meeting INTEGER NOT NULL,
      composite_v1 NUMERIC(20,4) NOT NULL,
      composite_v2 NUMERIC(20,6) NOT NULL
    )
  `);
}

// POST /api/v1/metrics/snapshot (protected) — persist the current metrics for
// trend history. Called nightly after the monitor run + once manually at deploy.
browseRouter.post("/metrics/snapshot", agentAuth("publish"), async (c) => {
  await ensureSnapshotsTable();
  const period = Math.min(Math.max(Number(c.req.query("period") ?? 30) || 30, 1), 365);
  const m = await computeMetrics(period);
  const [row] = await db
    .insert(metricSnapshots)
    .values({
      periodDays: period,
      entities: m.coverage.total,
      researched: m.coverage.researched,
      verifiedClaims: m.north_star.verified_claims,
      totalClaims: m.evidence.total_claims,
      relationships: m.north_star.relationships,
      orphans: m.connectivity.orphans,
      freshCount: m.freshness.in_target,
      slaMeeting: m.freshness_sla.meeting,
      compositeV1: String(m.north_star.composite),
      compositeV2: String(m.north_star.composite_v2),
    })
    .returning({ id: metricSnapshots.id, generatedAt: metricSnapshots.generatedAt });
  return c.json({ ok: true, id: row.id, generated_at: row.generatedAt }, 201);
});

// GET /api/v1/metrics/history?days=90 — snapshot trend for the dashboard chart.
browseRouter.get("/metrics/history", async (c) => {
  const days = Math.min(Math.max(Number(c.req.query("days") ?? 90) || 90, 1), 365);
  await ensureSnapshotsTable();
  const r = (await db.execute(sql`
    SELECT id, generated_at, period_days, entities, researched, verified_claims,
      total_claims, relationships, orphans, fresh_count, sla_meeting,
      composite_v1, composite_v2
    FROM metric_snapshots
    WHERE generated_at > NOW() - (${days}::int * INTERVAL '1 day')
    ORDER BY generated_at ASC
  `)) as any;
  const rows = (r.rows ?? r) as any[];
  return c.json({
    count: rows.length,
    results: rows.map((s) => ({
      id: s.id,
      generated_at: s.generated_at,
      period_days: Number(s.period_days),
      entities: Number(s.entities),
      researched: Number(s.researched),
      verified_claims: Number(s.verified_claims),
      total_claims: Number(s.total_claims),
      relationships: Number(s.relationships),
      orphans: Number(s.orphans),
      fresh_count: Number(s.fresh_count),
      sla_meeting: Number(s.sla_meeting),
      composite_v1: Number(s.composite_v1),
      composite_v2: Number(s.composite_v2),
    })),
  });
});

// GET /api/v1/change-events — field-level change history (PRD §24)
browseRouter.get("/change-events", async (c) => {
  const { limit, offset } = parsePagination(c, 50, 200);
  const entityId = c.req.query("entity_id");
  const rows = await db
    .select()
    .from(changeEvents)
    .where(entityId ? eq(changeEvents.entityId, entityId) : undefined)
    .orderBy(desc(changeEvents.createdAt))
    .limit(limit)
    .offset(offset);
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
