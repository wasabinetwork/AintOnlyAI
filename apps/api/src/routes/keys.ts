import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { apiKeys } from "../db/schema";
import { protect, hashKey, type AgentPerm } from "../lib/auth";

export const keysRouter = new Hono();

const PERMS: AgentPerm[] = ["read", "research", "propose"];

// All key management is admin-only (master ADMIN_API_KEY).
// POST /api/v1/keys — issue an agent key (plaintext shown ONCE).
keysRouter.post(
  "/",
  protect(),
  zValidator(
    "json",
    z.object({
      name: z.string().min(1).max(120),
      permissions: z.array(z.enum(["read", "research", "propose"])).default(["read"]),
      rateLimit: z.number().int().min(1).max(100000).default(1000),
    }),
  ),
  async (c) => {
    const body = c.req.valid("json");
    const key = `ak_${randomBytes(24).toString("hex")}`;
    const [row] = await db
      .insert(apiKeys)
      .values({
        name: body.name,
        keyHash: hashKey(key),
        permissions: body.permissions,
        rateLimit: body.rateLimit,
      })
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        permissions: apiKeys.permissions,
        rateLimit: apiKeys.rateLimit,
        createdAt: apiKeys.createdAt,
      });
    return c.json({ ...row, key }, 201);
  },
);

// GET /api/v1/keys — list keys (hashes never leave the server).
keysRouter.get("/", protect(), async (c) => {
  const rows = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      permissions: apiKeys.permissions,
      rateLimit: apiKeys.rateLimit,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys);
  return c.json({ count: rows.length, results: rows });
});

// DELETE /api/v1/keys/:id — revoke immediately (lookups are per-request).
keysRouter.delete("/:id", protect(), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  await db.delete(apiKeys).where(eq(apiKeys.id, id));
  return c.json({ id, revoked: true });
});

export { PERMS };
