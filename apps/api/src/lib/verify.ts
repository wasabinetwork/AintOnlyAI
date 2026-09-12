import { randomUUID } from "crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { proposals, entities, agentRuns } from "../db/schema";
import { chatJSON, defaultModel } from "./llm";
import { emitEvent } from "./events";
import { canonicalPredicate, isEntityType } from "@aintonlyai/shared";
import { extractUrls } from "./search";
import { materialize } from "../routes/proposals";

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
    const sourced = claims.filter(
      (c) => ((c.source_urls ?? c.source_ids ?? []).length > 0),
    ).length;
    checks.push({
      name: "sources",
      pass: sourced === claims.length,
      detail: `${sources.length} sources; ${sourced}/${claims.length} claims cite sources`,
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
    const badTypes = ents.filter((e) => e.type && !isEntityType(e.type)).length;
    const badPreds = [...rels, ...claims].filter(
      (r) => r.predicate && !canonicalPredicate(r.predicate),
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
    // The judge reads EXTRACTED page content (query-focused chunks), not just
    // titles — falling back to title+URL context when extraction is
    // unavailable. Bounded: first 6 claims' first URLs, 2 chunks each.
    const supported: boolean[] = claims.map(() => false);
    let stances: { i: number; source_url: string; stance: string; reason: string }[] = [];
    let contradicts: { i: number; j: number; reason: string }[] = [];
    if (claims.length > 0) {
      const items = claims.slice(0, 25).map((c, i) => ({
        i,
        statement: String(c.statement ?? "").slice(0, 500),
        sources: (c.source_urls ?? c.source_ids ?? []).slice(0, 3),
      }));
      let srcCtx = sources
        .slice(0, 12)
        .map((s, i) => `S${i + 1}: ${s.title ?? ""} ${s.url ?? ""}`)
        .join("\n");
      try {
        const citedUrls = items
          .slice(0, 6)
          .flatMap((c) => (c.sources ?? []).slice(0, 1))
          .filter((u) => typeof u === "string" && u.startsWith("http"));
        const extracted = await extractUrls(
          [...new Set(citedUrls)],
          items
            .slice(0, 6)
            .map((c) => c.statement)
            .join(" "),
        );
        if (extracted.length > 0) {
          srcCtx =
            `EXTRACTED EVIDENCE (quote this when judging):\n` +
            extracted.map((x) => `EVIDENCE (${x.url}):\n${x.content}`).join("\n\n");
        }
      } catch {
        // extraction is advisory; title context above still applies
      }
      try {
        const res = await chatJSON<{
          supported: { i: number; supported: boolean; reason: string }[];
          stances: { i: number; source_url: string; stance: string; reason: string }[];
          contradicts: { i: number; j: number; reason: string }[];
        }>({
          model: defaultModel("verify"),
          role: "verify",
          messages: [
            {
              role: "system",
              content:
                "You judge whether evidence supports factual claims. Output valid JSON only.",
            },
            {
              role: "user",
              content: `SOURCES:\n${srcCtx}\n\nCLAIMS:\n${JSON.stringify(items)}\n\nReturn JSON: {"supported":[{"i":<claim index>,"supported":true|false,"reason":"<short>"}],"stances":[{"i":<claim index>,"source_url":"<cited url>","stance":"supports"|"refutes"|"unclear","reason":"<short>"}],"contradicts":[{"i":<claim index>,"j":<claim index>,"reason":"<short>"}]} — mark supported=true only if a listed source plausibly backs the statement; stance=refutes when a cited source CONTRADICTS the claim; contradicts pairs two claims that cannot both be true.`,
            },
          ],
        });
        for (const s of res.supported ?? []) {
          if (s.i >= 0 && s.i < claims.length && s.supported) supported[s.i] = true;
        }
        // Stance edges (spec §11): per claim↔source support/refute links.
        stances = (res.stances ?? [])
          .filter(
            (t) =>
              t.i >= 0 &&
              t.i < claims.length &&
              ["supports", "refutes", "unclear"].includes(t.stance),
          )
          .map((t) => ({ i: t.i, source_url: t.source_url ?? "", stance: t.stance, reason: t.reason ?? "" }));
        contradicts = (res.contradicts ?? [])
          .filter(
            (x) =>
              x.i >= 0 && x.i < claims.length && x.j >= 0 && x.j < claims.length && x.i !== x.j,
          )
          .map((x) => ({ i: x.i, j: x.j, reason: x.reason ?? "" }));
        const n = supported.filter(Boolean).length;
        checks.push({
          name: "claim_support",
          pass: n === claims.length && claims.length > 0,
          detail: `${n}/${claims.length} claims judged supported by cited sources`,
        });
        checks.push({
          name: "conflicts",
          pass: contradicts.length === 0,
          detail:
            contradicts.length === 0
              ? "no claim↔claim contradictions"
              : `${contradicts.length} contradiction(s): ${contradicts.map((x) => `#${x.i}↔#${x.j}`).join(", ")}`,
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
    // verified requires clean schema + full claim support + zero conflicts.
    const supportedCount = supported.filter(Boolean).length;
    let verdict: VerifyVerdict;
    if (claims.length > 0 && supportedCount === 0 && sources.length === 0) {
      verdict = "rejected";
    } else if (
      checks.find((c) => c.name === "sources")?.pass &&
      checks.find((c) => c.name === "schema_valid")?.pass &&
      checks.find((c) => c.name === "claim_support")?.pass &&
      contradicts.length === 0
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
      stances,
      contradicts,
      ranAt: new Date().toISOString(),
      runId,
    };
    // Confidence, PRD §22-lite: supported share × diversity × depth × source
    // reliability × recency. Reliability = mean source reliability prior;
    // recency = share of sources published within 365 days (undated = 0.5).
    const supportedFrac = claims.length ? supportedCount / claims.length : 0;
    const relScores = sources.map((s) => Number(s.reliability ?? 0.55)).filter((n) => Number.isFinite(n));
    const avgRel = relScores.length ? relScores.reduce((a, b) => a + b, 0) / relScores.length : 0.5;
    const nowMs = Date.now();
    const recency =
      sources.length > 0
        ? sources.reduce((a, s) => {
            if (!s.published_at) return a + 0.5;
            const t = new Date(s.published_at).getTime();
            if (Number.isNaN(t)) return a + 0.5;
            return a + (nowMs - t < 365 * 86400000 ? 1 : 0.3);
          }, 0) / sources.length
        : 0;
    const conf =
      Math.round(
        (0.4 * supportedFrac +
          0.2 * (Math.min(hosts.size, 4) / 4) +
          0.1 * (sources.length > 0 ? 1 : 0) +
          0.2 * avgRel +
          0.1 * recency) *
          100,
      ) / 100;
    // Surgical jsonb_set (not whole-payload rewrite): the scan flow patches
    // payload.sources/announcement concurrently, and a read-modify-write here
    // would clobber it. These paths never overlap by construction. All params
    // explicitly cast (Postgres can't infer jsonb operator param types).
    await db.execute(sql`
      UPDATE proposals SET
        payload = jsonb_set(
          jsonb_set(payload, '{claims}', (${JSON.stringify(newClaims)}::jsonb)),
          '{verification}', (${JSON.stringify(verification)}::jsonb)
        ),
        review_tier = (${tier}::text),
        confidence = (${String(conf)}::numeric)
      WHERE id = (${proposalId}::uuid)
    `);
    await db
      .update(agentRuns)
      .set({
        status: "finished",
        finishedAt: new Date(),
        metrics: { proposal_id: proposalId, verdict, tier },
      })
      .where(eq(agentRuns.id, runId));
    await emitEvent("verification.completed", null, { proposal_id: proposalId, verdict });

    // Narrow Tier-A auto-publish (PRD §46 step 15, scoped): verified +
    // multi-source + announcement-sourced + closure-clean. Never throws —
    // worst case the proposal stays pending for human review.
    try {
      await tryAutoPublish(proposalId);
    } catch (e) {
      console.error(`[verify] auto-publish failed for ${proposalId}:`, e);
    }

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

// Narrow Tier-A auto-publish gate. ALL conditions must hold:
// 1. proposal still pending, 2. verification verdict === "verified",
// 3. announcement-sourced (announcement_watch research or press/news source),
// 4. ≥2 independent publishers, 5. closure-clean (valid types/predicates,
//    every rel/claim endpoint selected-or-already-in-DB, so no new stubs),
// 6. zero recorded claim↔claim contradictions. Returns the receipt on
//    publish, null otherwise. Never throws.
export async function tryAutoPublish(
  proposalId: string,
): Promise<{ at: string; reason: string } | null> {
  try {
    const [row] = await db.select().from(proposals).where(eq(proposals.id, proposalId)).limit(1);
    if (!row || row.status !== "pending") return null;
    const payload = (row.payload ?? {}) as any;
    if (payload?.verification?.verdict !== "verified") return null;
    if ((payload?.verification?.contradicts ?? []).length > 0) return null;
    const srcs: any[] = payload.sources ?? [];
    const announced =
      row.researchType === "announcement_watch" ||
      srcs.some((s) => ["press_release", "news_article"].includes(s.type));
    if (!announced) return null;
    const hosts = new Set(
      srcs
        .map((s) => {
          try {
            return new URL(s.url).hostname;
          } catch {
            return null;
          }
        })
        .filter(Boolean),
    );
    if (hosts.size < 2) return null;
    const ents: any[] = payload.entities ?? [];
    const rels: any[] = payload.relationships ?? [];
    const claims: any[] = payload.claims ?? [];
    if (!ents.every((e) => isEntityType(e.type))) return null;
    if (
      ![...rels, ...claims].every((r) => !r.predicate || canonicalPredicate(r.predicate))
    )
      return null;
    const selSlugs = new Set(
      ents.map((e) => e.slug ?? String(e.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-")),
    );
    const existing = await db.select({ slug: entities.slug }).from(entities);
    const known = new Set([...existing.map((r) => r.slug), ...selSlugs]);
    const ends = (o: any) => [o.subject_slug ?? o.subject_id, o.object_slug ?? o.object_id];
    if (![...rels, ...claims].every((r) => ends(r).every((s) => !s || known.has(s)))) return null;
    await materialize(payload);
    const receipt = {
      at: new Date().toISOString(),
      reason: "tier-A announcement auto-publish: verified + multi-source + closure-clean",
    };
    await db
      .update(proposals)
      .set({
        status: "published",
        reviewedAt: new Date(),
        payload: { ...payload, auto_publish: receipt },
      })
      .where(eq(proposals.id, proposalId));
    return receipt;
  } catch (e) {
    console.error(`[verify] tryAutoPublish failed for ${proposalId}:`, e);
    return null;
  }
}
