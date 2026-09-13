import { randomUUID } from "crypto";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { entities, agentRuns, proposals } from "../db/schema";
import { webSearch } from "../lib/search";
import { verifyProposal } from "../lib/verify";
import { agentAuth, protect } from "../lib/auth";
import { runResearch, runDiscovery, runEnrich, extractResearch } from "../lib/agents";
import { scanAnnouncements, scanReleases, TRIGGER_QUERIES } from "../lib/announce";
import { refreshAdjacency } from "../lib/adjacency";
import { refreshCriticality } from "../lib/criticality";
import { queueSummaryProposal } from "../lib/summarize";
import { searchProvider } from "../lib/search";

export const agentsRouter = new Hono();

const researchSchema = z.object({
  name: z.string().min(1),
});

agentsRouter.post("/research", agentAuth("research"), zValidator("json", researchSchema), async (c) => {
  try {
    const { name } = c.req.valid("json");
    const outcome = await runResearch(name);
    return c.json({ ...outcome, status: "proposal_created" }, 202);
  } catch (err) {
    return c.json({ error: "research_failed", detail: String(err) }, 500);
  }
});

const discoverSchema = z.object({
  vertical: z.string().min(1),
});

agentsRouter.post("/discover", agentAuth("research"), zValidator("json", discoverSchema), async (c) => {
  try {
    const { vertical } = c.req.valid("json");
    const { candidates, runId } = await runDiscovery(vertical);
    return c.json({ vertical, count: candidates.length, candidates, runId }, 200);
  } catch (err) {
    return c.json({ error: "discovery_failed", detail: String(err) }, 500);
  }
});

// Nightly monitor (Phase 3 self-improving loop): picks the stalest/thinnest
// entities (stubs first, then oldest next_research_at) and runs the full
// research → extract → verify chain for each, sequentially. Bounded per call.
// Called by the Gitea scheduled workflow; each result lands as a pending
// proposal for human review — the monitor never publishes.
agentsRouter.post("/monitor", agentAuth("research"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 4) || 4, 1), 10);
  // Coverage-gap ordering with overdue-kind priority: overdue critical
  // infrastructure first (daily cadence matters), then uncategorized stubs,
  // orphans, unverified-claim holders, then stalest next_research_at.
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
  const failures: { entity: string; error: string }[] = [];
  for (const cand of cands) {
    try {
      const outcome = await runResearch(cand.name);
      proposals.push({ entity: cand.name, proposalId: outcome.proposalId });
    } catch (err) {
      failures.push({ entity: cand.name, error: String(err).slice(0, 200) });
    }
  }
  // Batch failures persist as a run row (failed-ingestion visibility) —
  // response-only JSON evaporates on the next schedule.
  await db.insert(agentRuns).values({
    id: randomUUID(),
    agentId: "monitor-batch",
    type: "monitor_batch",
    status: failures.length && !proposals.length ? "failed" : "finished",
    metrics: {
      limit,
      count: proposals.length,
      failures: failures.length,
      failure_items: failures.slice(0, 10),
      proposal_ids: proposals.map((p) => p.proposalId),
    },
  });
  return c.json({ count: proposals.length, limit, proposals, failures }, 200);
});

// Announcement scan (PRD §46 step 1): fresh infra announcements → pending
// proposals. `trigger` pins a monitoring trigger kind (facility, funding,
// acquisition, partnership, product_launch, earnings, leadership,
// publication, regulatory); omit to use facility. Bounded per call;
// publishing stays gated (except the narrow Tier-A auto-publish rule, which
// only fires for verified multi-source announcement proposals).
agentsRouter.post("/announcements/scan", agentAuth("research"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 3) || 3, 1), 5);
  const trigger = typeof body.trigger === "string" ? body.trigger : "facility";
  try {
    const result = await scanAnnouncements(limit, trigger);
    return c.json({ ...result, status: "scan_complete" }, 200);
  } catch (err) {
    return c.json({ error: "scan_failed", detail: String(err) }, 500);
  }
});

// Entity summaries (PRD §17): composes What-They-Do / Why-It-Matters from the
// entity's verified claims + graph neighbors. Proposal-gated (§13): stages a
// pending `entity_summary` proposal; approving writes metrics. Never mutates.
agentsRouter.post(
  "/summarize",
  agentAuth("research"),
  zValidator("json", z.object({ slug: z.string().min(1) })),
  async (c) => {
    try {
      const { slug } = c.req.valid("json");
      const result = await queueSummaryProposal(slug);
      return c.json({ ...result, status: "proposal_created" }, 202);
    } catch (err) {
      return c.json({ error: "summarize_failed", detail: String(err) }, 500);
    }
  },
);

// Enrichment agent (spec §12): tags/products/competitors/suppliers/
// technologies/geography/financials for an existing entity → pending
// proposal. Merges on approve; never writes in place.
agentsRouter.post(
  "/enrich",
  agentAuth("research"),
  zValidator("json", z.object({ slug: z.string().min(1) })),
  async (c) => {
    try {
      const { slug } = c.req.valid("json");
      const result = await runEnrich(slug);
      return c.json({ ...result, status: "proposal_created" }, 202);
    } catch (err) {
      return c.json({ error: "enrich_failed", detail: String(err) }, 500);
    }
  },
);

// Enrichment backlog: enrich researched entities lacking tags (bounded).
// Runs weekly; every result is a pending proposal for human review.
agentsRouter.post("/enrich-backlog", agentAuth("research"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 5) || 5, 1), 10);
  const rows = await db
    .select({ slug: entities.slug })
    .from(entities)
    .where(
      sql`description <> '' AND (tags IS NULL OR tags = '[]'::jsonb)`,
    )
    .orderBy(sql`next_research_at ASC NULLS FIRST`)
    .limit(limit);
  const enriched: { slug: string; proposalId?: string }[] = [];
  const failures: { slug: string; error: string }[] = [];
  for (const r of rows) {
    try {
      const q = await runEnrich(r.slug);
      enriched.push({ slug: r.slug, proposalId: q.proposalId });
    } catch (err) {
      failures.push({ slug: r.slug, error: String(err).slice(0, 200) });
    }
  }
  await db.insert(agentRuns).values({
    id: randomUUID(),
    agentId: "enrich-backlog",
    type: "enrich_backlog",
    status: failures.length && !enriched.length ? "failed" : "finished",
    metrics: {
      limit,
      count: enriched.length,
      failures: failures.length,
      failure_items: failures.slice(0, 10),
    },
  });
  return c.json({ count: enriched.length, enriched, failures }, 200);
});

// Low-confidence re-research (§26 consumer): the weakest researched rows
// get a fresh research pass each. Bounded; pending proposals as usual.
agentsRouter.post("/lowconf/scan", agentAuth("research"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 5) || 5, 1), 10);
  const rows = await db
    .select({ slug: entities.slug, name: entities.name })
    .from(entities)
    .where(sql`description <> '' AND confidence < 0.6 AND status <> 'deleted'`)
    .orderBy(sql`confidence ASC, next_research_at ASC NULLS FIRST`)
    .limit(limit);
  const proposals: { entity: string; proposalId: string }[] = [];
  const failures: { entity: string; error: string }[] = [];
  for (const r of rows) {
    try {
      const outcome = await runResearch(r.name);
      proposals.push({ entity: r.name, proposalId: outcome.proposalId });
    } catch (err) {
      failures.push({ entity: r.name, error: String(err).slice(0, 200) });
    }
  }
  await db.insert(agentRuns).values({
    id: randomUUID(),
    agentId: "lowconf-batch",
    type: "lowconf_batch",
    status: failures.length && !proposals.length ? "failed" : "finished",
    metrics: {
      limit,
      count: proposals.length,
      failures: failures.length,
      failure_items: failures.slice(0, 10),
      proposal_ids: proposals.map((p) => p.proposalId),
    },
  });
  return c.json({ count: proposals.length, proposals, failures }, 200);
});

// Conflict counter-evidence (§26 consumer): for pending contradicted
// proposals, run targeted searches on the disputed statements and stage a
// `conflict_watch` proposal with fresh evidence. Reviewer reconciles.
agentsRouter.post("/conflicts/recheck", agentAuth("research"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 3) || 3, 1), 5);
  const rows = await db
    .select({ id: proposals.id, payload: proposals.payload })
    .from(proposals)
    .where(eq(proposals.status, "pending"))
    .limit(50);
  const staged: { proposalId: string; origin: string }[] = [];
  const failures: { origin: string; error: string }[] = [];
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
  await db.insert(agentRuns).values({
    id: randomUUID(),
    agentId: "conflict-batch",
    type: "conflict_batch",
    status: "finished",
    metrics: { count: staged.length, failures: failures.length, failure_items: failures.slice(0, 10) },
  });
  return c.json({ count: staged.length, staged, failures }, 200);
});

// Monitored-publish recheck (§27 Tier B): re-verify approved rows past
// their watch deadline. Reports verdicts; past-verdict rows need reviewer
// eyes (rollback = reject). Bounded.
agentsRouter.post("/monitored/recheck", agentAuth("research"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 10) || 10, 1), 20);
  const rows = await db.select().from(proposals).where(eq(proposals.status, "approved")).limit(50);
  const now = Date.now();
  const due = rows.filter((r) => {
    const until = ((r.payload ?? {}) as any)?.monitored?.until;
    return until && new Date(until).getTime() < now;
  }).slice(0, limit);
  const checked: { proposal_id: string; verdict: string; confidence: number | null }[] = [];
  const failures: { proposal_id: string; error: string }[] = [];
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
  await db.insert(agentRuns).values({
    id: randomUUID(),
    agentId: "monitored-recheck",
    type: "monitored_recheck",
    status: "finished",
    metrics: { checked: checked.length, needs_attention: checked.filter((x) => x.verdict !== "verified").length },
  });
  return c.json({ checked, failures }, 200);
});

// Standalone Extraction (PRD stage): map a research packet to slug-keyed
// entities/relationships/claims/sources without creating a proposal.
agentsRouter.post(
  "/extract",
  agentAuth("research"),
  zValidator("json", z.object({ packet: z.any() })),
  async (c) => {
    try {
      const { packet } = c.req.valid("json");
      const result = await extractResearch(packet);
      return c.json({ ...result, status: "extracted" }, 200);
    } catch (err) {
      return c.json({ error: "extract_failed", detail: String(err) }, 500);
    }
  },
);

// Summaries backlog: summarize researched entities lacking generated
// summaries (bounded). Runs nightly after the monitor step.
agentsRouter.post("/summarize-backlog", agentAuth("research"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 5) || 5, 1), 10);
  const rows = await db
    .select({ slug: entities.slug })
    .from(entities)
    .where(
      sql`description <> '' AND NOT (${entities.metrics} ->> 'what_they_do' IS NOT NULL AND ${entities.metrics} ->> 'what_they_do' <> '')`,
    )
    .orderBy(sql`next_research_at ASC NULLS FIRST`)
    .limit(limit);
  const summarized: { slug: string; proposalId?: string }[] = [];
  const failures: { slug: string; error: string }[] = [];
  for (const r of rows) {
    try {
      const q = await queueSummaryProposal(r.slug);
      summarized.push({ slug: r.slug, proposalId: q.proposalId });
    } catch (err) {
      failures.push({ slug: r.slug, error: String(err).slice(0, 200) });
    }
  }
  await db.insert(agentRuns).values({
    id: randomUUID(),
    agentId: "summarize-backlog",
    type: "summarize_backlog",
    status: failures.length && !summarized.length ? "failed" : "finished",
    metrics: {
      limit,
      count: summarized.length,
      failures: failures.length,
      failure_items: failures.slice(0, 10),
    },
  });
  return c.json({ count: summarized.length, summarized, failures }, 200);
});

// GitHub release watch: unseen tags on tracked repos → pending
// `release_watch` proposals. Bounded per call.
agentsRouter.post("/releases/scan", agentAuth("research"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 5) || 5, 1), 10);
  try {
    const result = await scanReleases(limit);
    return c.json({ ...result, status: "scan_complete" }, 200);
  } catch (err) {
    return c.json({ error: "scan_failed", detail: String(err) }, 500);
  }
});

agentsRouter.get("/triggers", (c) => {
  return c.json({ triggers: Object.keys(TRIGGER_QUERIES) });
});

// Adjacency reconcile (spec §19): recompute stored scores for the stalest
// entities (bounded). Scores persist only on change, each as a change-event.
// Runs nightly after the monitor step; materialize already refreshes touched
// entities inline, so this catches drift on untouched rows.
agentsRouter.post("/adjacency/reconcile", protect(), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 50) || 50, 1), 200);
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .orderBy(sql`ai_adjacency_score ASC NULLS FIRST, updated_at ASC NULLS FIRST`)
    .limit(limit);
  const changed = await refreshAdjacency(
    rows.map((r) => r.id),
    limit,
  );
  return c.json({ checked: rows.length, changed_count: changed.length, changed }, 200);
});

// Criticality reconcile (spec §20): same pattern for the disappearance
// score — NULLS FIRST so uncovered rows fill in, then stalest.
agentsRouter.post("/criticality/reconcile", protect(), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 50) || 50, 1), 200);
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .orderBy(sql`criticality_score ASC NULLS FIRST, updated_at ASC NULLS FIRST`)
    .limit(limit);
  const changed = await refreshCriticality(
    rows.map((r) => r.id),
    limit,
  );
  return c.json({ checked: rows.length, changed_count: changed.length, changed }, 200);
});

agentsRouter.get("/status", (c) => {
  return c.json({
    search_provider: searchProvider(),
    llm_configured: Boolean(process.env.OPENAI_API_KEY),
    base_url: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
  });
});
