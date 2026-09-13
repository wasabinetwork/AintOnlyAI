import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { db } from "../db";
import { webhookSubscriptions } from "../db/schema";
import { protect, agentAuth } from "../lib/auth";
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

webhooksRouter.get("/", protect(), async (c) => {
  const rows = await db.select().from(webhookSubscriptions).limit(200);
  return c.json({ count: rows.length, results: rows });
});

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
    const mine = rows.filter((r) => r.secret !== "" && r.secret === secret);
    return c.json({
      count: mine.length,
      results: mine.map((r) => ({ id: r.id, url: r.url, event_types: r.eventTypes })),
    });
  },
);
