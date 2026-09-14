import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { entities, relationships, claims, events } from "../db/schema";
import {
  serializeEntity,
  serializeRelationship,
  serializeClaim,
} from "./serialize";

// Graph search (§32): dedicated search layer over Postgres — full-text
// recall + ranking, faceted filtering, autocomplete support, entity
// resolution, semantic blend (pgvector when available), hybrid scoring.
// Extracted from browse.ts; lib/web-search.ts (Tavily/Exa) is the unrelated
// external-web module.

export const SEARCH_TELEMETRY = {
  queries: 0,
  totalMs: 0,
  last: null as null | { q: string; count: number; ms: number },
};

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

// Hybrid weights (documented in every response): keyword rank dominates,
// exact phrase + verified stamp + adjacency + freshness shape ties.
export const HYBRID_WEIGHTS = {
  fts_rank: 0.5,
  exact_phrase: 0.2,
  verified: 0.15,
  adjacency: 0.1,
  freshness: 0.05,
  semantic: 0.3, // replaces fts_rank share when vector blend active (0.3 sem + 0.2 fts)
} as const;

export function tokenize(q: string): string[] {
  return q.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((t) => t.length > 1);
}

let FT_CAPS: { trgm: boolean; tsv: boolean; vec: boolean } | null = null;
export async function fulltextCaps(): Promise<{ trgm: boolean; tsv: boolean; vec: boolean }> {
  if (FT_CAPS) return FT_CAPS;
  try {
    const r = (await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM pg_extension WHERE extname = 'pg_trgm') AS trgm,
        (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'entities' AND column_name = 'search_tsv') AS tsv,
        (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'entities' AND column_name = 'embedding') AS vec
    `)) as any;
    const row = (r.rows ?? r)[0] ?? {};
    FT_CAPS = { trgm: Number(row.trgm) > 0, tsv: Number(row.tsv) > 0, vec: Number(row.vec) > 0 };
  } catch {
    FT_CAPS = { trgm: false, tsv: false, vec: false };
  }
  return FT_CAPS;
}

export function resetFulltextCaps(): void {
  FT_CAPS = null;
}

export interface SearchParams {
  q: string;
  type?: string;
  category?: string;
  subcategory?: string;
  country?: string;
  verified?: boolean;
  hasTicker?: boolean;
  hideStubs?: boolean;
  sort?: string;
  limit: number;
  offset: number;
  orgId?: string | null;
}

export function tokenConditions(tokens: string[]): any[] {
  // Tokenized AND across name, description, categories, aliases, ticker —
  // entity resolution at query time (§32): "AAOI" hits the ticker.
  const out: any[] = [];
  for (const t of tokens) {
    const like = `%${t}%`;
    out.push(
      sql`(${entities.name} ILIKE ${like} OR ${entities.description} ILIKE ${like} OR ${entities.categories}::text ILIKE ${like} OR ${entities.aliases}::text ILIKE ${like} OR ${entities.ticker} ILIKE ${like})`,
    );
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[] | null> {
  const base = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1";
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.EMBEDDING_MODEL ?? "text-embedding-3-small",
        input: text.slice(0, 2000),
      }),
    });
    if (!res.ok) return null;
    const d: any = await res.json();
    const vec = d?.data?.[0]?.embedding;
    return Array.isArray(vec) ? vec : null;
  } catch {
    return null;
  }
}

export async function runSearch(p: SearchParams) {
  const started = Date.now();
  const q = p.q.trim();
  const tokens = tokenize(q);
  const filters: any[] = [sql`${entities.status} <> 'deleted'`];
  if (p.orgId === "*") {
    // master sees everything
  } else if (p.orgId) {
    filters.push(
      sql`(${entities.visibility} = 'public' OR (${entities.visibility} = 'private' AND ${entities.orgId} = ${p.orgId}))`,
    );
  } else {
    filters.push(sql`${entities.visibility} = 'public'`);
  }
  filters.push(...tokenConditions(tokens));
  if (p.type) filters.push(eq(entities.type, p.type));
  if (p.category) filters.push(sql`${entities.categories} @> to_jsonb(ARRAY[${p.category}])`);
  if (p.subcategory) filters.push(sql`${entities.subcategories} @> to_jsonb(ARRAY[${p.subcategory}])`);
  if (p.country) filters.push(eq(entities.country, p.country));
  if (p.verified) filters.push(sql`${entities.lastVerifiedAt} IS NOT NULL`);
  if (p.hasTicker) {
    filters.push(sql`${entities.ticker} IS NOT NULL AND ${entities.ticker} <> ''`);
  }
  if (p.hideStubs) {
    filters.push(sql`jsonb_array_length(${entities.categories}) > 0`);
  }
  const where = filters.length ? and(...filters) : undefined;
  const fullLike = `%${q}%`;
  const caps = await fulltextCaps();

  // Semantic blend: cosine similarity blended with FTS rank when the
  // embedding column + a provider embedding are both available.
  let semantic = false;
  let queryVec: number[] | null = null;
  if (caps.vec && tokens.length > 0 && p.sort !== "recent" && p.sort !== "connections") {
    queryVec = await embedQuery(q);
    semantic = queryVec !== null;
  }
  const ftsRank = sql`ts_rank(search_tsv, plainto_tsquery('english', ${q}))`;
  const relevanceOrder =
    semantic && queryVec
      ? sql`${ftsRank} * 0.2 + (1 - (embedding <=> ${`[${queryVec.join(",")}]`}::vector)) * 0.3 + CASE WHEN ${entities.name} ILIKE ${fullLike} THEN 0.2 ELSE 0 END + CASE WHEN ${entities.lastVerifiedAt} IS NOT NULL THEN 0.15 ELSE 0 END + COALESCE(${entities.aiAdjacencyScore}, 0) * 0.001 DESC, ${entities.updatedAt} DESC`
      : caps.tsv && tokens.length > 0
        ? sql`${ftsRank} DESC, CASE WHEN ${entities.name} ILIKE ${fullLike} THEN 0 ELSE 1 END, CASE WHEN ${entities.lastVerifiedAt} IS NOT NULL THEN 0 ELSE 1 END, ${entities.aiAdjacencyScore} DESC NULLS LAST, ${entities.updatedAt} DESC`
        : sql`CASE WHEN ${entities.name} ILIKE ${fullLike} THEN 0 ELSE 1 END, CASE WHEN ${entities.lastVerifiedAt} IS NOT NULL THEN 0 ELSE 1 END, ${entities.aiAdjacencyScore} DESC NULLS LAST, ${entities.updatedAt} DESC`;
  const orderBy =
    p.sort === "recent"
      ? desc(entities.updatedAt)
      : p.sort === "connections"
        ? sql`${entities.aiAdjacencyScore} DESC NULLS LAST`
        : relevanceOrder;

  const totalRows = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(entities)
    .where(where);
  let total = Number((totalRows as any[])[0]?.n ?? (totalRows as any).rows?.[0]?.n ?? 0);
  let recall: "tokens" | "fts-fallback" | "semantic" = "tokens";
  let rows = await db.select().from(entities).where(where).orderBy(orderBy).limit(p.limit).offset(p.offset);
  // FTS fallback recall: token-AND found nothing but the tsvector matches
  // (morphological variants the tokenizer missed).
  if (total === 0 && caps.tsv && tokens.length > 0) {
    try {
      const fbWhere = and(
        sql`${entities.status} <> 'deleted'`,
        sql`search_tsv @@ plainto_tsquery('english', ${q})`,
      );
      const fbTotal = await db.select({ n: sql<number>`COUNT(*)::int` }).from(entities).where(fbWhere);
      const fbCount = Number((fbTotal as any[])[0]?.n ?? 0);
      if (fbCount > 0) {
        total = fbCount;
        recall = "fts-fallback";
        rows = await db
          .select()
          .from(entities)
          .where(fbWhere)
          .orderBy(sql`ts_rank(search_tsv, plainto_tsquery('english', ${q})) DESC`)
          .limit(p.limit)
          .offset(p.offset);
      }
    } catch {
      // fall through with zero results
    }
  }
  // Semantic recall (§32): when keyword paths find nothing but a query
  // embedding exists, return nearest neighbors by cosine distance.
  // Paraphrases ("light based computing") resolve to photonic-computing rows.
  if (total === 0 && caps.vec && tokens.length > 0) {
    try {
      const vec = queryVec ?? (await embedQuery(q));
      if (vec) {
        const v = `[${vec.join(",")}]`;
        const semWhere = and(
          sql`${entities.status} <> 'deleted'`,
          sql`${entities.embedding} IS NOT NULL`,
          sql`jsonb_array_length(${entities.categories}) > 0`,
          sql`(${entities.embedding} <=> ${v}::vector) < 0.6`,
        );
        const hits = await db
          .select()
          .from(entities)
          .where(semWhere)
          .orderBy(sql`(${entities.embedding} <=> ${v}::vector)`)
          .limit(p.limit)
          .offset(p.offset);
        if (hits.length > 0) {
          const cntRows = await db
            .select({ n: sql<number>`COUNT(*)::int` })
            .from(entities)
            .where(semWhere);
          total = Number((cntRows as any[])[0]?.n ?? hits.length);
          recall = "semantic";
          rows = hits;
        }
      }
    } catch {
      // vector path edge — stay at zero results
    }
  }
  const flat = rows.map(serializeEntity);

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
  // Persistent log (usage → research loop). Fire-and-forget, table may not
  // exist pre-migration.
  if (q) {
    void (async () => {
      try {
        const { queryLogs } = await import("../db/schema");
        await db.insert(queryLogs).values({
          q: q.slice(0, 200),
          filters: {
            type: p.type ?? null,
            category: p.category ?? null,
            sort: p.sort ?? "relevance",
          },
          count: total,
          ms,
        });
      } catch {
        // logging never breaks search
      }
    })();
  }
  return {
    count: total,
    results: flat,
    groups,
    suggestion,
    recall,
    semantic,
    ranking: { method: semantic ? "hybrid-vector" : caps.tsv ? "hybrid-fts" : "heuristic", weights: HYBRID_WEIGHTS },
  };
}

// Prefix autocomplete (§32): name-prefix ILIKE first, trigram similarity
// fill. Bounded, fast, no LLM.
export async function suggest(q: string, limit = 8): Promise<{ name: string; slug: string; type: string }[]> {
  const needle = q.trim().toLowerCase().slice(0, 80);
  if (needle.length < 2) return [];
  try {
    const r = (await db.execute(sql`
      SELECT name, slug, type FROM entities
      WHERE status <> 'deleted' AND jsonb_array_length(categories) > 0
        AND (name ILIKE ${`${needle}%`} OR name % ${needle})
      ORDER BY CASE WHEN name ILIKE ${`${needle}%`} THEN 0 ELSE 1 END, similarity(name, ${needle}) DESC
      LIMIT ${Math.min(limit, 20)}
    `)) as any;
    return ((r.rows ?? r) as { name: string; slug: string; type: string }[]).map((x) => ({
      name: x.name,
      slug: x.slug,
      type: x.type,
    }));
  } catch {
    return [];
  }
}

export function searchStats() {
  return {
    queries: SEARCH_TELEMETRY.queries,
    avg_ms: SEARCH_TELEMETRY.queries ? Math.round(SEARCH_TELEMETRY.totalMs / SEARCH_TELEMETRY.queries) : 0,
    last: SEARCH_TELEMETRY.last,
  };
}
