import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, desc } from "drizzle-orm";
import { db } from "../db";
import { webhookSubscriptions, webhookDeliveries } from "../db/schema";
import { protect, agentAuth, safeEqual } from "../lib/auth";
import { replayDelivery } from "../lib/events";
import { EVENT_TYPES, EVENT_DESCRIPTIONS } from "@aintonlyai/shared";

export const webhooksRouter = new Hono();

// Public event catalogue (also the validation source for subscriptions).
webhooksRouter.get("/events", (c) => {
  return c.json({
    count: EVENT_TYPES.length,
    events: EVENT_TYPES.map((t) => ({ type: t, description: EVENT_DESCRIPTIONS[t] ?? "" })),
  });
});

const subscribeSchema = z.object({
  url: z.string().url(),
  event_types: z.array(z.string()).default([]),
  secret: z.string().optional().default(""),
});

webhooksRouter.post("/subscribe", agentAuth("propose"), zValidator("json", subscribeSchema), async (c) => {
  const body = c.req.valid("json");
  // Empty subscriptions match nothing and deliver nothing — reject loudly
  // with the valid list instead of a silent no-op.
  const valid = (EVENT_TYPES as readonly string[]);
  const unknown = body.event_types.filter((t) => !valid.includes(t));
  if (body.event_types.length === 0 || unknown.length > 0) {
    return c.json(
      {
        error: body.event_types.length === 0 ? "event_types must be non-empty" : "unknown event types",
        unknown,
        valid_event_types: [...valid],
      },
      400,
    );
  }
  const [row] = await db
    .insert(webhookSubscriptions)
    .values({ url: body.url, eventTypes: body.event_types, secret: body.secret })
    .returning({ id: webhookSubscriptions.id });
  return c.json({ id: row.id }, 201);
});

// Delivery log (§33 outbox tail): every attempt persisted; failed rows are
// the DLQ. Admin-only (payloads may carry staged content).
webhooksRouter.get("/deliveries", protect(), async (c) => {
  const status = c.req.query("status");
  const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
  const rows = await db
    .select()
    .from(webhookDeliveries)
    .where(status ? eq(webhookDeliveries.status, status) : undefined)
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(limit);
  return c.json({ count: rows.length, results: rows });
});

webhooksRouter.post("/deliveries/:id/replay", protect(), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const r = await replayDelivery(id);
  return c.json(r, r.ok ? 200 : 404);
});

webhooksRouter.get("/", protect(), async (c) => {
  const rows = await db.select().from(webhookSubscriptions).limit(200);
  // Secrets are never listed — only whether one is set.
  return c.json({
    count: rows.length,
    results: rows.map((r) => ({
      id: r.id,
      url: r.url,
      event_types: r.eventTypes,
      has_secret: (r.secret ?? "") !== "",
      created_at: r.createdAt,
    })),
  });
});

// DELETE /webhooks/:id — self-serve unsubscribe: the caller proves ownership
// with the subscription's signing secret (same pattern as /mine); the admin
// master key may delete without it.
webhooksRouter.delete(
  "/:id",
  agentAuth("propose"),
  zValidator("json", z.object({ secret: z.string().optional().default("") })),
  async (c) => {
    const id = c.req.param("id");
    if (!id) return c.json({ error: "missing id" }, 400);
    const ctx = c.get("agentKey" as never) as { keyId: string; permissions: string[] } | undefined;
    const isAdmin = ctx?.permissions?.includes("admin") ?? false;
    const [row] = await db.select().from(webhookSubscriptions).where(eq(webhookSubscriptions.id, id)).limit(1);
    if (!row) return c.json({ error: "not found" }, 404);
    const { secret } = c.req.valid("json");
    if (!isAdmin && !(row.secret !== "" && secret !== "" && safeEqual(row.secret, secret))) {
      return c.json({ error: "forbidden: subscription secret required" }, 403);
    }
    await db.delete(webhookSubscriptions).where(eq(webhookSubscriptions.id, id));
    return c.json({ id, deleted: true });
  },
);
// POST /webhooks/mine — self-serve lookup for key holders: returns only the
// subscriptions carrying your exact signing secret (sent in the body, never
// logged), so agents can audit their own hooks without admin access.
webhooksRouter.post(
  "/mine",
  agentAuth("propose"),
  zValidator("json", z.object({ secret: z.string().min(1) })),
  async (c) => {
    const { secret } = c.req.valid("json");
    const rows = await db.select().from(webhookSubscriptions);
    const mine = rows.filter((r) => r.secret !== "" && safeEqual(r.secret, secret));
    return c.json({
      count: mine.length,
      results: mine.map((r) => ({ id: r.id, url: r.url, event_types: r.eventTypes })),
    });
  },
);
