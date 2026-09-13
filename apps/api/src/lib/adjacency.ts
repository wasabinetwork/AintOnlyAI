import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { entities, changeEvents } from "../db/schema";

// AI Adjacency Score v1 (spec §19): CALCULATED, never hand-assigned, always
// explainable. 0–100 from six normalized components (weights sum 1.0):
//   0.25 in-degree (supply-chain criticality: who depends on you)
//   0.20 out-degree (infrastructure dependency: what you depend on)
//   0.20 verified claim share, Laplace-smoothed (technological relevance)
//   0.15 category weight (static table below)
//   0.10 freshness (researched within 90d)
//   0.10 growth (change-event velocity, 30d window)
// Tier thresholds (≥85 weekly / ≥70 monthly / else quarterly) are unchanged,
// so monitor scheduling is unaffected by the formula version.
export const ADJACENCY_VERSION = "v1";
export const ADJACENCY_WEIGHTS = {
  in_degree: 0.25,
  out_degree: 0.2,
  verified_share: 0.2,
  category: 0.15,
  freshness: 0.1,
  growth: 0.1,
} as const;

export const CATEGORY_WEIGHTS: Record<string, number> = {
  compute: 1,
  semiconductors: 1,
  data_centers: 1,
  cloud: 1,
  ai_infrastructure_software: 1,
  memory: 0.9,
  networking: 0.9,
  optics: 0.9,
  emerging_technologies: 0.9,
  energy: 0.8,
  open_source: 0.8,
  data: 0.7,
  research: 0.7,
  robotics: 0.6,
  manufacturing: 0.6,
  capital: 0.5,
  policy_institutions: 0.4,
  construction: 0.4,
  logistics: 0.4,
  cooling: 0.4,
  materials: 0.4,
};

export interface AdjacencyBreakdown {
  score: number;
  version: string;
  weights: typeof ADJACENCY_WEIGHTS;
  components: {
    in_degree: { value: number; normalized: number };
    out_degree: { value: number; normalized: number };
    verified_share: { value: number; verified: number; total: number };
    category: { value: number; categories: string[] };
    freshness: { value: number; last_researched_at: string | null };
    growth: { value: number; change_events_30d: number };
  };
}

// Recompute + persist scores for touched entities (bounded). Only writes
// when the score actually changed; every change is a change-event.
export async function refreshAdjacency(
  entityIds: string[],
  cap = 25,
): Promise<{ id: string; old_score: number | null; new_score: number }[]> {
  const out: { id: string; old_score: number | null; new_score: number }[] = [];
  for (const id of [...new Set(entityIds)].slice(0, cap)) {
    const b = await computeAdjacency(id);
    if (!b) continue;
    const [row] = await db
      .select({ s: entities.aiAdjacencyScore })
      .from(entities)
      .where(eq(entities.id, id))
      .limit(1);
    if (!row) continue;
    if ((row.s ?? null) === b.score) continue;
    await db.update(entities).set({ aiAdjacencyScore: b.score }).where(eq(entities.id, id));
    await db.insert(changeEvents).values({
      entityId: id,
      field: "ai_adjacency_score",
      oldValue: row.s as any,
      newValue: b.score as any,
      confidence: "1",
    });
    out.push({ id, old_score: row.s, new_score: b.score });
  }
  return out;
}

export async function computeAdjacency(entityId: string): Promise<AdjacencyBreakdown | null> {
  const [entity] = await db.select().from(entities).where(eq(entities.id, entityId)).limit(1);
  if (!entity) return null;
  const [inR, outR, clm, growth] = await Promise.all([
    db.execute(sql`SELECT COUNT(*)::int AS n FROM relationships WHERE object_id = ${entityId}`),
    db.execute(sql`SELECT COUNT(*)::int AS n FROM relationships WHERE subject_id = ${entityId}`),
    db.execute(
      sql`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE verified = true)::int AS verified FROM claims WHERE subject_entity_id = ${entityId}`,
    ),
    // Growth counts real record changes — never the score's own change
    // events (else each reconcile would excite the next: a feedback loop).
    db.execute(
      sql`SELECT COUNT(*)::int AS n FROM change_events WHERE entity_id = ${entityId} AND field <> 'ai_adjacency_score' AND created_at > NOW() - INTERVAL '30 days'`,
    ),
  ]);
  const inDegree = Number((((inR as any).rows ?? inR)[0] as any)?.n ?? 0);
  const outDegree = Number((((outR as any).rows ?? outR)[0] as any)?.n ?? 0);
  const clmRow = ((clm as any).rows ?? clm)[0] ?? {};
  const total = Number(clmRow.total ?? 0);
  const verified = Number(clmRow.verified ?? 0);
  const verifiedShare = (verified + 1) / (total + 2);
  const cats = (entity.categories ?? []) as string[];
  const catWeight = cats.length
    ? cats.reduce((a, c) => a + (CATEGORY_WEIGHTS[c] ?? 0.4), 0) / cats.length
    : 0.4;
  const lastRes = entity.lastResearchedAt ? new Date(entity.lastResearchedAt).getTime() : 0;
  const freshness = lastRes > 0 && Date.now() - lastRes < 90 * 86400000 ? 1 : lastRes > 0 && Date.now() - lastRes < 365 * 86400000 ? 0.5 : 0;
  const changeCount = Number((((growth as any).rows ?? growth)[0] as any)?.n ?? 0);
  const growthNorm = Math.min(changeCount / 5, 1);
  const inNorm = Math.min(inDegree / 20, 1);
  const outNorm = Math.min(outDegree / 15, 1);
  const score = Math.round(
    100 *
      (ADJACENCY_WEIGHTS.in_degree * inNorm +
        ADJACENCY_WEIGHTS.out_degree * outNorm +
        ADJACENCY_WEIGHTS.verified_share * verifiedShare +
        ADJACENCY_WEIGHTS.category * catWeight +
        ADJACENCY_WEIGHTS.freshness * freshness +
        ADJACENCY_WEIGHTS.growth * growthNorm),
  );
  return {
    score,
    version: ADJACENCY_VERSION,
    weights: ADJACENCY_WEIGHTS,
    components: {
      in_degree: { value: inDegree, normalized: inNorm },
      out_degree: { value: outDegree, normalized: outNorm },
      verified_share: { value: verifiedShare, verified, total },
      category: { value: catWeight, categories: cats },
      freshness: {
        value: freshness,
        last_researched_at: entity.lastResearchedAt ? new Date(entity.lastResearchedAt).toISOString() : null,
      },
      growth: { value: growthNorm, change_events_30d: changeCount },
    },
  };
}
