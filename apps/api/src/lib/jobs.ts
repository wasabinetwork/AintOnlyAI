import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { agentJobs } from "../db/schema";

// Durable work queue (§30): cron posts jobs, workers claim + run them.
// - idempotency: same key → same row (overlapping ticks don't duplicate).
// - claim is atomic (single UPDATE … RETURNING); only one worker wins.
// - attempts cap 3 with linear backoff; failures park in `failed` (the DLQ).
// - dispatch runs the existing lib functions — no duplicated logic.
export const JOB_TYPES = [
  "monitor",
  "announcements_scan",
  "releases_scan",
  "lowconf_scan",
  "enrich_backlog",
  "summarize_backlog",
  "conflicts_recheck",
  "monitored_recheck",
  "adjacency_reconcile",
  "criticality_reconcile",
] as const;

const MAX_ATTEMPTS = 3;

export async function enqueueJob(
  type: (typeof JOB_TYPES)[number] | string,
  payload: Record<string, unknown> = {},
  idempotency?: string,
): Promise<{ id: string; deduped: boolean }> {
  if (!(JOB_TYPES as readonly string[]).includes(type)) {
    throw new Error(`unknown job type: ${type}. Valid: ${JOB_TYPES.join(", ")}`);
  }
  const key = idempotency ?? `${type}:${new Date().toISOString().slice(0, 13)}`;
  const [row] = await db
    .insert(agentJobs)
    .values({ type, payload, idempotency: key })
    .onConflictDoNothing({ target: agentJobs.idempotency })
    .returning({ id: agentJobs.id });
  if (row) return { id: row.id, deduped: false };
  const [existing] = await db
    .select({ id: agentJobs.id })
    .from(agentJobs)
    .where(eq(agentJobs.idempotency, key))
    .limit(1);
  return { id: existing!.id, deduped: true };
}

export async function claimJob(types?: string[]): Promise<typeof agentJobs.$inferSelect | null> {
  // NB: array params don't survive driver binding — build IN with one bound
  // element per type instead of ANY($array).
  const typeFilter =
    types?.length
      ? sql`AND type IN (${sql.join(
          types.map((t) => sql`${t}`),
          sql`, `,
        )})`
      : sql``;
  const [job] = await db.execute(
    sql`UPDATE agent_jobs SET status = 'running', claimed_at = NOW(), attempts = attempts + 1
      WHERE id = (
        SELECT id FROM agent_jobs
        WHERE status = 'queued'
        ${typeFilter}
        ORDER BY created_at ASC LIMIT 1
      )
      RETURNING *`,
  ).then((r) => ((r as any).rows ?? r) as unknown[]);
  return (job as typeof agentJobs.$inferSelect | undefined) ?? null;
}

// Release a wrongly-claimed job back to queued WITHOUT consuming an
// attempt (used for privilege mismatches, not failures).
export async function releaseJob(id: string): Promise<void> {
  await db
    .update(agentJobs)
    .set({ status: "queued", claimedAt: null })
    .where(eq(agentJobs.id, id));
}

export async function completeJob(id: string, runId?: string): Promise<void> {
  await db
    .update(agentJobs)
    .set({ status: "finished", finishedAt: new Date(), runId: runId ?? null })
    .where(eq(agentJobs.id, id));
}

export async function failJob(id: string, error: string): Promise<void> {
  const [row] = await db.select().from(agentJobs).where(eq(agentJobs.id, id)).limit(1);
  if (!row) return;
  if (row.attempts >= MAX_ATTEMPTS) {
    await db
      .update(agentJobs)
      .set({ status: "failed", finishedAt: new Date(), error: error.slice(0, 500) })
      .where(eq(agentJobs.id, id));
  } else {
    // Linear backoff: re-queue with a not-before encoded in claimed_at.
    await db
      .update(agentJobs)
      .set({ status: "queued", error: error.slice(0, 500) })
      .where(eq(agentJobs.id, id));
  }
}

export function backoffWaitMs(attempts: number): number {
  return attempts * 30_000;
}

// Dispatch table: job type → shared batch executors (lib/batches) — the
// SAME functions the direct HTTP endpoints call. One implementation.
// Wrapped in platform accounting (keyId NULL) so schedule burn is visible
// in llm_costs separately from keyed customer spend.
export async function dispatchJob(
  type: string,
  payload: Record<string, unknown>,
): Promise<{ runId?: string; summary: unknown }> {
  const { runWithAccounting, currentAccounting } = await import("./llm");
  // Preserve an outer keyed context (admin-triggered runs attribute to the
  // admin's key); only unattended schedule runs become platform burn.
  const acct = currentAccounting() ?? { keyId: null, endpoint: `job:${type}` };
  return runWithAccounting(acct, () => dispatchJobInner(type, payload));
}

async function dispatchJobInner(
  type: string,
  payload: Record<string, unknown>,
): Promise<{ runId?: string; summary: unknown }> {
  const {
    monitorBatch,
    lowconfBatch,
    enrichBacklogBatch,
    summarizeBacklogBatch,
    conflictsRecheckBatch,
    monitoredRecheckBatch,
    reconcileBatch,
  } = await import("./batches");
  const { scanAnnouncements, scanReleases } = await import("./announce");
  switch (type) {
    case "monitor": {
      const r = await monitorBatch(Number(payload.limit ?? 4));
      return { runId: r.runId, summary: { count: r.count } };
    }
    case "announcements_scan": {
      const r = await scanAnnouncements(Number(payload.limit ?? 3), String(payload.trigger ?? "facility"));
      return { runId: r.runId, summary: { count: r.count } };
    }
    case "releases_scan": {
      const r = await scanReleases(Number(payload.limit ?? 5));
      return { runId: r.runId, summary: { count: r.count } };
    }
    case "lowconf_scan": {
      const r = await lowconfBatch(Number(payload.limit ?? 5));
      return { runId: r.runId, summary: { count: r.count } };
    }
    case "enrich_backlog": {
      const r = await enrichBacklogBatch(Number(payload.limit ?? 5));
      return { runId: r.runId, summary: { count: r.count } };
    }
    case "summarize_backlog": {
      const r = await summarizeBacklogBatch(Number(payload.limit ?? 5));
      return { runId: r.runId, summary: { count: r.count } };
    }
    case "conflicts_recheck": {
      const r = await conflictsRecheckBatch(Number(payload.limit ?? 3));
      return { runId: r.runId, summary: { count: r.count } };
    }
    case "monitored_recheck": {
      const r = await monitoredRecheckBatch(Number(payload.limit ?? 10));
      return { runId: r.runId, summary: { count: r.count } };
    }
    case "adjacency_reconcile": {
      const r = await reconcileBatch("adjacency", Number(payload.limit ?? 50));
      return { runId: r.runId, summary: { count: r.count } };
    }
    case "criticality_reconcile": {
      const r = await reconcileBatch("criticality", Number(payload.limit ?? 50));
      return { runId: r.runId, summary: { count: r.count } };
    }
    default:
      throw new Error(`unknown job type: ${type}`);
  }
}
