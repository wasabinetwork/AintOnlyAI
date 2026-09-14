import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { entities, proposals } from "../db/schema";
import { runResearch, runEnrich } from "./agents";
import { queueSummaryProposal } from "./summarize";
import { verifyProposal } from "./verify";
import { webSearch } from "./web-search";
import { startRun, finishRun } from "./runs";

// Shared batch executors (§26 consumers): ONE implementation used by both
// the direct HTTP endpoints and the durable-queue worker dispatch. Every
// batch persists its own run row with proposal IDs + failure detail.

export interface BatchResult {
  count: number;
  failures: { entity?: string; slug?: string; origin?: string; proposal_id?: string; error: string }[];
  [k: string]: unknown;
}

async function batchRun(
  agentId: string,
  type: string,
  task: string,
  limit: number,
  work: () => Promise<{ count: number; failures: BatchResult["failures"]; extra?: Record<string, unknown> }>,
): Promise<BatchResult & { runId: string }> {
  const runId = await startRun(agentId, type, { task });
  try {
    const { count, failures, extra } = await work();
    await finishRun(runId, {
      limit,
      count,
      failures: failures.length,
      failure_items: failures.slice(0, 10),
      ...extra,
    });
    return { count, failures, runId, ...extra };
  } catch (err) {
    const { failRun } = await import("./runs");
    await failRun(runId, { error: String(err), step_failed: type });
    throw err;
  }
}

export function monitorBatch(limit: number) {
  return batchRun("monitor-batch", "monitor_batch", `monitor ${limit} entities`, limit, async () => {
    const cands = await db
      .select({ id: entities.id, slug: entities.slug, name: entities.name })
      .from(entities)
      .orderBy(
        sql`CASE
          WHEN next_research_at < NOW() AND type IN ('data_center', 'facility', 'energy_project') THEN 0
          WHEN categories = '[]'::jsonb THEN 1
          WHEN NOT EXISTS (SELECT 1 FROM relationships r WHERE r.subject_id = entities.id OR r.object_id = entities.id) THEN 2
          WHEN EXISTS (SELECT 1 FROM claims c WHERE c.subject_entity_id = entities.id AND c.verified = false) THEN 3
          ELSE 4
        END`,
        sql`next_research_at ASC NULLS FIRST`,
      )
      .limit(limit);
    const proposals: { entity: string; proposalId: string }[] = [];
    const failures: BatchResult["failures"] = [];
    for (const cand of cands) {
      try {
        const outcome = await runResearch(cand.name);
        proposals.push({ entity: cand.name, proposalId: outcome.proposalId });
      } catch (err) {
        failures.push({ entity: cand.name, error: String(err).slice(0, 200) });
      }
    }
    return {
      count: proposals.length,
      failures,
      extra: { proposals, proposal_ids: proposals.map((p) => p.proposalId) },
    };
  });
}

export function lowconfBatch(limit: number) {
  return batchRun("lowconf-batch", "lowconf_batch", `re-research ${limit} low-confidence rows`, limit, async () => {
    const rows = await db
      .select({ slug: entities.slug, name: entities.name })
      .from(entities)
      .where(sql`description <> '' AND confidence < 0.6 AND status <> 'deleted'`)
      .orderBy(sql`confidence ASC, next_research_at ASC NULLS FIRST`)
      .limit(limit);
    const proposals: { entity: string; proposalId: string }[] = [];
    const failures: BatchResult["failures"] = [];
    for (const r of rows) {
      try {
        const outcome = await runResearch(r.name);
        proposals.push({ entity: r.name, proposalId: outcome.proposalId });
      } catch (err) {
        failures.push({ entity: r.name, error: String(err).slice(0, 200) });
      }
    }
    return {
      count: proposals.length,
      failures,
      extra: { proposals, proposal_ids: proposals.map((p) => p.proposalId) },
    };
  });
}

export function enrichBacklogBatch(limit: number) {
  return batchRun("enrich-backlog", "enrich_backlog", `enrich ${limit} tag-less entities`, limit, async () => {
    const rows = await db
      .select({ slug: entities.slug })
      .from(entities)
      .where(sql`description <> '' AND (tags IS NULL OR tags = '[]'::jsonb)`)
      .orderBy(sql`next_research_at ASC NULLS FIRST`)
      .limit(limit);
    const enriched: { slug: string; proposalId?: string }[] = [];
    const failures: BatchResult["failures"] = [];
    for (const r of rows) {
      try {
        const q = await runEnrich(r.slug);
        enriched.push({ slug: r.slug, proposalId: q.proposalId });
      } catch (err) {
        failures.push({ slug: r.slug, error: String(err).slice(0, 200) });
      }
    }
    return {
      count: enriched.length,
      failures,
      extra: { enriched, proposal_ids: enriched.map((e) => e.proposalId).filter(Boolean) },
    };
  });
}

export function summarizeBacklogBatch(limit: number) {
  return batchRun(
    "summarize-backlog",
    "summarize_backlog",
    `summarize ${limit} entities`,
    limit,
    async () => {
      const rows = await db
        .select({ slug: entities.slug })
        .from(entities)
        .where(
          sql`description <> '' AND NOT (${entities.metrics} ->> 'what_they_do' IS NOT NULL AND ${entities.metrics} ->> 'what_they_do' <> '')`,
        )
        .orderBy(sql`next_research_at ASC NULLS FIRST`)
        .limit(limit);
      const summarized: { slug: string; proposalId?: string }[] = [];
      const failures: BatchResult["failures"] = [];
      for (const r of rows) {
        try {
          const q = await queueSummaryProposal(r.slug);
          summarized.push({ slug: r.slug, proposalId: q.proposalId });
        } catch (err) {
          failures.push({ slug: r.slug, error: String(err).slice(0, 200) });
        }
      }
      return {
        count: summarized.length,
        failures,
        extra: { summarized, proposal_ids: summarized.map((s) => s.proposalId).filter(Boolean) },
      };
    },
  );
}

export function conflictsRecheckBatch(limit: number) {
  return batchRun("conflict-batch", "conflict_batch", `counter-evidence for ${limit} conflicts`, limit, async () => {
    const rows = await db
      .select({ id: proposals.id, payload: proposals.payload })
      .from(proposals)
      .where(eq(proposals.status, "pending"))
      .limit(50);
    const staged: { proposalId: string; origin: string }[] = [];
    const failures: BatchResult["failures"] = [];
    let done = 0;
    for (const r of rows) {
      if (done >= limit) break;
      const pl = (r.payload ?? {}) as any;
      const contra: { i: number; reason: string }[] = pl.verification?.contradicts ?? [];
      if (!contra.length) continue;
      try {
        const idx = contra[0].i;
        const stmt = pl.claims?.[idx]?.statement ?? "";
        if (!stmt) continue;
        const hits = await webSearch(stmt.slice(0, 200), 5);
        if (!hits.length) continue;
        const [row] = await db
          .insert(proposals)
          .values({
            agentId: "conflict-agent",
            researchType: "conflict_watch",
            payload: {
              origin_proposal_id: r.id,
              disputed_claim_index: idx,
              disputed_statement: stmt,
              entities: [],
              relationships: [],
              claims: hits.slice(0, 3).map((h) => ({
                statement: `${h.title}: ${(h.content ?? "").slice(0, 300)}`,
                source_urls: [h.url],
                confidence: 0.6,
              })),
              sources: hits.slice(0, 5).map((h) => ({ url: h.url, title: h.title, type: "web" })),
            },
            confidence: "0.6",
            reviewTier: "B",
          })
          .returning({ id: proposals.id });
        verifyProposal(row.id).catch(() => {});
        staged.push({ proposalId: row.id, origin: r.id });
        done++;
      } catch (err) {
        failures.push({ origin: r.id, error: String(err).slice(0, 200) });
      }
    }
    return {
      count: staged.length,
      failures,
      extra: { staged, proposal_ids: staged.map((s) => s.proposalId) },
    };
  });
}

export function monitoredRecheckBatch(limit: number) {
  return batchRun("monitored-recheck", "monitored_recheck", `re-verify ${limit} watched publishes`, limit, async () => {
    const rows = await db.select().from(proposals).where(eq(proposals.status, "approved")).limit(50);
    const now = Date.now();
    const due = rows
      .filter((r) => {
        const until = ((r.payload ?? {}) as any)?.monitored?.until;
        return until && new Date(until).getTime() < now;
      })
      .slice(0, limit);
    const checked: { proposal_id: string; verdict: string; confidence: number | null }[] = [];
    const failures: BatchResult["failures"] = [];
    for (const r of due) {
      try {
        const v = await verifyProposal(r.id);
        const [fresh] = await db
          .select({ confidence: proposals.confidence })
          .from(proposals)
          .where(eq(proposals.id, r.id))
          .limit(1);
        checked.push({
          proposal_id: r.id,
          verdict: v.verdict,
          confidence: fresh?.confidence != null ? Number(fresh.confidence) : null,
        });
      } catch (err) {
        failures.push({ proposal_id: r.id, error: String(err).slice(0, 200) });
      }
    }
    return {
      count: checked.length,
      failures,
      extra: {
        checked,
        needs_attention: checked.filter((x) => x.verdict !== "verified").length,
      },
    };
  });
}

export function reconcileBatch(kind: "adjacency" | "criticality", limit: number) {
  return batchRun(
    "reconcile-agent",
    `${kind}_reconcile`,
    `reconcile ${limit} ${kind} scores`,
    limit,
    async () => {
      const col = kind === "adjacency" ? sql`ai_adjacency_score` : sql`criticality_score`;
      const rows = await db
        .select({ id: entities.id })
        .from(entities)
        .orderBy(sql`${col} ASC NULLS FIRST, updated_at ASC NULLS FIRST`)
        .limit(limit);
      const { refreshAdjacency } = await import("./adjacency");
      const { refreshCriticality } = await import("./criticality");
      const changed =
        kind === "adjacency"
          ? await refreshAdjacency(rows.map((r) => r.id), limit)
          : await refreshCriticality(rows.map((r) => r.id), limit);
      return {
        count: changed.length,
        failures: [],
        extra: { checked: rows.length, changed_ids: changed.map((x) => x.id) },
      };
    },
  );
}
