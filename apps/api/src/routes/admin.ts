import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { sources } from "../db/schema";
import { protect } from "../lib/auth";
import { classifySource, publisherOf } from "../lib/sources";

// ONE-SHOT production remediation: re-type generic "web" sources via the
// host classifier and fill empty publishers. Intended to be called exactly
// once, then this endpoint is removed.
export const adminRouter = new Hono();

adminRouter.post("/backfill-sources", protect(), async (c) => {
  const rows = await db.select().from(sources);
  let retyped = 0;
  let publishers = 0;
  for (const s of rows) {
    const type = s.type === "web" ? classifySource(s.url, s.title) : s.type;
    const pub = s.publisher || publisherOf(s.url);
    const patch: Partial<{ type: string; publisher: string }> = {};
    if (type !== s.type) patch.type = type;
    if (pub && pub !== s.publisher) patch.publisher = pub;
    if (Object.keys(patch).length === 0) continue;
    await db.update(sources).set(patch).where(eq(sources.id, s.id));
    if (patch.type) retyped++;
    if (patch.publisher) publishers++;
  }
  return c.json({ ok: true, report: { rows: rows.length, retyped, publishers } });
});
