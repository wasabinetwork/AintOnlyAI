import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { agentRuns } from "../db/schema";
import { defaultModel } from "./llm";

// Standardized agent-run envelope (§29): every run records task, model,
// duration, proposal links, and failure detail — no silent truncation
// (truncated arrays are flagged, counts never are).
export interface RunMetrics {
  task?: string;
  model?: string;
  parent_run_id?: string;
  proposal_id?: string;
  proposal_ids?: string[];
  duration_ms?: number;
  search_discovered?: number;
  sources_accepted?: number;
  proposed?: {
    entities?: number;
    relationships?: number;
    claims?: number;
    sources?: number;
    summaries?: number;
  };
  rejected?: { count?: number; items?: unknown[]; truncated?: boolean };
  confidence?: number | null;
  step_failed?: string;
  failure_items?: unknown[];
  [k: string]: unknown;
}

export async function startRun(
  agentId: string,
  type: string,
  metrics: RunMetrics & { role?: string },
): Promise<string> {
  const runId = randomUUID();
  const { role, ...rest } = metrics;
  await db.insert(agentRuns).values({
    id: runId,
    agentId,
    type,
    status: "running",
    metrics: { ...rest, model: role ? defaultModel(role as any) : undefined },
  });
  return runId;
}

async function elapsed(runId: string): Promise<number | null> {
  try {
    const [row] = await db
      .select({ startedAt: agentRuns.startedAt })
      .from(agentRuns)
      .where(eq(agentRuns.id, runId))
      .limit(1);
    return row?.startedAt ? Date.now() - new Date(row.startedAt).getTime() : null;
  } catch {
    return null;
  }
}

export async function finishRun(runId: string, metrics: RunMetrics = {}): Promise<void> {
  const duration_ms = await elapsed(runId);
  await db
    .update(agentRuns)
    .set({ status: "finished", finishedAt: new Date(), metrics: { ...metrics, duration_ms } })
    .where(eq(agentRuns.id, runId));
}

export async function failRun(runId: string, metrics: RunMetrics & { error: string }): Promise<void> {
  const duration_ms = await elapsed(runId);
  await db
    .update(agentRuns)
    .set({ status: "failed", finishedAt: new Date(), metrics: { ...metrics, duration_ms } })
    .where(eq(agentRuns.id, runId));
}
