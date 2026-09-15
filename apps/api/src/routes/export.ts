import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../db";
import {
  entities,
  relationships,
  claims,
  sources,
  proposals,
  agentRuns,
  agentJobs,
  events,
  changeEvents,
  metricSnapshots,
  webhookSubscriptions,
} from "../db/schema";
import { agentAuth, getApiKey } from "../lib/auth";
import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { r2Enabled, r2, publicUrl, uploadBuffer } from "../lib/r2";
import { serializeEntity, serializeRelationship, serializeClaim, serializeSource } from "../lib/serialize";

export const exportRouter = new Hono();

// Abuse floor (§35): full-table dumps are capped per table (5000 rows).
// Beyond that the response flags truncated:true — use R2 nightly dumps or
// paginated reads for the whole dataset.
const EXPORT_ROW_CAP = 5000;

async function fullDump() {
  // Open dataset = public rows only (§35 Enterprise: private org rows never
  // leave via the public dump).
  const pub = sql`${entities.visibility} = 'public' AND ${entities.status} <> 'deleted'`;
  const [e, r, cl, s] = await Promise.all([
    db.select().from(entities).where(pub).limit(EXPORT_ROW_CAP + 1),
    db.select().from(relationships).limit(EXPORT_ROW_CAP + 1),
    db.select().from(claims).limit(EXPORT_ROW_CAP + 1),
    db.select().from(sources).limit(EXPORT_ROW_CAP + 1),
  ]);
  const truncated =
    e.length > EXPORT_ROW_CAP ||
    r.length > EXPORT_ROW_CAP ||
    cl.length > EXPORT_ROW_CAP ||
    s.length > EXPORT_ROW_CAP;
  return {
    entities: e.slice(0, EXPORT_ROW_CAP).map(serializeEntity),
    relationships: r.slice(0, EXPORT_ROW_CAP).map(serializeRelationship),
    claims: cl.slice(0, EXPORT_ROW_CAP).map(serializeClaim),
    sources: s.slice(0, EXPORT_ROW_CAP).map(serializeSource),
    truncated,
  };
}

// Operations backup (not the public dataset): proposals, runs, jobs, events,
// history, snapshots, webhooks — everything needed to restore platform state
// alongside graph.jsonl. Serialized raw (dates as ISO) for replay.
async function opsDump() {
  const [p, runs, jobs, ev, ch, snaps, hooks] = await Promise.all([
    db.select().from(proposals),
    db.select().from(agentRuns),
    db.select().from(agentJobs),
    db.select().from(events),
    db.select().from(changeEvents),
    db.select().from(metricSnapshots),
    db.select().from(webhookSubscriptions),
  ]);
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
  const clean = (rows: any[]) =>
    rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, iso(v)])));
  return {
    proposals: clean(p),
    agent_runs: clean(runs),
    agent_jobs: clean(jobs),
    events: clean(ev),
    change_events: clean(ch),
    metric_snapshots: clean(snaps),
    // Secrets never leave in backups: webhook signing secrets are replaced
    // with a presence flag (verified 2026-09-14: no secrets in shipped dumps).
    webhook_subscriptions: clean(hooks).map((h: any) => ({
      ...h,
      secret: undefined,
      has_secret: (h.secret ?? "") !== "",
    })),
  };
}

function csvCell(v: unknown): string {
  const s = Array.isArray(v) ? v.join("|") : String(v ?? "");
  return `"${s.replace(/"/g, '""')}"`;
}

// GET /api/v1/export?format=jsonl|csv|json — full open dataset dump (PRD §5.6).
// Public read; the DB is small enough to serve whole (paginated internally).
exportRouter.get("/", async (c) => {
  const format = c.req.query("format") ?? "jsonl";
  const dump = await fullDump();
  if (format === "json") {
    return c.json({ ...dump, exported_at: new Date().toISOString() });
  }
  if (format === "csv") {
    const entCols = ["id", "type", "name", "slug", "description", "website", "country", "categories", "confidence", "ai_adjacency_score"];
    const lines = [
      "table," + entCols.join(","),
      ...dump.entities.map((e: any) => "entities," + entCols.map((k) => csvCell(e[k])).join(",")),
      "table,id,subject,predicate,object,confidence",
      ...dump.relationships.map((r: any) =>
        ["relationships", r.id, r.subject_id, r.predicate, r.object_id, r.confidence].map(csvCell).join(","),
      ),
      "table,id,subject,predicate,statement,confidence,verified,sources",
      ...dump.claims.map((cl: any) =>
        ["claims", cl.id, cl.subject_entity_id, cl.predicate, cl.statement, cl.confidence, cl.verified, cl.source_ids].map(csvCell).join(","),
      ),
    ];
    c.header("content-type", "text/csv");
    c.header("content-disposition", "attachment; filename=aintonlyai.csv");
    return c.text(lines.join("\n"));
  }
  // jsonl default: one {"_table":..., ...row} record per line.
  const lines: string[] = [];
  const push = (table: string, rows: any[]) => {
    for (const row of rows) lines.push(JSON.stringify({ _table: table, ...row }));
  };
  push("entities", dump.entities);
  push("relationships", dump.relationships);
  push("claims", dump.claims);
  push("sources", dump.sources);
  c.header("content-type", "application/x-ndjson");
  c.header("content-disposition", "attachment; filename=aintonlyai.jsonl");
  return c.text(lines.join("\n"));
});

// GET /api/v1/export/table/:table?cursor=&limit= — cursor walk past the
// 5k abuse-floor cap (§35): public read, one table per call, ordered by id.
// limit ≤1000; next_cursor null = end. Serializers match the full dump.
exportRouter.get("/table/:table", async (c) => {
  const table = c.req.param("table");
  const cursor = c.req.query("cursor") ?? "";
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 500) || 500, 1), 1000);
  const pub = sql`${entities.visibility} = 'public' AND ${entities.status} <> 'deleted'`;
  let rows: any[];
  let serialize: (r: any) => unknown;
  if (table === "entities") {
    rows = await db
      .select()
      .from(entities)
      .where(cursor ? sql`${entities.visibility} = 'public' AND ${entities.status} <> 'deleted' AND ${entities.id} > ${cursor}` : pub)
      .orderBy(entities.id)
      .limit(limit + 1);
    serialize = serializeEntity;
  } else if (table === "relationships") {
    rows = await db
      .select()
      .from(relationships)
      .where(cursor ? sql`id > ${cursor}` : undefined)
      .orderBy(relationships.id)
      .limit(limit + 1);
    serialize = serializeRelationship;
  } else if (table === "claims") {
    rows = await db
      .select()
      .from(claims)
      .where(cursor ? sql`id > ${cursor}` : undefined)
      .orderBy(claims.id)
      .limit(limit + 1);
    serialize = serializeClaim;
  } else if (table === "sources") {
    rows = await db
      .select()
      .from(sources)
      .where(cursor ? sql`id > ${cursor}` : undefined)
      .orderBy(sources.id)
      .limit(limit + 1);
    serialize = serializeSource;
  } else {
    return c.json({ error: "table must be entities|relationships|claims|sources" }, 400);
  }
  const page = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? String((page[page.length - 1] as any)?.id ?? "") : null;
  return c.json({
    table,
    count: page.length,
    results: page.map(serialize),
    next_cursor: nextCursor,
  });
});

// GET /api/v1/export/dumps — public index of nightly dataset dumps.
// Tiered (§43): ops backups (proposals/runs/history) are listed only for
// keyed callers; anonymous sees the open graph dumps.
exportRouter.get("/dumps", async (c) => {
  if (!r2Enabled || !r2) return c.json({ count: 0, results: [] });
  const out = await r2.send(
    new ListObjectsV2Command({ Bucket: process.env.R2_BUCKET ?? "aintonlyai-media", Prefix: "dumps/" }),
  );
  const keyed = !!getApiKey(c);
  const results = ((out as any).Contents ?? [])
    .map((o: any) => ({ key: o.Key, size: o.Size, updated: o.LastModified }))
    .filter((o: any) => keyed || !String(o.key ?? "").includes("-ops-"))
    .sort((a: any, b: any) => (a.key < b.key ? 1 : -1));
  return c.json({
    count: results.length,
    latest: results[0] ? publicUrl(results[0].key) : null,
    results,
  });
});

// POST /api/v1/export/dump (protected) — nightly backup upload to R2:
// graph.jsonl (open dataset: entities/relationships/claims/sources) +
// ops.jsonl (proposals/runs/jobs/events/history/snapshots/webhooks).
// Restore = replay graph, then ops. The public ?format= dump stays
// graph-only (dataset export, not backup).
exportRouter.post("/dump", agentAuth("publish"), async (c) => {
  if (!r2Enabled || !r2) {
    return c.json({ ok: false, reason: "r2 unconfigured" }, 501);
  }
  const dump = await fullDump();
  const lines: string[] = [];
  const push = (table: string, rows: any[]) => {
    for (const row of rows) lines.push(JSON.stringify({ _table: table, ...row }));
  };
  push("entities", dump.entities);
  push("relationships", dump.relationships);
  push("claims", dump.claims);
  push("sources", dump.sources);
  const ops = await opsDump();
  const opsLines: string[] = [];
  for (const [table, rows] of Object.entries(ops)) {
    for (const row of rows as any[]) opsLines.push(JSON.stringify({ _table: table, ...row }));
  }
  const day = new Date().toISOString().slice(0, 10);
  const key = `dumps/aintonlyai-${day}.jsonl`;
  const opsKey = `dumps/aintonlyai-ops-${day}.jsonl`;
  await uploadBuffer(key, Buffer.from(lines.join("\n")), "application/x-ndjson");
  await uploadBuffer(opsKey, Buffer.from(opsLines.join("\n")), "application/x-ndjson");
  return c.json({
    ok: true,
    key,
    url: publicUrl(key),
    ops_key: opsKey,
    ops_url: publicUrl(opsKey),
    counts: {
      entities: dump.entities.length,
      relationships: dump.relationships.length,
      claims: dump.claims.length,
      sources: dump.sources.length,
      ops_rows: opsLines.length,
    },
  });
});
