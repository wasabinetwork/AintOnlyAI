import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { protect } from "../lib/auth";

// ONE-SHOT production remediation for the MVP hygiene pass (Phase 0).
// Backfills categories on auto-created stub entities, remaps the deprecated
// "cloud" category to "data_centers", drops the stray "ai_infrastructure"
// category, and retypes openai/anthropic (research_lab) + pytorch (project).
// Intended to be called exactly once, then this endpoint is removed.
export const adminRouter = new Hono();

const STUB_CATEGORIES: Record<string, string[]> = {
  "6-inch-inp-scalable-wafer-fabs": ["semiconductors"],
  "chips-act": ["semiconductors"],
  hyperscalers: ["data_centers"],
  "co-packaged-optics-cpo": ["optical_infrastructure"],
  "optical-circuit-switches-ocs": ["optical_infrastructure", "networking"],
  "indium-phosphide-inp-semiconductor-technology": ["semiconductors", "optical_infrastructure"],
  "optical-transceivers": ["optical_infrastructure", "networking"],
  "high-power-inp-based-semiconductor-lasers": ["optical_infrastructure", "semiconductors"],
  "u-s-based-manufacturing-r-d-and-capacity-expansion": ["semiconductors"],
};

const rowCount = (r: unknown): number =>
  typeof (r as { rowCount?: unknown })?.rowCount === "number"
    ? ((r as { rowCount: number }).rowCount ?? 0)
    : 0;

adminRouter.post("/remediate", protect(), async (c) => {
  let stubs = 0;
  for (const [slug, cats] of Object.entries(STUB_CATEGORIES)) {
    const r = await db.execute(
      sql`UPDATE entities SET categories = ${JSON.stringify(cats)}::jsonb WHERE slug = ${slug} AND (categories = '[]'::jsonb OR categories IS NULL)`,
    );
    stubs += rowCount(r);
  }
  // "cloud" -> "data_centers" (avoid duplicating where already present)
  const r1 = await db.execute(
    sql`UPDATE entities SET categories = categories - 'cloud' WHERE categories ? 'cloud' AND categories ? 'data_centers'`,
  );
  const r2 = await db.execute(
    sql`UPDATE entities SET categories = (categories - 'cloud') || '["data_centers"]'::jsonb WHERE categories ? 'cloud'`,
  );
  // drop stray "ai_infrastructure"
  const r3 = await db.execute(
    sql`UPDATE entities SET categories = categories - 'ai_infrastructure' WHERE categories ? 'ai_infrastructure'`,
  );
  // retype to MVP taxonomy
  const r4 = await db.execute(
    sql`UPDATE entities SET type = 'research_lab' WHERE slug IN ('openai', 'anthropic')`,
  );
  const r5 = await db.execute(
    sql`UPDATE entities SET type = 'project' WHERE slug = 'pytorch'`,
  );
  return c.json({
    ok: true,
    report: {
      stubs_backfilled: stubs,
      cloud_remapped: rowCount(r1) + rowCount(r2),
      ai_infrastructure_dropped: rowCount(r3),
      retyped: rowCount(r4) + rowCount(r5),
    },
  });
});
