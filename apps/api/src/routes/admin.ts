import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { protect } from "../lib/auth";

// ONE-SHOT production remediation for the PRD §38 taxonomy rename.
// Remaps optical_infrastructure -> optics and research_labs -> research across
// all entity category arrays (dedup-safe). Intended to be called exactly
// once, then this endpoint is removed.
export const adminRouter = new Hono();

const rowCount = (r: unknown): number =>
  typeof (r as { rowCount?: unknown })?.rowCount === "number"
    ? ((r as { rowCount: number }).rowCount ?? 0)
    : 0;

adminRouter.post("/remediate-taxonomy", protect(), async (c) => {
  const report: Record<string, number> = {};
  const swaps: [string, string][] = [
    ["optical_infrastructure", "optics"],
    ["research_labs", "research"],
  ];
  for (const [oldC, newC] of swaps) {
    // NOTE: the jsonb ? existence operator cannot take bound parameters
    // (Postgres can't infer their type → error 500). Use @> containment
    // instead — the same pattern entities.ts already uses live.
    const r1 = await db.execute(
      sql`UPDATE entities SET categories = categories - (${oldC}::text) WHERE categories @> to_jsonb(ARRAY[${oldC}]) AND categories @> to_jsonb(ARRAY[${newC}])`,
    );
    const r2 = await db.execute(
      sql`UPDATE entities SET categories = (categories - (${oldC}::text)) || jsonb_build_array((${newC}::text)) WHERE categories @> to_jsonb(ARRAY[${oldC}])`,
    );
    report[`${oldC}_remapped`] = rowCount(r1) + rowCount(r2);
  }
  return c.json({ ok: true, report });
});
