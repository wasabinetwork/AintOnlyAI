import { eq, or } from "drizzle-orm";
import { db } from "../db";
import { entities, relationships, claims, proposals } from "../db/schema";
import { chatJSON, defaultModel } from "./llm";
import { startRun, finishRun, failRun } from "./runs";

export interface EntitySummary {
  what_they_do: string;
  why_matters: string;
}

// Summaries generator (PRD §17): LLM-composed "What They Do" + "Why It
// Matters" from the entity's own description, verified claims, and 1-hop
// graph neighbors. PURE composer — it never writes the canonical DB. Call
// queueSummaryProposal to stage the result as a pending `entity_summary`
// proposal; approving applies the metrics (see materialize step 0).
export async function summarizeEntity(slug: string): Promise<EntitySummary & { runId: string }> {
  const runId = await startRun("summarization-agent", "entity_summary", {
    task: `summarize ${slug}`,
    role: "research",
    slug,
  });
  try {
    const [entity] = await db
      .select()
      .from(entities)
      .where(or(eq(entities.slug, slug), eq(entities.id, slug)))
      .limit(1);
    if (!entity) throw new Error("entity not found");
    const [entityClaims, entityRels] = await Promise.all([
      db.select().from(claims).where(eq(claims.subjectEntityId, entity.id)).limit(12),
      db
        .select()
        .from(relationships)
        .where(
          or(eq(relationships.subjectId, entity.id), eq(relationships.objectId, entity.id)),
        )
        .limit(15),
    ]);
    const neighborIds = new Set<string>();
    for (const r of entityRels) {
      if (r.subjectId) neighborIds.add(r.subjectId);
      if (r.objectId) neighborIds.add(r.objectId);
    }
    neighborIds.delete(entity.id);
    const neighbors =
      neighborIds.size > 0
        ? await db
            .select({ id: entities.id, name: entities.name, type: entities.type })
            .from(entities)
            .where(
              or(
                ...[...neighborIds].map((id) => eq(entities.id, id)),
              ),
            )
        : [];
    const nameOf = (id: string | null) =>
      neighbors.find((n) => n.id === id)?.name ?? id ?? "(unknown)";
    const summary = await chatJSON<EntitySummary>({
      model: defaultModel("research"),
      role: "research",
      messages: [
        {
          role: "system",
          content:
            "You write crisp directory summaries for an AI-infrastructure knowledge graph. Output valid JSON only. Two short paragraphs, factual, no hype.",
        },
        {
          role: "user",
          content: `Entity: ${entity.name} (${entity.type})\nDescription: ${entity.description}\nCategories: ${(entity.categories ?? []).join(", ")}\nVerified claims:\n${entityClaims.filter((c) => c.verified).map((c) => `- ${c.statement}`).join("\n") || "(none)"}\nRelationships:\n${entityRels.map((r) => `- ${nameOf(r.subjectId)} ${r.predicate} ${nameOf(r.objectId)}`).join("\n") || "(none)"}\n\nReturn JSON: {"what_they_do": "<2-3 sentences: what this entity does>", "why_matters": "<2-3 sentences: why it matters to the AI era specifically>"}`,
        },
      ],
    });
    await finishRun(runId, { slug, entity: entity.id });
    return { ...summary, runId };
  } catch (err) {
    await failRun(runId, { slug, error: String(err), step_failed: "summarize" });
    throw err;
  }
}

// Proposal-gated summaries (§13 invariant: agents propose, never mutate).
// Stages the composed summary as a pending proposal; human approve (or
// Tier-A... no — summaries are always human-approved) writes metrics.
export async function queueSummaryProposal(
  slug: string,
): Promise<{ proposalId: string; entityName: string; runId: string }> {
  const summary = await summarizeEntity(slug);
  const [entity] = await db
    .select({ id: entities.id, name: entities.name, slug: entities.slug })
    .from(entities)
    .where(or(eq(entities.slug, slug), eq(entities.id, slug)))
    .limit(1);
  if (!entity) throw new Error("entity not found");
  const metrics: Record<string, unknown> = {};
  if (summary.what_they_do) metrics.what_they_do = summary.what_they_do;
  if (summary.why_matters) metrics.why_matters = summary.why_matters;
  const [row] = await db
    .insert(proposals)
    .values({
      agentId: "summarization-agent",
      researchType: "entity_summary",
      payload: { summary_for_slug: entity.slug, entity_id: entity.id, entity_name: entity.name, metrics },
      confidence: "0.8",
      reviewTier: "B",
    })
    .returning({ id: proposals.id });
  // Close the trace break: the composer run learns its proposal.
  await finishRun(summary.runId, {
    slug,
    entity: entity.id,
    proposal_id: row.id,
    proposed: { summaries: Object.keys(metrics).length },
  });
  return { proposalId: row.id, entityName: entity.name, runId: summary.runId };
}
