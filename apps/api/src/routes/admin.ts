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
    // NOTE: the ? existence operator needs explicit ::text casts, otherwise
    // Postgres cannot infer the parameter type (error 500).
    const r1 = await db.execute(
      sql`UPDATE entities SET categories = categories - ${oldC} WHERE categories ? (${oldC}::text) AND categories ? (${newC}::text)`,
    );
    const r2 = await db.execute(
      sql`UPDATE entities SET categories = (categories - ${oldC}) || jsonb_build_array(${newC}) WHERE categories ? (${oldC}::text)`,
    );
    report[`${oldC}_remapped`] = rowCount(r1) + rowCount(r2);
  }
  return c.json({ ok: true, report });
});
