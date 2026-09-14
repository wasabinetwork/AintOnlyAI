import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { randomBytes, randomUUID } from "crypto";
import { eq, sql, desc } from "drizzle-orm";
import { db } from "../db";
import { apiKeys, agentRuns, apiUsage, keyRequests } from "../db/schema";
import { protect, agentAuth, hashKey, type AgentPerm, type KeyContext } from "../lib/auth";

export const keysRouter = new Hono();

const PERMS: AgentPerm[] = ["read", "research", "propose", "publish"];

// All key management is admin-only (master ADMIN_API_KEY).
// POST /api/v1/keys — issue an agent key (plaintext shown ONCE). The stable
// `agent_id` is the agent's authenticated identity (§34); issuance is audit
// logged as an agent_runs row.
keysRouter.post(
  "/",
  protect(),
  zValidator(
    "json",
    z.object({
      name: z.string().min(1).max(120),
      agent_id: z.string().min(1).max(80).optional(),
      permissions: z.array(z.enum(["read", "research", "propose", "publish"])).default(["read"]),
      tier: z.enum(["developer", "research", "agent", "enterprise"]).default("developer"),
      // Omit rateLimit to inherit the tier default; set it for a custom
      // Enterprise-style override.
      rateLimit: z.number().int().min(1).max(1000000).optional(),
      ownerContact: z.string().max(200).optional(),
      expiresInDays: z.number().int().min(1).max(3650).optional(),
    }),
  ),
  async (c) => {
    const body = c.req.valid("json");
    const key = `ak_${randomBytes(24).toString("hex")}`;
    const agentId =
      body.agent_id ?? `agent-${nameSlug(body.name)}-${randomBytes(3).toString("hex")}`;
    const [row] = await db
      .insert(apiKeys)
      .values({
        name: body.name,
        agentId,
        keyHash: hashKey(key),
        permissions: body.permissions,
        tier: body.tier,
        rateLimit: body.rateLimit ?? null,
        ownerContact: body.ownerContact ?? null,
        expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86400000) : null,
      })
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        agentId: apiKeys.agentId,
        permissions: apiKeys.permissions,
        tier: apiKeys.tier,
        rateLimit: apiKeys.rateLimit,
        createdAt: apiKeys.createdAt,
      });
    await db.insert(agentRuns).values({
      id: randomUUID(),
      agentId: "key-admin",
      type: "key_issued",
      status: "finished",
      metrics: { key_id: row.id, agent_id: row.agentId, permissions: body.permissions },
    });
    // Key delivery by email when the owner contact is an email address.
    if (body.ownerContact && body.ownerContact.includes("@")) {
      const { sendEmail, keyDeliveryHtml } = await import("../lib/email");
      void sendEmail({
        to: body.ownerContact,
        subject: "Your AintOnlyAI API key",
        html: keyDeliveryHtml({ key, tier: (body as any).tier ?? "developer", agentId: row.agentId ?? "" }),
        text: `Your AintOnlyAI API key: ${key} — store it now, shown once.`,
        tags: { kind: "key-delivery" },
      }).catch(() => {});
    }
    return c.json({ ...row, key }, 201);
  },
);

function nameSlug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "agent";
}

// GET /api/v1/keys — list keys (hashes never leave the server).
keysRouter.get("/", protect(), async (c) => {
  const rows = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      agentId: apiKeys.agentId,
      permissions: apiKeys.permissions,
      tier: apiKeys.tier,
      rateLimit: apiKeys.rateLimit,
      ownerContact: apiKeys.ownerContact,
      expiresAt: apiKeys.expiresAt,
      lastUsedAt: apiKeys.lastUsedAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys);
  return c.json({ count: rows.length, results: rows });
});

// POST /api/v1/keys/request — self-serve signup (§35): anyone may request
// a 7-day trial Developer key with an email + use case. Owner approves via
// POST /keys/requests/:id/approve (issues the trial key, shown once) or
// rejects. Paid tiers (incl. full Developer) go through /billing/checkout.
// Keyless but IP-throttled upstream; requests are capped per email per day.
keysRouter.post(
  "/request",
  zValidator(
    "json",
    z.object({
      email: z.string().email().max(200),
      use_case: z.string().min(1).max(1000),
      tier: z.enum(["developer", "research"]).default("developer"),
    }),
  ),
  async (c) => {
    const body = c.req.valid("json");
    const since = await db.execute(sql`
      SELECT COUNT(*)::int AS n FROM key_requests
      WHERE email = ${body.email} AND created_at > NOW() - INTERVAL '1 day'`);
    if (Number(((since as any).rows ?? since)[0]?.n ?? 0) >= 3) {
      return c.json({ error: "rate_limited: max 3 requests per email per day" }, 429);
    }
    const [row] = await db
      .insert(keyRequests)
      .values({ email: body.email, useCase: body.use_case, tierRequested: body.tier })
      .returning({ id: keyRequests.id });
    return c.json({ id: row.id, status: "pending" }, 202);
  },
);

keysRouter.get("/requests", protect(), async (c) => {
  const status = c.req.query("status");
  const rows = await db
    .select()
    .from(keyRequests)
    .where(status ? eq(keyRequests.status, status) : undefined)
    .orderBy(desc(keyRequests.createdAt))
    .limit(200);
  return c.json({ count: rows.length, results: rows });
});

keysRouter.post("/:id/approve-request", protect(), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [req] = await db.select().from(keyRequests).where(eq(keyRequests.id, id)).limit(1);
  if (!req || req.status !== "pending") return c.json({ error: "not pending" }, 409);
  const key = `ak_${randomBytes(24).toString("hex")}`;
  const agentId = `agent-${nameSlug(req.email.split("@")[0])}-${randomBytes(3).toString("hex")}`;
  // Trial, not a grant: 7-day Developer key. Full Developer and higher
  // tiers are purchased via /billing/checkout (keyed at fulfillment).
  const trialEnd = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  const [keyRow] = await db
    .insert(apiKeys)
    .values({
      name: `trial:${req.email}`,
      agentId,
      keyHash: hashKey(key),
      permissions: ["read"],
      tier: "developer",
      rateLimit: null,
      ownerContact: req.email,
      expiresAt: trialEnd,
    })
    .returning({ id: apiKeys.id });
  await db
    .update(keyRequests)
    .set({ status: "approved", reviewedAt: new Date() })
    .where(eq(keyRequests.id, id));
  await db.insert(agentRuns).values({
    id: randomUUID(),
    agentId: "key-admin",
    type: "key_issued",
    status: "finished",
    metrics: { key_id: keyRow.id, agent_id: agentId, self_serve: true },
  });
  return c.json({ key_id: keyRow.id, agent_id: agentId, key, trial_ends_at: trialEnd.toISOString() }, 201);
});

keysRouter.post("/:id/reject-request", protect(), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  await db
    .update(keyRequests)
    .set({ status: "rejected", reviewedAt: new Date() })
    .where(eq(keyRequests.id, id));
  return c.json({ id, status: "rejected" });
});

// GET /api/v1/keys/:id/usage — metering (§35): per-endpoint aggregates over
// the trailing 30d, plus the live hour-window burn. Admin sees any key;
// a key holder sees only their own key.
keysRouter.get("/:id/usage", agentAuth("read"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const ctx = c.get("agentKey" as never) as KeyContext | undefined;
  const isAdmin = ctx?.permissions?.includes("admin") ?? false;
  if (!isAdmin && ctx?.keyId !== id) {
    return c.json({ error: "forbidden: own key only" }, 403);
  }
  const rows = await db
    .select({
      endpoint: apiUsage.endpoint,
      requests: sql<number>`SUM(${apiUsage.requests})::int`,
      cost: sql<number>`SUM(${apiUsage.costSum})::int`,
    })
    .from(apiUsage)
    .where(eq(apiUsage.keyId, id))
    .groupBy(apiUsage.endpoint)
    .orderBy(desc(sql`SUM(${apiUsage.costSum})`));
  const totals = rows.reduce(
    (a, r) => ({ requests: a.requests + Number(r.requests ?? 0), cost: a.cost + Number(r.cost ?? 0) }),
    { requests: 0, cost: 0 },
  );
  return c.json({ key_id: id, totals, by_endpoint: rows, window: "trailing history (hourly buckets)" });
});

// Enterprise orgs (§35): create + list (admin). Keys join an org via
// PATCH /keys/:id {org_id}; org-scoped keys read that org's private rows.
keysRouter.post(
  "/orgs",
  protect(),
  zValidator("json", z.object({ id: z.string().min(1).max(80), name: z.string().min(1).max(200) })),
  async (c) => {
    const body = c.req.valid("json");
    const { organizations } = await import("../db/schema");
    const [row] = await db
      .insert(organizations)
      .values({ id: body.id, name: body.name })
      .onConflictDoNothing()
      .returning({ id: organizations.id, name: organizations.name });
    return c.json(row ?? { id: body.id, exists: true }, 201);
  },
);

keysRouter.get("/orgs", protect(), async (c) => {
  const { organizations } = await import("../db/schema");
  const rows = await db.select().from(organizations).limit(200);
  return c.json({ count: rows.length, results: rows });
});

keysRouter.patch(
  "/:id",
  protect(),
  zValidator(
    "json",
    z.object({
      org_id: z.string().max(80).nullable().optional(),
      rateLimit: z.number().int().min(1).max(1000000).nullable().optional(),
      tier: z.enum(["developer", "research", "agent", "enterprise"]).optional(),
      ownerContact: z.string().max(200).nullable().optional(),
      expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
    }),
  ),
  async (c) => {
    const id = c.req.param("id");
    if (!id) return c.json({ error: "missing id" }, 400);
    const body = c.req.valid("json");
    const patch: Record<string, unknown> = {};
    if (body.org_id !== undefined) patch.orgId = body.org_id;
    if (body.rateLimit !== undefined) patch.rateLimit = body.rateLimit;
    if (body.tier !== undefined) patch.tier = body.tier;
    if (body.ownerContact !== undefined) patch.ownerContact = body.ownerContact;
    if (body.expiresInDays !== undefined) {
      patch.expiresAt = body.expiresInDays == null ? null : new Date(Date.now() + body.expiresInDays * 86400000);
    }
    if (Object.keys(patch).length === 0) return c.json({ error: "nothing to update" }, 400);
    await db.update(apiKeys).set(patch).where(eq(apiKeys.id, id));
    return c.json({ id, updated: true });
  },
);

// DELETE /api/v1/keys/:id — revoke immediately (lookups are per-request).
// Revocation is audit logged.
keysRouter.delete("/:id", protect(), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id)).limit(1);
  await db.delete(apiKeys).where(eq(apiKeys.id, id));
  await db.insert(agentRuns).values({
    id: randomUUID(),
    agentId: "key-admin",
    type: "key_revoked",
    status: "finished",
    metrics: { key_id: id, agent_id: (row as any)?.agentId ?? null, name: row?.name ?? null },
  });
  return c.json({ id, revoked: true });
});

export { PERMS };
