import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { entities, changeEvents } from "../db/schema";

// Criticality Score v1 (spec §20): "what happens if X disappears?" Stored +
// reconciled, always explainable. 0–100 from five measured proxies (weights
// sum 1.0):
//   0.30 transitive downstream dependents (bounded incoming BFS — the blast
//        radius, not just direct edges)
//   0.25 inverse substitutes (COMPETES_WITH degree; zero rivals = max)
//   0.20 category concentration (few same-category entities = concentrated)
//   0.15 geographic concentration (same-category share in modal country)
//   0.10 uniqueness (verified-claim volume + sole-supplier bonus)
// Truly absent inputs (switching costs, lead times, market shares) are
// conventional metrics.* keys when evidenced (switching_cost,
// lead_time_days, market_share_pct); the formula degrades gracefully without
// them and reports coverage. Heuristic — labeled as such everywhere.
export const CRITICALITY_VERSION = "v1";
export const CRITICALITY_WEIGHTS = {
  downstream: 0.3,
  substitutes_inverse: 0.25,
  concentration: 0.2,
  geography: 0.15,
  uniqueness: 0.1,
} as const;

export interface CriticalityBreakdown {
  score: number;
  version: string;
  weights: typeof CRITICALITY_WEIGHTS;
  coverage: { switching_cost: boolean; lead_time_days: boolean; market_share_pct: boolean };
  components: {
    downstream: { value: number; direct: number; transitive: number };
    substitutes_inverse: { value: number; substitutes: number };
    concentration: { value: number; categories: string[] };
    geography: { value: number; country: string; share: number };
    uniqueness: { value: number; verified_claims: number; sole_supplier_bonus: boolean };
  };
}

const num = (r: unknown, key = "n") => Number(((r as any).rows ?? r)[0]?.[key] ?? 0);

export async function downstreamCount(entityId: string, depth = 3): Promise<{ direct: number; transitive: number }> {
  const direct = await db.execute(
    sql`SELECT COUNT(DISTINCT subject_id)::int AS n FROM relationships WHERE object_id = ${entityId}`,
  );
  const trans = await db.execute(sql`
    WITH RECURSIVE g AS (
      SELECT subject_id AS id, 1 AS depth FROM relationships WHERE object_id = ${entityId}
      UNION
      SELECT r.subject_id, g.depth + 1 FROM relationships r JOIN g ON r.object_id = g.id
      WHERE g.depth < ${depth} AND r.subject_id <> ${entityId}
    )
    SELECT COUNT(DISTINCT id)::int AS n FROM g
  `);
  return { direct: num(direct), transitive: num(trans) };
}

export async function computeCriticality(entityId: string): Promise<CriticalityBreakdown | null> {
  const [entity] = await db.select().from(entities).where(eq(entities.id, entityId)).limit(1);
  if (!entity) return null;
  const cats = ((entity.categories ?? []) as string[]).filter(Boolean);
  const country = entity.country ?? "";
  const [subs, clm, catRows, geoRows] = await Promise.all([
    db.execute(
      sql`SELECT COUNT(*)::int AS n FROM relationships WHERE predicate = 'COMPETES_WITH' AND (subject_id = ${entityId} OR object_id = ${entityId})`,
    ),
    db.execute(
      sql`SELECT COUNT(*) FILTER (WHERE verified = true)::int AS verified FROM claims WHERE subject_entity_id = ${entityId}`,
    ),
    cats.length
      ? db.execute(
          sql`SELECT COUNT(DISTINCT id)::int AS n FROM entities WHERE categories @> to_jsonb(ARRAY[${cats[0]}])`,
        )
      : null,
    cats.length && country
      ? db.execute(
          sql`SELECT COUNT(DISTINCT id)::int AS n FROM entities WHERE categories @> to_jsonb(ARRAY[${cats[0]}]) AND country = ${country}`,
        )
      : null,
  ]);
  const { direct, transitive } = await downstreamCount(entityId);
  const substitutes = num(subs);
  const verifiedClaims = Number((((clm as any).rows ?? clm)[0] as any)?.verified ?? 0);
  const catCount = catRows ? num(catRows) : 0;
  const geoCount = geoRows ? num(geoRows) : 0;
  const downstreamNorm = Math.min(transitive / 30, 1);
  const subInv = substitutes === 0 ? 1 : Math.max(0, 1 - substitutes / 5);
  const concentration = cats.length ? Math.max(0, 1 - catCount / 30) : 0.4;
  const geoShare = catCount > 0 ? geoCount / catCount : 0;
  const soleBonus = substitutes === 0;
  const uniq = Math.min(verifiedClaims / 10, 1) * 0.5 + (soleBonus ? 0.5 : 0);
  const m = (entity.metrics ?? {}) as Record<string, unknown>;
  const score = Math.round(
    100 *
      (CRITICALITY_WEIGHTS.downstream * downstreamNorm +
        CRITICALITY_WEIGHTS.substitutes_inverse * subInv +
        CRITICALITY_WEIGHTS.concentration * concentration +
        CRITICALITY_WEIGHTS.geography * Math.min(geoShare, 1) +
        CRITICALITY_WEIGHTS.uniqueness * Math.min(uniq, 1)),
  );
  return {
    score,
    version: CRITICALITY_VERSION,
    weights: CRITICALITY_WEIGHTS,
    coverage: {
      switching_cost: m.switching_cost !== undefined && m.switching_cost !== null && m.switching_cost !== "",
      lead_time_days: m.lead_time_days !== undefined && m.lead_time_days !== null && m.lead_time_days !== "",
      market_share_pct: m.market_share_pct !== undefined && m.market_share_pct !== null && m.market_share_pct !== "",
    },
    components: {
      downstream: { value: downstreamNorm, direct, transitive },
      substitutes_inverse: { value: subInv, substitutes },
      concentration: { value: concentration, categories: cats },
      geography: { value: Math.min(geoShare, 1), country, share: geoShare },
      uniqueness: { value: Math.min(uniq, 1), verified_claims: verifiedClaims, sole_supplier_bonus: soleBonus },
    },
  };
}

// Removal simulation (spec §20): downstream reachable WITH vs WITHOUT the
// node, plus sample impact paths (chains of slugs, depth ≤ 4).
export async function impactSimulation(entityId: string): Promise<{
  direct_dependents: number;
  transitive_dependents: number;
  sample_paths: string[][];
} | null> {
  const [entity] = await db.select({ id: entities.id }).from(entities).where(eq(entities.id, entityId)).limit(1);
  if (!entity) return null;
  const { direct, transitive } = await downstreamCount(entityId, 4);
  const paths = (await db.execute(sql`
    WITH RECURSIVE g AS (
      SELECT subject_id AS id, 1 AS depth, ARRAY[subject_id] AS path
      FROM relationships WHERE object_id = ${entityId}
      UNION
      SELECT r.subject_id, g.depth + 1, g.path || r.subject_id
      FROM relationships r JOIN g ON r.object_id = g.id
      WHERE g.depth < 4 AND r.subject_id <> ALL(g.path) AND r.subject_id <> ${entityId}
    )
    SELECT path FROM g ORDER BY depth DESC LIMIT 5
  `)) as any;
  return {
    direct_dependents: direct,
    transitive_dependents: transitive,
    sample_paths: ((paths.rows ?? paths) as { path: string[] }[]).map((r) => [...r.path, entityId]),
  };
}

export async function refreshCriticality(
  entityIds: string[],
  cap = 25,
): Promise<{ id: string; old_score: number | null; new_score: number }[]> {
  const out: { id: string; old_score: number | null; new_score: number }[] = [];
  for (const id of [...new Set(entityIds)].slice(0, cap)) {
    const b = await computeCriticality(id);
    if (!b) continue;
    const [row] = await db
      .select({ s: entities.criticalityScore })
      .from(entities)
      .where(eq(entities.id, id))
      .limit(1);
    if (!row) continue;
    if ((row.s ?? null) === b.score) continue;
    await db.update(entities).set({ criticalityScore: b.score }).where(eq(entities.id, id));
    await db.insert(changeEvents).values({
      entityId: id,
      field: "criticality_score",
      oldValue: row.s as any,
      newValue: b.score as any,
      confidence: "1",
    });
    out.push({ id, old_score: row.s, new_score: b.score });
  }
  return out;
}
