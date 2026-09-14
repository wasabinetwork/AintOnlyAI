import { randomUUID } from "crypto";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { db } from "../db";
import { proposals, agentRuns } from "../db/schema";
import { emitEvent } from "../lib/events";
import { agentAuth } from "../lib/auth";
import { verifyProposal } from "../lib/verify";

export const ingestionRouter = new Hono();

// PRD §13 / §14: agents POST research (stubbed). This stores a proposal for
// later human/automated review rather than mutating the canonical DB directly.
const researchSchema = z.object({
  agent_id: z.string().optional(),
  entity_hint: z.string().optional(),
  research_type: z.string().optional(),
  sources: z.array(z.any()).optional(),
  findings: z.array(z.any()).optional(),
  claims: z.array(z.any()).optional(),
  relationships: z.array(z.any()).optional(),
});

ingestionRouter.post("/research", agentAuth("propose", { cost: 5 }), zValidator("json", researchSchema), async (c) => {
  const body = c.req.valid("json");
  // Sourceless claims are rejected early: evidence is non-negotiable.
  // Rejections persist as failed run rows (failed-ingestion visibility).
  const sourceless = (body.claims ?? []).filter(
    (cl: any) => !((cl.source_urls ?? cl.source_ids ?? []).length),
  );
  if (sourceless.length > 0) {
    await db.insert(agentRuns).values({
      id: randomUUID(),
      agentId: body.agent_id ?? "ingestion",
      type: "ingestion_submit",
      status: "failed",
      metrics: { error: "sourceless claims rejected", count: sourceless.length },
    });
    return c.json(
      { error: "sourceless claims rejected", count: sourceless.length },
      400,
    );
  }
  const confidence = (body.findings?.length ?? 0) > 0 ? 0.7 : 0.5;
  const [row] = await db
    .insert(proposals)
    .values({
      agentId: body.agent_id ?? null,
      researchType: body.research_type ?? null,
      payload: {
        entities: [],
        relationships: body.relationships ?? [],
        claims: body.claims ?? [],
        sources: body.sources ?? [],
        findings: body.findings ?? [],
        entity_hint: body.entity_hint,
      },
      confidence: String(confidence),
      reviewTier: confidence >= 0.85 ? "A" : confidence >= 0.6 ? "B" : "C",
    })
    .returning({ id: proposals.id });

  await emitEvent("research.completed", null, {
    proposal_id: row.id,
    agent_id: body.agent_id,
  });

  // Verification runs in the background: advisory only, never publishes.
  verifyProposal(row.id).catch((e) =>
    console.error(`[verify] background verification failed for ${row.id}:`, e),
  );

  return c.json({ proposal_id: row.id, status: "pending", review_tier: confidence >= 0.85 ? "A" : confidence >= 0.6 ? "B" : "C" }, 202);
});
