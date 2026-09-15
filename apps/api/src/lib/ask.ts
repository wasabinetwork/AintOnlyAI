import { eq } from "drizzle-orm";
import { db } from "../db";
import { proposals } from "../db/schema";
import { chatJSON, defaultModel } from "./llm";
import { runGraphQuery } from "../routes/entities";
import { runBottlenecks, runSubstitutes } from "../routes/browse";
import { runSearch } from "./graph-search";
import { startRun, finishRun, failRun } from "./runs";

// Natural-language reasoning interface (§42): classifies a question into one
// of the structured graph operators, executes it, and returns cited results.
// Ops mirror the four spec query patterns:
//   upstream  — "public cos 2–4 layers upstream of hyperscaler capex"
//   benefit   — "who benefits from 3x DC power demand" (ranked + evidence)
//   bottleneck— "bottlenecks in optical networking"
//   substitute— "labs working on tech replacing electrical interconnects"
//   search    — fallback keyword path
export type AskOp = "upstream" | "benefit" | "bottleneck" | "substitute" | "search";

export interface AskResult {
  op: AskOp;
  interpretation: string;
  answer: unknown;
  runId: string;
}

export async function askQuestion(question: string, opts?: { model?: string }): Promise<AskResult> {
  const runId = await startRun("qa-agent", "nl_query", {
    task: question.slice(0, 200),
    role: "research",
  });
  try {
    const plan = await chatJSON<{
      op: AskOp;
      interpretation: string;
      roots?: string[];
      category?: string;
      technology?: string;
      depth_min?: number;
      depth_max?: number;
      has_ticker?: boolean;
    }>({
      model: opts?.model ?? defaultModel("research"),
      role: "research",
      messages: [
        {
          role: "system",
          content: "You map analyst questions to knowledge-graph operators. Output valid JSON only.",
        },
        {
          role: "user",
          content: `Question: "${question}"\n\nReturn JSON: {"op": "upstream"|"benefit"|"bottleneck"|"substitute"|"search", "interpretation": "<one line>", "roots": ["<entity slugs, for upstream/benefit>"], "category": "<taxonomy slug, for bottleneck>", "technology": "<tech slug, for substitute>", "depth_min": 0, "depth_max": 4, "has_ticker": false}\nRules: upstream questions name root entities (e.g. hyperscalers: microsoft, amazon, google) with dir=incoming; benefit questions name the demand epicenter with rank=benefit; bottleneck names a category; substitute names a technology. Omit irrelevant keys.`,
        },
      ],
    });
    const op = (["upstream", "benefit", "bottleneck", "substitute", "search"] as AskOp[]).includes(plan.op)
      ? plan.op
      : "search";
    let answer: unknown;
    if (op === "upstream") {
      answer = await runGraphQuery({
        roots: plan.roots ?? [],
        dir: "incoming",
        depthMin: plan.depth_min ?? 0,
        depthMax: plan.depth_max ?? 4,
        hasTicker: plan.has_ticker,
        category: plan.category ?? null,
      });
    } else if (op === "benefit") {
      answer = await runGraphQuery({
        roots: plan.roots ?? [],
        dir: "incoming",
        depthMax: plan.depth_max ?? 4,
        rank: "benefit",
        hasTicker: plan.has_ticker,
      });
    } else if (op === "bottleneck") {
      answer = await runBottlenecks({ category: plan.category, limit: 20 });
    } else if (op === "substitute") {
      answer = plan.technology ? await runSubstitutes(plan.technology) : { error: "no technology identified" };
    } else {
      answer = await runSearch({
        q: question,
        limit: 20,
        offset: 0,
      });
    }
    await finishRun(runId, { op, interpretation: plan.interpretation ?? "" });
    return { op, interpretation: plan.interpretation ?? "", answer, runId };
  } catch (err) {
    await failRun(runId, { error: String(err), step_failed: "ask" });
    throw err;
  }
}

// Saved analyses (§42 reuse): store {op, params} and refresh on demand.
// LLM forecast (§Phase-4 predictions, part 2): scenario synthesis grounded
// in live trends + top critical entities. Returned with explicit
// uncertainty and basis — never stored as fact (save via analyses to
// re-run). Reviewer-grade, not oracle-grade.
export async function forecastQuestion(
  question: string,
  opts?: { model?: string },
): Promise<{
  forecast: string;
  basis: string[];
  uncertainty: string;
  generated_at: string;
  runId: string;
}> {
  const runId = await startRun("forecast-agent", "llm_forecast", {
    task: question.slice(0, 200),
    role: "research",
  });
  try {
    const { db } = await import("../db");
    const { metricSnapshots } = await import("../db/schema");
    const { desc } = await import("drizzle-orm");
    const snaps = await db.select().from(metricSnapshots).orderBy(desc(metricSnapshots.generatedAt)).limit(6);
    const trend = snaps
      .reverse()
      .map(
        (s: any) =>
          `${String(s.generatedAt).slice(0, 10)}: ${s.entities}e/${s.relationships}r/${s.totalClaims}c v2=${s.compositeV2}`,
      )
      .join("\n");
    const out = await chatJSON<{ forecast: string; basis: string[]; uncertainty: string }>({
      model: opts?.model ?? defaultModel("research"),
      role: "research",
      messages: [
        {
          role: "system",
          content:
            "You write documentary scenario outlooks for AI infrastructure: describe what the provided evidence implies must exist or must be true, never predict what will happen. Ground every claim in the data, state uncertainty explicitly, never invent numbers. Output valid JSON only.",
        },
        {
          role: "user",
          content: `Question: "${question}"\n\nGraph trend snapshots (entities/relationships/claims, North-Star v2):\n${trend || "(no snapshots yet)"}\n\nReturn JSON: {"forecast": "<2-4 sentences on what the evidence implies>", "basis": ["<each grounded in the data above>"], "uncertainty": "<what documented evidence is missing or could change this>"}`,
        },
      ],
    });
    await finishRun(runId, { forecast_chars: out.forecast.length });
    return { ...out, generated_at: new Date().toISOString(), runId };
  } catch (err) {
    await failRun(runId, { error: String(err), step_failed: "forecast" });
    throw err;
  }
}

export async function saveAnalysis(
  title: string,
  op: AskOp,
  params: Record<string, unknown>,
): Promise<{ id: string }> {
  const [row] = await db
    .insert(proposals)
    .values({
      agentId: "qa-agent",
      researchType: "saved_analysis",
      payload: { title, analysis: { op, params } },
      confidence: "1",
      reviewTier: "C",
    })
    .returning({ id: proposals.id });
  return { id: row.id };
}

export async function refreshAnalysis(id: string): Promise<unknown> {
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  const a = (row?.payload as any)?.analysis;
  if (!a) throw Object.assign(new Error("not a saved analysis"), { status: 404 });
  const op = a.op as AskOp;
  const p = (a.params ?? {}) as any;
  if (op === "upstream" || op === "benefit") {
    return runGraphQuery({
      roots: p.roots ?? [],
      dir: "incoming",
      depthMin: p.depth_min ?? 0,
      depthMax: p.depth_max ?? 4,
      hasTicker: p.has_ticker,
      category: p.category ?? null,
      rank: op === "benefit" ? "benefit" : "distance",
    });
  }
  if (op === "bottleneck") return runBottlenecks({ category: p.category, limit: 20 });
  if (op === "substitute" && p.technology) return runSubstitutes(p.technology);
  return runSearch({ q: String(p.q ?? ""), limit: 20, offset: 0 });
}
