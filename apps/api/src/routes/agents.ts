import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { entities } from "../db/schema";
import { agentAuth } from "../lib/auth";
import { runResearch, runDiscovery, extractResearch } from "../lib/agents";
import { scanAnnouncements } from "../lib/announce";
import { summarizeEntity } from "../lib/summarize";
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
  // Coverage-gap ordering: uncategorized stubs first, then orphans (no
  // relationships), then holders of unverified claims, then stalest
  // next_research_at. Staleness alone no longer sets the agenda.
  const cands = await db
    .select({ id: entities.id, slug: entities.slug, name: entities.name })
    .from(entities)
    .orderBy(
      sql`CASE
        WHEN categories = '[]'::jsonb THEN 0
        WHEN NOT EXISTS (SELECT 1 FROM relationships r WHERE r.subject_id = entities.id OR r.object_id = entities.id) THEN 1
        WHEN EXISTS (SELECT 1 FROM claims c WHERE c.subject_entity_id = entities.id AND c.verified = false) THEN 2
        ELSE 3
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
  return c.json({ count: proposals.length, limit, proposals, failures }, 200);
});

// Announcement scan (PRD §46 step 1): fresh infra announcements → pending
// proposals. Bounded per call; publishing stays gated (except the narrow
// Tier-A auto-publish rule, which only fires for verified multi-source
// announcement proposals).
agentsRouter.post("/announcements/scan", agentAuth("research"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const limit = Math.min(Math.max(Number(body.limit ?? 3) || 3, 1), 5);
  try {
    const result = await scanAnnouncements(limit);
    return c.json({ ...result, status: "scan_complete" }, 200);
  } catch (err) {
    return c.json({ error: "scan_failed", detail: String(err) }, 500);
  }
});

// Entity summaries (PRD §17): composes What-They-Do / Why-It-Matters from the
// entity's verified claims + graph neighbors. Stored into metrics, rendered
// on the entity page with the templated fallback.
agentsRouter.post(
  "/summarize",
  agentAuth("research"),
  zValidator("json", z.object({ slug: z.string().min(1) })),
  async (c) => {
    try {
      const { slug } = c.req.valid("json");
      const result = await summarizeEntity(slug);
      return c.json({ ...result, status: "summarized" }, 200);
    } catch (err) {
      return c.json({ error: "summarize_failed", detail: String(err) }, 500);
    }
  },
);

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
  const summarized: { slug: string }[] = [];
  const failures: { slug: string; error: string }[] = [];
  for (const r of rows) {
    try {
      await summarizeEntity(r.slug);
      summarized.push({ slug: r.slug });
    } catch (err) {
      failures.push({ slug: r.slug, error: String(err).slice(0, 200) });
    }
  }
  return c.json({ count: summarized.length, summarized, failures }, 200);
});

agentsRouter.get("/status", (c) => {
  return c.json({
    search_provider: searchProvider(),
    llm_configured: Boolean(process.env.OPENAI_API_KEY),
    base_url: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
  });
});
