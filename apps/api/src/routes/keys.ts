import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { randomBytes, randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { apiKeys, agentRuns } from "../db/schema";
import { protect, hashKey, type AgentPerm } from "../lib/auth";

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
      rateLimit: z.number().int().min(1).max(100000).default(1000),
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
        rateLimit: body.rateLimit,
        ownerContact: body.ownerContact ?? null,
        expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86400000) : null,
      })
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        agentId: apiKeys.agentId,
        permissions: apiKeys.permissions,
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
      rateLimit: apiKeys.rateLimit,
      ownerContact: apiKeys.ownerContact,
      expiresAt: apiKeys.expiresAt,
      lastUsedAt: apiKeys.lastUsedAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys);
  return c.json({ count: rows.length, results: rows });
});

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
