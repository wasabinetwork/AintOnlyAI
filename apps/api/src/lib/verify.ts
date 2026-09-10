import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { proposals, entities, agentRuns } from "../db/schema";
import { chatJSON, defaultModel } from "./llm";
import { emitEvent } from "./events";
import { ENTITY_TYPES, PREDICATES } from "@aintonlyai/shared";

export interface VerifyCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export type VerifyVerdict = "verified" | "needs_review" | "rejected";

export interface VerificationResult {
  verdict: VerifyVerdict;
  tier: "A" | "B" | "C";
  checks: VerifyCheck[];
  supportedClaims: number[];
  ranAt: string;
  runId: string;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

// Standalone Verification stage (PRD §§12, 37): judges a pending proposal's
// claims against its sources plus deterministic schema/duplicate checks.
// Advisory only — it never publishes; the human gate in /admin decides.
export async function verifyProposal(proposalId: string): Promise<VerificationResult> {
  const runId = randomUUID();
  await db.insert(agentRuns).values({
    id: runId,
    agentId: "verification-agent",
    type: "proposal_verification",
    status: "running",
    metrics: { proposal_id: proposalId },
  });

  try {
    const [row] = await db.select().from(proposals).where(eq(proposals.id, proposalId)).limit(1);
    if (!row) throw new Error("proposal not found");
    const payload = (row.payload ?? {}) as any;
    const ents: any[] = payload.entities ?? [];
    const rels: any[] = payload.relationships ?? [];
    const claims: any[] = payload.claims ?? [];
    const sources: any[] = payload.sources ?? [];
    const checks: VerifyCheck[] = [];

    // 1. Every claim should cite at least one source.
    const claimsWithoutSources = claims.filter(
      (c) => !((c.source_urls ?? c.source_ids ?? []).length),
    ).length;
    checks.push({
      name: "sources",
      pass: claims.length === 0 || claimsWithoutSources === 0,
      detail: `${sources.length} sources; ${claimsWithoutSources}/${claims.length} claims without sources`,
    });

    // 2. Publisher diversity (independent corroboration matters).
    const hosts = new Set(
      sources
        .map((s) => {
          try {
            return new URL(s.url).hostname;
          } catch {
            return null;
          }
        })
        .filter(Boolean),
    );
    checks.push({
      name: "source_diversity",
      pass: sources.length === 0 || hosts.size >= 2,
      detail: `${hosts.size} distinct publishers`,
    });

    // 3. Schema validity of what materialize() would accept.
    const badTypes = ents.filter(
      (e) => e.type && !(ENTITY_TYPES as readonly string[]).includes(e.type),
    ).length;
    const badPreds = [...rels, ...claims].filter(
      (r) => r.predicate && !(PREDICATES as readonly string[]).includes(r.predicate),
    ).length;
    checks.push({
      name: "schema_valid",
      pass: badTypes === 0 && badPreds === 0,
      detail: `${badTypes} invalid types, ${badPreds} invalid predicates`,
    });

    // 4. Overlap with the existing graph (informational: enrichment path
    //    updates stubs, duplicates otherwise need reviewer eyes).
    const existing = await db
      .select({ slug: entities.slug, name: entities.name })
      .from(entities);
    const existSlugs = new Set(existing.map((r) => r.slug));
    const existNames = new Set(existing.map((r) => r.name.toLowerCase()));
    const dupes = ents
      .filter((e) => {
        const s = e.slug ?? slugify(e.name ?? "");
        return existSlugs.has(s) || existNames.has((e.name ?? "").toLowerCase());
      })
      .map((e) => e.slug ?? e.name);
    checks.push({
      name: "duplicates",
      pass: true,
      detail: dupes.length
        ? `overlaps existing graph: ${dupes.slice(0, 8).join(", ")}${dupes.length > 8 ? "…" : ""}`
        : "no overlaps with graph",
    });

    // 5. LLM judgment: is each claim actually backed by its cited sources?
    const supported: boolean[] = claims.map(() => false);
    if (claims.length > 0) {
      const items = claims.slice(0, 25).map((c, i) => ({
        i,
        statement: String(c.statement ?? "").slice(0, 500),
        sources: (c.source_urls ?? c.source_ids ?? []).slice(0, 3),
      }));
      const srcCtx = sources
        .slice(0, 12)
        .map((s, i) => `S${i + 1}: ${s.title ?? ""} ${s.url ?? ""}`)
        .join("\n");
      try {
        const res = await chatJSON<{
          supported: { i: number; supported: boolean; reason: string }[];
        }>({
          model: defaultModel("verify"),
          messages: [
            {
              role: "system",
              content:
                "You judge whether evidence supports factual claims. Output valid JSON only.",
            },
            {
              role: "user",
              content: `SOURCES:\n${srcCtx}\n\nCLAIMS:\n${JSON.stringify(items)}\n\nReturn JSON: {"supported":[{"i":<claim index>,"supported":true|false,"reason":"<short>"}]} — mark supported=true only if a listed source plausibly backs the statement.`,
            },
          ],
        });
        for (const s of res.supported ?? []) {
          if (s.i >= 0 && s.i < claims.length && s.supported) supported[s.i] = true;
        }
        const n = supported.filter(Boolean).length;
        checks.push({
          name: "claim_support",
          pass: n === claims.length && claims.length > 0,
          detail: `${n}/${claims.length} claims judged supported by cited sources`,
        });
      } catch (e) {
        checks.push({
          name: "claim_support",
          pass: false,
          detail: `judge call failed: ${String(e).slice(0, 120)}`,
        });
      }
    } else {
      checks.push({ name: "claim_support", pass: true, detail: "no claims to judge" });
    }

    // Verdict: rejected only when there is nothing verifiable at all;
    // verified requires clean schema + full claim support.
    const supportedCount = supported.filter(Boolean).length;
    let verdict: VerifyVerdict;
    if (claims.length > 0 && supportedCount === 0 && sources.length === 0) {
      verdict = "rejected";
    } else if (
      checks.find((c) => c.name === "sources")?.pass &&
      checks.find((c) => c.name === "schema_valid")?.pass &&
      checks.find((c) => c.name === "claim_support")?.pass
    ) {
      verdict = "verified";
    } else {
      verdict = "needs_review";
    }
    const tier = verdict === "verified" ? "A" : verdict === "needs_review" ? "B" : "C";

    // Persist: mark supported claims verified (materialize() picks this up),
    // attach the verdict to the payload, set the display tier.
    const supportedIndexes = supported
      .map((s, i) => (s ? i : -1))
      .filter((i) => i >= 0);
    const newClaims = claims.map((c, i) =>
      supported[i] ? { ...c, verified: true } : c,
    );
    const verification = {
      verdict,
      tier,
      checks,
      supportedClaims: supportedIndexes,
      ranAt: new Date().toISOString(),
      runId,
    };
    await db
      .update(proposals)
      .set({
        payload: { ...payload, claims: newClaims, verification },
        reviewTier: tier,
      })
      .where(eq(proposals.id, proposalId));
    await db
      .update(agentRuns)
      .set({
        status: "finished",
        finishedAt: new Date(),
        metrics: { proposal_id: proposalId, verdict, tier },
      })
      .where(eq(agentRuns.id, runId));
    await emitEvent("verification.completed", null, { proposal_id: proposalId, verdict });

    return {
      verdict,
      tier,
      checks,
      supportedClaims: supportedIndexes,
      ranAt: verification.ranAt,
      runId,
    };
  } catch (err) {
    await db
      .update(agentRuns)
      .set({
        status: "failed",
        finishedAt: new Date(),
        metrics: { proposal_id: proposalId, error: String(err) },
      })
      .where(eq(agentRuns.id, runId));
    throw err;
  }
}
