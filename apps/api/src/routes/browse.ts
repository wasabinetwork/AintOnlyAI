import { Hono } from "hono";
import { eq, and, sql, desc, inArray } from "drizzle-orm";
import { db } from "../db";
import { entities, relationships, claims, sources, changeEvents, metricSnapshots, events } from "../db/schema";
import { protect } from "../lib/auth";
import { parsePagination } from "./entities";
import {
  serializeSource,
  serializeClaim,
  serializeRelationship,
  serializeEntity,
} from "../lib/serialize";
import { contentHashFor, reliabilityFor } from "../lib/sources";
import { nextResearchDate } from "../lib/freshness";

export const browseRouter = new Hono();

// GET /api/v1/search?q= — research-tool search: tokenized multi-word AND
// matching, relevance ranking, grouped payload (entities by family +
// relationships + research + recent developments), flat `results` for compat.
const SEARCH_TELEMETRY = { queries: 0, totalMs: 0, last: null as null | { q: string; count: number; ms: number } };

const GROUP_OF: Record<string, string> = {
  company: "companies",
  organization: "companies",
  fund: "companies",
  investment: "companies",
  technology: "technologies",
  semiconductor: "technologies",
  hardware_component: "technologies",
  research_lab: "labs",
  university: "labs",
  product: "products",
  facility: "facilities",
  data_center: "facilities",
  energy_project: "facilities",
  project: "projects",
  github_repository: "projects",
};
const RESEARCH_TYPES = ["paper", "dataset", "research_lab", "university", "github_repository", "standard"];

function tokenize(q: string): string[] {
  return q.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((t) => t.length > 1);
}

// Full-text capability probe (cached): pg_trgm extension + search_tsv column.
// Coolify Postgres has them after ensureSchemaColumns; local DBs may not.
let FT_CAPS: { trgm: boolean; tsv: boolean } | null = null;
async function fulltextCaps(): Promise<{ trgm: boolean; tsv: boolean }> {
  if (FT_CAPS) return FT_CAPS;
  try {
    const r = (await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM pg_extension WHERE extname = 'pg_trgm') AS trgm,
        (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'entities' AND column_name = 'search_tsv') AS tsv
    `)) as any;
    const row = (r.rows ?? r)[0] ?? {};
    FT_CAPS = { trgm: Number(row.trgm) > 0, tsv: Number(row.tsv) > 0 };
  } catch {
    FT_CAPS = { trgm: false, tsv: false };
  }
  return FT_CAPS;
}

browseRouter.get("/search", async (c) => {
  const started = Date.now();
  const q = (c.req.query("q") ?? "").trim();
  const { limit, offset } = parsePagination(c, 30, 100);
  const sortRaw = c.req.query("sort");
  const sort = sortRaw === "recent" || sortRaw === "connections" ? sortRaw : "relevance";
  const tokens = tokenize(q);
  const filters: any[] = [sql`${entities.status} <> 'deleted'`];
  // Tokenized AND: every token must hit name, description, or categories.
  // ("optical AI infrastructure" matches optics rows without the phrase.)
  for (const t of tokens) {
    const like = `%${t}%`;
    filters.push(
      sql`(${entities.name} ILIKE ${like} OR ${entities.description} ILIKE ${like} OR ${entities.categories}::text ILIKE ${like})`,
    );
  }
  const type = c.req.query("type");
  if (type) filters.push(eq(entities.type, type));
  const category = c.req.query("category");
  if (category) filters.push(sql`${entities.categories} @> to_jsonb(ARRAY[${category}])`);
  const subcategory = c.req.query("subcategory");
  if (subcategory) filters.push(sql`${entities.subcategories} @> to_jsonb(ARRAY[${subcategory}])`);
  if (c.req.query("verified") === "1") filters.push(sql`${entities.lastVerifiedAt} IS NOT NULL`);
  if (c.req.query("has_ticker") === "1") {
    filters.push(sql`${entities.ticker} IS NOT NULL AND ${entities.ticker} <> ''`);
  }
  if (c.req.query("hide_stubs") === "1") {
    filters.push(sql`jsonb_array_length(${entities.categories}) > 0`);
  }
  const where = filters.length ? and(...filters) : undefined;
  const fullLike = `%${q}%`;
  const caps = await fulltextCaps();
  // Ranked ordering: tsvector rank first when available, then exact-phrase
  // name match, verified stamp, adjacency score, recency.
  const relevanceOrder =
    caps.tsv && tokens.length > 0
      ? sql`ts_rank(search_tsv, plainto_tsquery('english', ${q})) DESC, CASE WHEN ${entities.name} ILIKE ${fullLike} THEN 0 ELSE 1 END, CASE WHEN ${entities.lastVerifiedAt} IS NOT NULL THEN 0 ELSE 1 END, ${entities.aiAdjacencyScore} DESC NULLS LAST, ${entities.updatedAt} DESC`
      : sql`CASE WHEN ${entities.name} ILIKE ${fullLike} THEN 0 ELSE 1 END, CASE WHEN ${entities.lastVerifiedAt} IS NOT NULL THEN 0 ELSE 1 END, ${entities.aiAdjacencyScore} DESC NULLS LAST, ${entities.updatedAt} DESC`;
  const orderBy =
    sort === "recent"
      ? desc(entities.updatedAt)
      : sort === "connections"
        ? sql`${entities.aiAdjacencyScore} DESC NULLS LAST`
        : relevanceOrder;
  const totalRows = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(entities)
    .where(where);
  const total = Number((totalRows as any[])[0]?.n ?? (totalRows as any).rows?.[0]?.n ?? 0);
  const rows = await db.select().from(entities).where(where).orderBy(orderBy).limit(limit).offset(offset);
  const flat = rows.map(serializeEntity);

  // Groups: computed from a capped pool (200) of top-ranked matches.
  const pool = await db.select().from(entities).where(where).orderBy(orderBy).limit(200);
  const poolIds = pool.map((e) => e.id);
  const groups: Record<string, unknown[]> = {
    companies: [],
    technologies: [],
    labs: [],
    products: [],
    facilities: [],
    projects: [],
    other: [],
    relationships: [],
    research: [],
    recent_developments: [],
  };
  for (const e of pool) {
    const g = GROUP_OF[e.type] ?? "other";
    if ((groups[g] as unknown[]).length < 8) (groups[g] as unknown[]).push(serializeEntity(e));
    if (RESEARCH_TYPES.includes(e.type) && (groups.research as unknown[]).length < 8) {
      (groups.research as unknown[]).push(serializeEntity(e));
    }
  }
  if (poolIds.length > 0) {
    const relRows = await db
      .select()
      .from(relationships)
      .where(sql`${relationships.subjectId} IN ${poolIds} OR ${relationships.objectId} IN ${poolIds}`)
      .limit(20);
    groups.relationships = relRows.map(serializeRelationship);
  }
  if (tokens.length > 0) {
    const claimConds: any[] = [];
    for (const t of tokens) {
      claimConds.push(sql`${claims.statement} ILIKE ${`%${t}%`}`);
    }
    const claimRows = await db
      .select()
      .from(claims)
      .where(and(...claimConds))
      .orderBy(sql`${claims.verified} DESC, ${claims.createdAt} DESC`)
      .limit(10);
    groups.recent_developments = claimRows.map(serializeClaim);
    // Typed news events whose payload text matches all tokens (kind in the
    // row; event-time ordered). Merged ahead of claims below by the UI.
    const evConds: any[] = [];
    for (const t of tokens) {
      evConds.push(sql`${events.payload}::text ILIKE ${`%${t}%`}`);
    }
    try {
      const evRows = await db
        .select()
        .from(events)
        .where(and(...evConds))
        .orderBy(desc(events.createdAt))
        .limit(5);
      groups.recent_developments = [
        ...evRows.map((e) => ({
          id: e.id,
          kind: "news_event",
          news_kind: e.type,
          title: ((e.payload ?? {}) as any).title ?? ((e.payload ?? {}) as any).statement ?? e.type,
          url: ((e.payload ?? {}) as any).url ?? null,
          created_at: e.createdAt,
        })),
        ...(groups.recent_developments as unknown[]),
      ].slice(0, 10);
    } catch {
      // events payload shape edge — claims group still stands
    }
  }
  // Typo fallback ("did you mean"): trigram similarity over names when
  // nothing matched. "nvdia" → NVIDIA.
  let suggestion: { name: string; slug: string; type: string } | null = null;
  if (total === 0 && caps.trgm && q.length >= 3) {
    try {
      const sug = (await db.execute(sql`
        SELECT name, slug, type FROM entities
        WHERE name % ${q} AND jsonb_array_length(categories) > 0 AND status <> 'deleted'
        ORDER BY similarity(name, ${q}) DESC LIMIT 1
      `)) as any;
      const hit = (sug.rows ?? sug)[0];
      if (hit) suggestion = { name: hit.name, slug: hit.slug, type: hit.type };
    } catch {
      suggestion = null;
    }
  }
  const ms = Date.now() - started;
  SEARCH_TELEMETRY.queries++;
  SEARCH_TELEMETRY.totalMs += ms;
  SEARCH_TELEMETRY.last = { q, count: total, ms };
  return c.json({ count: total, results: flat, groups, suggestion });
});

// GET /api/v1/search/stats — query telemetry (in-memory since boot).
browseRouter.get("/search/stats", (c) => {
  return c.json({
    queries: SEARCH_TELEMETRY.queries,
    avg_ms: SEARCH_TELEMETRY.queries ? Math.round(SEARCH_TELEMETRY.totalMs / SEARCH_TELEMETRY.queries) : 0,
    last: SEARCH_TELEMETRY.last,
  });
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
browseRouter.post("/sources/backfill", protect(), async (c) => {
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
  return c.json({ updated, remaining_hint: rows.length === limit ? "more remain, call again" : "done" });
});

// POST /api/v1/freshness/backfill (admin-only) — one-off timestamp repair:
// rows with NULL last/next_research_at (seed/stub legacy) get
// lastResearchedAt=createdAt and a kind-appropriate next deadline.
browseRouter.post("/freshness/backfill", protect(), async (c) => {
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
  return c.json({ updated, remaining_hint: rows.length === limit ? "more remain, call again" : "done" });
});

// POST /api/v1/validity/backfill (admin-only) — conservative valid_from
// repair (§24): claims with NULL validity whose cited sources carry
// publication dates get valid_from = earliest cited published_at.
// ?dry=1 previews without writing. NULL semantics documented: unknown,
// never "since forever".
browseRouter.post("/validity/backfill", protect(), async (c) => {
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
  return c.json({
    stale: { count: Number(staleCount[0]?.count ?? 0), sample: staleSample },
    low_confidence: { count: Number(lowCount[0]?.count ?? 0), sample: lowSample },
    orphans: { count: Number(orphanCount[0]?.count ?? 0), sample: orphanSample },
    unverified_claims: { count: Number(unverCount[0]?.count ?? 0), sample: unverSample },
    conflicting_sources: { count: Number(confCount[0]?.count ?? 0), sample: confSample },
    duplicates: { count: dupePairs.length, sample: dupePairs.slice(0, sample) },
    new_entities: { count: newEnt.length, sample: newEnt },
    new_events: { count: newEvents.length, sample: newEvents },
    new_technologies: { count: newTech.length, sample: newTech },
    thin_graph: { count: Number(thinCount[0]?.count ?? 0), sample: thinSample },
  });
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
  return c.json(await computeMetrics(period));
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
  await guarded(sql`
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS search_tsv tsvector
    GENERATED ALWAYS AS (to_tsvector('english', coalesce(name, '') || ' ' || coalesce(description, ''))) STORED
  `);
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
browseRouter.post("/metrics/snapshot", protect(), async (c) => {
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
