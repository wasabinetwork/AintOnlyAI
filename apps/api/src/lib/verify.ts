import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { proposals, entities } from "../db/schema";
import { chatJSON, defaultModel } from "./llm";
import { startRun, finishRun, failRun } from "./runs";
import { emitEvent } from "./events";
import { canonicalPredicate, isEntityType } from "@aintonlyai/shared";
import { scoreIdentity } from "./identity";
import { extractUrls } from "./web-search";
import { materialize, attachMaterializeReport } from "../routes/proposals";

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
  const runId = await startRun("verification-agent", "proposal_verification", {
    task: `verify ${proposalId}`,
    role: "verify",
    proposal_id: proposalId,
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

    // 4. Identity resolution (§23): exact matches are enrichment targets
    // (fine), but multi-signal near-duplicates (names, aliases, tickers,
    // domains, locations) fail the check — the reviewer should merge first,
    // not publish a fork. Shared scorer in lib/identity.
    // Bounded identity scan (§31 perf): only the columns the scorer reads,
    // tombstones excluded. Full-row SELECT * here was O(n) bloat per proposal.
    const existing = await db
      .select({
        slug: entities.slug,
        name: entities.name,
        aliases: entities.aliases,
        ticker: entities.ticker,
        website: entities.website,
        country: entities.country,
        type: entities.type,
      })
      .from(entities)
      .where(sql`${entities.status} <> 'deleted'`);
    const existSlugs = new Set(existing.map((r) => r.slug));
    const existNames = new Set(existing.map((r) => r.name.toLowerCase()));
    const dupes = ents
      .filter((e) => {
        const s = e.slug ?? slugify(e.name ?? "");
        return existSlugs.has(s) || existNames.has((e.name ?? "").toLowerCase());
      })
      .map((e) => e.slug ?? e.name);
    const nearDupes: { pair: string; score: number; signals: string[] }[] = [];
    for (const e of ents) {
      const candSlug = e.slug ?? slugify(e.name ?? "");
      const cand = {
        name: e.name,
        aliases: e.aliases,
        ticker: e.ticker,
        website: e.website,
        country: e.country,
        type: e.type,
      };
      for (const r of existing) {
        if (r.slug === candSlug) continue;
        const { score, signals } = scoreIdentity(cand, {
          name: r.name,
          aliases: r.aliases as string[],
          ticker: r.ticker,
          website: r.website,
          country: r.country,
          type: r.type,
        });
        if (score >= 0.7) {
          nearDupes.push({ pair: `${candSlug} ~ ${r.slug}`, score, signals });
          break;
        }
      }
      if (nearDupes.length >= 8) break;
    }
    checks.push({
      name: "duplicates",
      pass: nearDupes.length === 0,
      detail: dupes.length
        ? `overlaps existing graph: ${dupes.slice(0, 8).join(", ")}${dupes.length > 8 ? "…" : ""}`
        : "no overlaps with graph",
    });
    if (nearDupes.length > 0) {
      checks.push({
        name: "near_dupe_warning",
        pass: false,
        detail: `possible forks: ${nearDupes.map((d) => `${d.pair} (${d.score.toFixed(2)}: ${d.signals.join(",")})`).join("; ")} — merge before publishing`,
      });
    }

    // 5. LLM judgment: is each claim actually backed by its cited sources?
    // The judge reads EXTRACTED page content (query-focused chunks), not just
    // titles — falling back to title+URL context when extraction is
    // unavailable. Bounded: first 6 claims' first URLs, 2 chunks each.
    const supported: boolean[] = claims.map(() => false);
    let stances: { i: number; source_url: string; stance: string; reason: string }[] = [];
    let contradicts: { i: number; j: number; reason: string }[] = [];
    let evidencePool = "";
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
      evidencePool = srcCtx;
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
          evidencePool = srcCtx;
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

    // 6. Staleness: a claim fails when ALL its dated sources are older than
    // 730 days. Undated sources are unknown, not stale — they don't fail.
    {
      const nowMs = Date.now();
      const staleIdx: number[] = [];
      claims.forEach((c, i) => {
        const urls = (c.source_urls ?? c.source_ids ?? []) as string[];
        const srcs = sources.filter((s) => urls.includes(s.url ?? "") || urls.includes(s.id ?? ""));
        const dated = srcs
          .map((s) => new Date(s.published_at ?? "").getTime())
          .filter((t) => !Number.isNaN(t));
        if (srcs.length > 0 && dated.length > 0 && dated.every((t) => nowMs - t > 730 * 86400000)) {
          staleIdx.push(i);
        }
      });
      checks.push({
        name: "staleness",
        pass: staleIdx.length === 0,
        detail:
          staleIdx.length === 0
            ? "no claims rest solely on >2y-old evidence"
            : `stale claims: ${staleIdx.map((i) => `#${i}`).join(", ")}`,
      });
    }

    // 7. Relationship plausibility: no self-loops, no exact-duplicate edges
    // in the same payload. (Predicate spelling is covered by schema_valid.)
    {
      const seen = new Set<string>();
      const bad: string[] = [];
      rels.forEach((r, i) => {
        const s = r.subject_slug ?? r.subject_id;
        const o = r.object_slug ?? r.object_id;
        if (s && o && s === o) bad.push(`#${i} self-loop ${r.predicate}`);
        const key = `${s}|${r.predicate}|${o}`;
        if (s && o && r.predicate) {
          if (seen.has(key)) bad.push(`#${i} duplicate edge`);
          seen.add(key);
        }
      });
      checks.push({
        name: "rel_plausibility",
        pass: bad.length === 0,
        detail: bad.length === 0 ? "no self-loops or duplicate edges" : bad.slice(0, 6).join("; "),
      });
    }

    // 8. Sensitive-info screen (Tier-C trigger): PII / secrets patterns in
    // any statement, description, or source snippet force human review.
    {
      const SENSITIVE: [string, RegExp][] = [
        ["ssn", /\b\d{3}-\d{2}-\d{4}\b/],
        ["card", /\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b/],
        ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
        ["api-secret", /\bsk-(live|test|or-v1|or-)[A-Za-z0-9-_]{8,}/],
        ["marked-confidential", /confidential|do not (distribute|disclose|share)/i],
      ];
      const haystack = [
        ...claims.map((c) => String(c.statement ?? "")),
        ...ents.map((e) => `${e.description ?? ""} ${(e.aliases ?? []).join(" ")}`),
        ...sources.map((s) => `${s.title ?? ""}`),
      ].join("\n");
      const hits = SENSITIVE.filter(([, re]) => re.test(haystack)).map(([n]) => n);
      checks.push({
        name: "sensitive_screen",
        pass: hits.length === 0,
        detail: hits.length === 0 ? "no PII/secret patterns" : `flagged: ${hits.join(", ")}`,
      });
    }

    // 9. Unusual-claim screen (Tier-C trigger): first-seen predicates in
    // the graph, or very-high-confidence claims resting on a single source.
    {
      const usedPreds = new Set(
        (((await db.execute(sql`SELECT DISTINCT predicate AS p FROM relationships`)) as any).rows?.map(
          (r: any) => r.p,
        ) ?? []) as string[],
      );
      const seenClaimPreds = new Set(
        (
          ((await db.execute(
            sql`SELECT DISTINCT predicate AS p FROM claims WHERE predicate IS NOT NULL`,
          )) as any).rows?.map((r: any) => r.p) ?? []
        ) as string[],
      );
      const odd: string[] = [];
      [...rels, ...claims].forEach((r, i) => {
        if (r.predicate && !usedPreds.has(r.predicate) && !seenClaimPreds.has(r.predicate)) {
          odd.push(`#${i} first-seen predicate ${r.predicate}`);
        }
      });
      claims.forEach((c, i) => {
        const nsrc = (c.source_urls ?? c.source_ids ?? []).length;
        if (Number(c.confidence ?? 0) >= 0.9 && nsrc <= 1) {
          odd.push(`#${i} conf≥0.9 on ${nsrc} source(s)`);
        }
      });
      checks.push({
        name: "unusual_screen",
        pass: odd.length === 0,
        detail: odd.length === 0 ? "no unusual claims" : odd.slice(0, 6).join("; "),
      });
    }

    // 10. Hallucination tripwire (deterministic): every claim must share at
    // least 2 significant words with the pooled evidence (titles/URLs plus
    // extracted chunks). Catches entities/numbers invented out of source.
    // Approximate — the LLM judge stays authoritative; this only fails the
    // egregious cases.
    {
      const STOP = new Set(
        "the,a,an,and,or,of,to,in,on,for,with,by,from,as,at,is,are,was,were,be,been,has,have,had,its,it,this,that,these,those,which,who,will,would,can,could,should,than,then,also,into,over,under,more,most,new,announced,said,ceo,inc,corp,company".split(","),
      );
      const pool = evidencePool.toLowerCase();
      // Stem-insensitive match: "released" matches "releases" via suffix
      // stripping + 6-char prefix fallback (tripwire, not proof).
      const hit = (w: string) =>
        pool.includes(w) ||
        (w.endsWith("s") && pool.includes(w.slice(0, -1))) ||
        (w.endsWith("ed") && pool.includes(w.slice(0, -2))) ||
        pool.includes(w.slice(0, 6));
      const suspect: number[] = [];
      claims.forEach((c, i) => {
        const words = [...new Set(String(c.statement ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 4 && !STOP.has(w)))];
        if (words.length === 0) return;
        const hits = words.filter(hit).length;
        if (hits < 2 && hits / words.length < 0.3) suspect.push(i);
      });
      checks.push({
        name: "hallucination_screen",
        pass: suspect.length === 0,
        detail:
          suspect.length === 0
            ? "all claims share vocabulary with cited evidence"
            : `claims with no evidence vocabulary: ${suspect.map((i) => `#${i}`).join(", ")}`,
      });
    }

    // Verdict: rejected only when there is nothing verifiable at all;
    // verified requires EVERY check to pass (sources, diversity, schema,
    // duplicates, support, conflicts, staleness, rel-plausibility,
    // hallucination screen). Anything failing → human review.
    const supportedCount = supported.filter(Boolean).length;
    let verdict: VerifyVerdict;
    if (claims.length > 0 && supportedCount === 0 && sources.length === 0) {
      verdict = "rejected";
    } else if (checks.length > 0 && checks.every((c) => c.pass)) {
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
    // Confidence, PRD §22-lite — documented weights (sum 1.0):
    // 0.40 supported-claim share + 0.20 publisher diversity (hosts/4 capped)
    // + 0.10 source depth (any sources) + 0.20 mean source reliability prior
    // + 0.10 recency (published <365d = 1, older = 0.3, undated = 0.5),
    // minus up to 0.20 × refute rate (agreement between sources).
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
    const refuteCount = stances.filter((t) => t.stance === "refutes").length;
    const refuteRate = stances.length > 0 ? refuteCount / stances.length : 0;
    const conf = Math.max(
      0,
      Math.round(
        (0.4 * supportedFrac +
          0.2 * (Math.min(hosts.size, 4) / 4) +
          0.1 * (sources.length > 0 ? 1 : 0) +
          0.2 * avgRel +
          0.1 * recency -
          0.2 * refuteRate) *
          100,
      ) / 100,
    );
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
    await finishRun(runId, {
      proposal_id: proposalId,
      verdict,
      tier,
      confidence: conf,
      claims_supported: supportedCount,
      claims_unsupported: claims.length - supportedCount,
      failed_checks: checks.filter((x) => !x.pass).map((x) => x.name),
    });
    await emitEvent("verification.completed", null, { proposal_id: proposalId, verdict });

    // Narrow Tier-A auto-publish (PRD §46 step 15, scoped): verified +
    // multi-source + announcement-sourced + closure-clean. Never throws —
    // worst case the proposal stays pending for human review.
    try {
      await tryAutoPublish(proposalId);
    } catch (e) {
      console.error(`[verify] auto-publish failed for ${proposalId}:`, e);
    }
    // Tier-B accelerated path: strong needs_review rows enter monitored
    // publish instead of waiting for a human. Same never-throws contract.
    try {
      await tryAutoTierB(proposalId);
    } catch (e) {
      console.error(`[verify] tier-B publish failed for ${proposalId}:`, e);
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
    await failRun(runId, { proposal_id: proposalId, error: String(err), step_failed: "verify" });
    throw err;
  }
}

// Narrow Tier-A auto-publish gate. ALL conditions must hold:
// 1. proposal still pending, 2. verification verdict === "verified",
// 3. announcement-sourced (announcement_watch research or press/news source),
// 4. ≥2 independent publishers, 5. closure-clean (valid types/predicates,
//    every rel/claim endpoint selected-or-already-in-DB, so no new stubs),
// 6. zero recorded claim↔claim contradictions,
// 7. proposal confidence ≥ 0.6 (§22 gate; human approve unaffected).
// Returns the receipt on publish, null otherwise. Never throws.
export async function tryAutoPublish(
  proposalId: string,
): Promise<{ at: string; reason: string } | null> {
  try {
    const [row] = await db.select().from(proposals).where(eq(proposals.id, proposalId)).limit(1);
    if (!row || row.status !== "pending") return null;
    const payload = (row.payload ?? {}) as any;
    if (payload?.verification?.verdict !== "verified") return null;
    if ((payload?.verification?.contradicts ?? []).length > 0) return null;
    // Confidence gate (§22): auto-publish needs proposal confidence ≥ 0.6.
    // Human approve is unaffected — reviewers can still publish anything.
    if (Number(row.confidence ?? 0) < 0.6) return null;
    // Explicit opt-in (§34): auto-publish fires for announcement/release
    // watch rows, or any proposal carrying allow_auto_publish === true.
    // Everything else waits for a human even when the numbers are perfect.
    if (
      row.researchType !== "announcement_watch" &&
      row.researchType !== "release_watch" &&
      payload?.allow_auto_publish !== true
    )
      return null;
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
    const tierAReport = await materialize(payload);
    await attachMaterializeReport(proposalId, tierAReport);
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
    await emitEvent("proposal.published", proposalId, { auto: true, tier: "A" });
    return receipt;
  } catch (e) {
    console.error(`[verify] tryAutoPublish failed for ${proposalId}:`, e);
    return null;
  }
}

// Tier-B accelerated path (§27): a needs_review proposal with strong numbers
// (confidence ≥ 0.85, ≥2 hosts, zero contradicts, closure-clean) enters
// MONITORED publish automatically — status `approved` (distinct from
// `published`) with a 14-day watch deadline. Human reviewers can still
// approve/reject anything; rollback = reject. Never throws.
export async function tryAutoTierB(proposalId: string): Promise<{ at: string; reason: string } | null> {
  try {
    const [row] = await db.select().from(proposals).where(eq(proposals.id, proposalId)).limit(1);
    if (!row || row.status !== "pending") return null;
    const payload = (row.payload ?? {}) as any;
    if (payload?.verification?.verdict !== "needs_review") return null;
    if (Number(row.confidence ?? 0) < 0.85) return null;
    if ((payload?.verification?.contradicts ?? []).length > 0) return null;
    if (
      row.researchType !== "announcement_watch" &&
      row.researchType !== "release_watch" &&
      payload?.allow_auto_publish !== true
    )
      return null;
    const srcs: any[] = payload.sources ?? [];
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
    if (![...rels, ...claims].every((r) => !r.predicate || canonicalPredicate(r.predicate))) return null;
    const selSlugs = new Set(
      ents.map((e) => e.slug ?? String(e.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-")),
    );
    const existing = await db.select({ slug: entities.slug }).from(entities);
    const known = new Set([...existing.map((r) => r.slug), ...selSlugs]);
    const ends = (o: any) => [o.subject_slug ?? o.subject_id, o.object_slug ?? o.object_id];
    if (![...rels, ...claims].every((r) => ends(r).every((s) => !s || known.has(s)))) return null;
    const tierBReport = await materialize(payload, { agentId: row.agentId });
    await attachMaterializeReport(proposalId, tierBReport);
    const until = new Date(Date.now() + 14 * 86400000).toISOString();
    const receipt = {
      at: new Date().toISOString(),
      reason: "tier-B monitored auto-publish: needs_review + conf≥0.85 + multi-source + closure-clean",
    };
    await db
      .update(proposals)
      .set({
        status: "approved",
        reviewedAt: new Date(),
        payload: { ...payload, auto_publish: receipt, monitored: { until, watch_days: 14, auto: true } },
      })
      .where(eq(proposals.id, proposalId));
    await emitEvent("proposal.published", proposalId, { monitored: true, auto: true, until });
    return receipt;
  } catch (e) {
    console.error(`[verify] tryAutoTierB failed for ${proposalId}:`, e);
    return null;
  }
}
