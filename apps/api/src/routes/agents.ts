import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { agentAuth } from "../lib/auth";
import { x402Gate } from "../lib/x402";
import { emitEvent } from "../lib/events";
import { runResearch, runDiscovery, runEnrich, extractResearch } from "../lib/agents";
import { queueSummaryProposal } from "../lib/summarize";
import { scanAnnouncements, scanReleases, TRIGGER_QUERIES } from "../lib/announce";
import {
  monitorBatch,
  lowconfBatch,
  enrichBacklogBatch,
  summarizeBacklogBatch,
  conflictsRecheckBatch,
  monitoredRecheckBatch,
  reconcileBatch,
} from "../lib/batches";
import { enqueueJob, claimJob, completeJob, failJob, releaseJob, dispatchJob } from "../lib/jobs";
import { searchProvider } from "../lib/web-search";

export const agentsRouter = new Hono();

const researchSchema = z.object({
  name: z.string().min(1),
});

agentsRouter.post("/research", agentAuth("research", { cost: 10 }), zValidator("json", researchSchema), async (c) => {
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

agentsRouter.post("/discover", agentAuth("research", { cost: 10 }), zValidator("json", discoverSchema), async (c) => {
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
agentsRouter.post("/monitor", agentAuth("research", { cost: 10 }), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 4) || 4, 1), 10);
  // Coverage-gap ordering with overdue-kind priority lives in
  // lib/batches.monitorBatch — one implementation for HTTP + queue worker.
  const { count, failures, ...rest } = await monitorBatch(limit);
  return c.json({ count, limit, failures, ...rest }, 200);
});

// Announcement scan (PRD §46 step 1): fresh infra announcements → pending
// proposals. `trigger` pins a monitoring trigger kind (facility, funding,
// acquisition, partnership, product_launch, earnings, leadership,
// publication, regulatory); omit to use facility. Bounded per call;
// publishing stays gated (except the narrow Tier-A auto-publish rule, which
// only fires for verified multi-source announcement proposals).
agentsRouter.post("/announcements/scan", agentAuth("research", { cost: 10 }), async (c) => {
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
  agentAuth("research", { cost: 10 }),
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
  agentAuth("research", { cost: 10 }),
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
agentsRouter.post("/enrich-backlog", agentAuth("research", { cost: 10 }), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 5) || 5, 1), 10);
  const { count, failures, ...rest } = await enrichBacklogBatch(limit);
  return c.json({ count, failures, ...rest }, 200);
});

// Low-confidence re-research (§26 consumer): the weakest researched rows
// get a fresh research pass each. Bounded; pending proposals as usual.
agentsRouter.post("/lowconf/scan", agentAuth("research", { cost: 10 }), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 5) || 5, 1), 10);
  const { count, failures, ...rest } = await lowconfBatch(limit);
  return c.json({ count, failures, ...rest }, 200);
});

// Conflict counter-evidence (§26 consumer): for pending contradicted
// proposals, run targeted searches on the disputed statements and stage a
// `conflict_watch` proposal with fresh evidence. Reviewer reconciles.
agentsRouter.post("/conflicts/recheck", agentAuth("research", { cost: 10 }), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 3) || 3, 1), 5);
  const { count, failures, ...rest } = await conflictsRecheckBatch(limit);
  return c.json({ count, failures, ...rest }, 200);
});

// Monitored-publish recheck (§27 Tier B): re-verify approved rows past
// their watch deadline. Reports verdicts; past-verdict rows need reviewer
// eyes (rollback = reject). Bounded.
agentsRouter.post("/monitored/recheck", agentAuth("research", { cost: 10 }), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 10) || 10, 1), 20);
  const { count, failures, ...rest } = await monitoredRecheckBatch(limit);
  return c.json({ count, failures, ...rest }, 200);
});

// Standalone Extraction (PRD stage): map a research packet to slug-keyed
// entities/relationships/claims/sources without creating a proposal.
agentsRouter.post(
  "/extract",
  agentAuth("research", { cost: 2 }),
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
agentsRouter.post("/summarize-backlog", agentAuth("research", { cost: 10 }), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 5) || 5, 1), 10);
  const { count, failures, ...rest } = await summarizeBacklogBatch(limit);
  return c.json({ count, failures, ...rest }, 200);
});

// GitHub release watch: unseen tags on tracked repos → pending
// `release_watch` proposals. Bounded per call.
agentsRouter.post("/releases/scan", agentAuth("research", { cost: 10 }), async (c) => {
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
agentsRouter.post("/adjacency/reconcile", agentAuth("publish"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 50) || 50, 1), 200);
  const { count, ...rest } = await reconcileBatch("adjacency", limit);
  await emitEvent("entity.updated", null, { reconcile: "adjacency", changed: count }).catch(() => {});
  return c.json({ count, ...rest }, 200);
});

// Criticality reconcile (spec §20): same pattern for the disappearance
// score — NULLS FIRST so uncovered rows fill in, then stalest.
agentsRouter.post("/criticality/reconcile", agentAuth("publish"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 50) || 50, 1), 200);
  const { count, ...rest } = await reconcileBatch("criticality", limit);
  await emitEvent("entity.updated", null, { reconcile: "criticality", changed: count }).catch(() => {});
  return c.json({ count, ...rest }, 200);
});

// Durable job queue (§30): cron posts jobs, workers claim + run them with
// retry/backoff/DLQ. Idempotency keys make overlapping ticks safe.
agentsRouter.post(
  "/jobs/enqueue",
  agentAuth("research", { cost: 1 }),
  zValidator("json", z.object({ type: z.string().min(1), payload: z.record(z.string(), z.any()).optional(), idempotency: z.string().optional() })),
  async (c) => {
    try {
      const { type, payload, idempotency } = c.req.valid("json");
      const r = await enqueueJob(type, payload ?? {}, idempotency);
      return c.json({ ...r, type }, 202);
    } catch (err) {
      return c.json({ error: "enqueue_failed", detail: String(err) }, 400);
    }
  },
);

agentsRouter.get("/jobs", agentAuth("research"), async (c) => {
  const { db } = await import("../db");
  const { agentJobs } = await import("../db/schema");
  const { eq, desc } = await import("drizzle-orm");
  const status = c.req.query("status");
  const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
  const rows = await db
    .select()
    .from(agentJobs)
    .where(status ? eq(agentJobs.status, status) : undefined)
    .orderBy(desc(agentJobs.createdAt))
    .limit(limit);
  return c.json({ count: rows.length, results: rows });
});

// Job types whose direct endpoints are admin-only stay admin-only through
// the queue: non-admin callers get 403 instead of a privilege escalation.
const ADMIN_JOB_TYPES = ["adjacency_reconcile", "criticality_reconcile"];

agentsRouter.post("/jobs/run-next", agentAuth("research", { cost: 10 }), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const types = Array.isArray(body.types) ? body.types.filter((t: unknown) => typeof t === "string") : undefined;
  const ctx = c.get("agentKey" as never) as { permissions?: string[] } | undefined;
  const isElevated = ctx?.permissions?.some((p) => p === "admin" || p === "publish") ?? false;
  const allowed = isElevated
    ? types
    : types?.filter((t: string) => !ADMIN_JOB_TYPES.includes(t));
  if (types && allowed && allowed.length === 0) {
    return c.json({ error: "forbidden: job type requires publish" }, 403);
  }
  const job = await claimJob(allowed);
  if (!job) return c.json({ claimed: false }, 200);
  if (!isElevated && ADMIN_JOB_TYPES.includes(job.type)) {
    await releaseJob(job.id);
    return c.json({ error: "forbidden: job type requires publish" }, 403);
  }
  try {
    const out = await dispatchJob(job.type, (job.payload ?? {}) as Record<string, unknown>);
    await completeJob(job.id, out.runId);
    return c.json({ claimed: true, job_id: job.id, type: job.type, attempts: job.attempts, ...out }, 200);
  } catch (err) {
    await failJob(job.id, String(err));
    return c.json({ claimed: true, job_id: job.id, type: job.type, error: String(err) }, 500);
  }
});

// Natural-language reasoning (§42): question → operator → cited answer.
// Priced per call ($0.10): budgeted API key OR x402 micropayment (402).
agentsRouter.post(
  "/ask",
  x402Gate("$0.10", "AintOnlyAI reasoning query with cited evidence", "/api/v1/agents/ask"),
  agentAuth("research", { cost: 10 }),
  zValidator("json", z.object({ question: z.string().min(4).max(500) })),
  async (c) => {
    try {
      const { question } = c.req.valid("json");
      const { askQuestion } = await import("../lib/ask");
      // x402 pay-per-call rides the operator's cheap model (X402_MODEL) so
      // the $0.10 price holds ≥3× margin over measured unit cost; keyed
      // subscribers get the configured research model. See docs/COSTS.md.
      const model = c.get("x402Paid" as never) ? process.env.X402_MODEL || undefined : undefined;
      const result = await askQuestion(question, model ? { model } : undefined);
      return c.json({ ...result, status: "answered" }, 200);
    } catch (err) {
      return c.json({ error: "ask_failed", detail: String(err) }, 500);
    }
  },
);

// Scenario outlook (§Phase-4 scenarios): what the documented graph evidence
// implies, with explicit uncertainty. Documentary, not a prediction.
// Returned, not stored — save via analyses to re-run.
// Priced per call ($0.20): budgeted API key OR x402 micropayment (402).
agentsRouter.post(
  "/forecast",
  x402Gate("$0.20", "AintOnlyAI scenario outlook grounded in graph evidence (documentary, not a prediction)", "/api/v1/agents/forecast"),
  agentAuth("research", { cost: 10 }),
  zValidator("json", z.object({ question: z.string().min(4).max(500) })),
  async (c) => {
    try {
      const { question } = c.req.valid("json");
      const { forecastQuestion } = await import("../lib/ask");
      const model = c.get("x402Paid" as never) ? process.env.X402_MODEL || undefined : undefined;
      return c.json(
        {
          ...(await forecastQuestion(question, model ? { model } : undefined)),
          status: "forecasted",
          disclaimer: "Documentary outlook grounded in graph evidence — not a prediction.",
        },
        200,
      );
    } catch (err) {
      return c.json({ error: "forecast_failed", detail: String(err) }, 500);
    }
  },
);

// Saved analyses (§42 reuse): store {op, params}, refresh re-runs live.
agentsRouter.post(
  "/analyses",
  agentAuth("research"),
  zValidator("json", z.object({ title: z.string().min(1).max(200), op: z.string().min(1), params: z.record(z.string(), z.any()).default({}) })),
  async (c) => {
    const { title, op, params } = c.req.valid("json");
    if (!["upstream", "benefit", "bottleneck", "substitute", "search"].includes(op)) {
      return c.json({ error: "unknown op" }, 400);
    }
    const { saveAnalysis } = await import("../lib/ask");
    const r = await saveAnalysis(title, op as any, params);
    return c.json({ ...r, status: "saved" }, 201);
  },
);

agentsRouter.post("/analyses/:id/refresh", agentAuth("research"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  try {
    const { refreshAnalysis } = await import("../lib/ask");
    return c.json({ id, result: await refreshAnalysis(id) }, 200);
  } catch (e: any) {
    return c.json({ error: e?.message ?? "failed" }, e?.status ?? 500);
  }
});

// Watchlists (§42 reuse): named entity/category sets + their recent events.
agentsRouter.post(
  "/watchlists",
  agentAuth("research"),
  zValidator("json", z.object({ name: z.string().min(1).max(200), entity_ids: z.array(z.string()).default([]), category: z.string().optional() })),
  async (c) => {
    const body = c.req.valid("json");
    const { db } = await import("../db");
    const { watchlists } = await import("../db/schema");
    const [row] = await db
      .insert(watchlists)
      .values({ name: body.name, entityIds: body.entity_ids.slice(0, 100), category: body.category ?? null })
      .returning({ id: watchlists.id });
    return c.json({ id: row.id, status: "saved" }, 201);
  },
);

agentsRouter.get("/watchlists", agentAuth("research"), async (c) => {
  const { db } = await import("../db");
  const { watchlists } = await import("../db/schema");
  const rows = await db.select().from(watchlists).limit(100);
  return c.json({ count: rows.length, results: rows });
});

agentsRouter.get("/watchlists/:id/events", agentAuth("research"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const { db } = await import("../db");
  const { watchlists, events, entities } = await import("../db/schema");
  const { eq, sql, desc } = await import("drizzle-orm");
  const [wl] = await db.select().from(watchlists).where(eq(watchlists.id, id)).limit(1);
  if (!wl) return c.json({ error: "not found" }, 404);
  const ids = (wl.entityIds ?? []) as string[];
  let catIds: string[] = [];
  if (wl.category) {
    const catRows = await db
      .select({ id: entities.id })
      .from(entities)
      .where(sql`${entities.categories} @> to_jsonb(ARRAY[${wl.category}])`)
      .limit(200);
    catIds = catRows.map((r) => r.id);
  }
  const all = [...new Set([...ids, ...catIds])].slice(0, 300);
  if (!all.length) return c.json({ count: 0, results: [] });
  // Entity-id match in SQL; payload-text match in JS (avoids array-binding
  // pitfalls in LIKE ANY). Bounded to the 200 most recent events.
  const idSet = new Set(all);
  const rows = await db.select().from(events).orderBy(desc(events.createdAt)).limit(200);
  const matched = rows.filter((e) => {
    if (e.entityId && idSet.has(e.entityId)) return true;
    const text = JSON.stringify(e.payload ?? {});
    return all.some((id) => text.includes(id));
  });
  return c.json({ count: matched.length, results: matched.slice(0, 50) });
});

// Nightly review digest (§notifications): pending proposals, failed runs,
// queue depths, quota incidents — emailed to NOTIFICATIONS_TO.
agentsRouter.post("/digest", agentAuth("publish"), async (c) => {
  const to = process.env.NOTIFICATIONS_TO ?? "";
  if (!to) return c.json({ error: "NOTIFICATIONS_TO unconfigured" }, 501);
  const { db } = await import("../db");
  const { agentRuns } = await import("../db/schema");
  const { eq, sql, desc } = await import("drizzle-orm");
  const { sendEmail } = await import("../lib/email");
  const pend = await db.execute(
    sql`SELECT COUNT(*)::int AS n FROM proposals WHERE status = 'pending'`,
  ).then((r) => Number(((r as any).rows ?? r)[0]?.n ?? 0));
  const failed = await db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.status, "failed"))
    .orderBy(desc(agentRuns.startedAt))
    .limit(10);
  const appr = await db.execute(
    sql`SELECT COUNT(*)::int AS n FROM proposals WHERE status = 'approved'`,
  ).then((r) => Number(((r as any).rows ?? r)[0]?.n ?? 0));
  const html = `<h2>AintOnlyAI nightly digest</h2>
<p><strong>${pend}</strong> proposals pending review · <strong>${appr}</strong> monitored publishes outstanding.</p>
<h3>Failed runs (${failed.length})</h3>
${failed.map((f: any) => `<p><code>${f.agentId}/${f.type}</code> — ${String((f.metrics as any)?.error ?? "see metrics").slice(0, 160)}</p>`).join("") || "<p>None 🎉</p>"}
<p><a href="https://aintonlyai.world/admin">Open the console →</a></p>`;
  const r = await sendEmail({ to, subject: `AintOnlyAI digest: ${pend} pending, ${failed.length} failed`, html, tags: { kind: "digest" } });
  return c.json({ ok: r.ok, reference_id: r.reference_id ?? null, error: r.error ?? null });
});

agentsRouter.get("/status", (c) => {
  return c.json({
    search_provider: searchProvider(),
    llm_configured: Boolean(process.env.OPENAI_API_KEY),
    base_url: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
  });
});
