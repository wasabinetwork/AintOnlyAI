import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { apiKeys } from "../db/schema";

// Simple API-key gate for admin-only mutation routes. If ADMIN_API_KEY is not
// set, the gate is open (local dev convenience). In production always set
// ADMIN_API_KEY.
export function protect() {
  return createMiddleware(async (c: Context, next) => {
    const required = process.env.ADMIN_API_KEY;
    if (!required) {
      await next();
      return;
    }
    const headerKey =
      c.req.header("x-api-key") ||
      c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ||
      "";
    if (headerKey !== required) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  });
}

export function getApiKey(c: Context): string | null {
  return (
    c.req.header("x-api-key") ||
    c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ||
    null
  );
}

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export type AgentPerm = "read" | "research" | "propose" | "admin";

export interface KeyContext {
  keyId: string;
  name: string;
  permissions: AgentPerm[];
}

async function resolveKey(c: Context): Promise<KeyContext | null> {
  const headerKey = getApiKey(c);
  const required = process.env.ADMIN_API_KEY;
  if (!required && !headerKey) {
    // Local dev convenience: open gate behaves as admin.
    return { keyId: "local-dev", name: "local-dev", permissions: ["admin"] };
  }
  if (headerKey && required && headerKey === required) {
    return { keyId: "admin", name: "admin", permissions: ["admin"] };
  }
  if (!headerKey) return null;
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, hashKey(headerKey)))
    .limit(1);
  if (!row) return null;
  return {
    keyId: row.id,
    name: row.name,
    permissions: (row.permissions ?? ["read"]) as AgentPerm[],
  };
}

// Hourly per-key rate limits (admin/master key exempt).
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

async function checkRateLimit(keyId: string, limit: number): Promise<boolean> {
  const now = Date.now();
  const b = rateBuckets.get(keyId);
  if (!b || b.resetAt <= now) {
    rateBuckets.set(keyId, { count: 1, resetAt: now + 3600000 });
    return true;
  }
  if (b.count >= limit) return false;
  b.count++;
  return true;
}

// Tiered agent auth (PRD §34): `research` unlocks agent research/discovery/
// monitor/scan; `propose` adds ingestion + webhook subscription; `admin`
// (master key) unlocks everything. 401 = unknown/missing key, 403 = valid
// key without the needed permission, 429 = over the key's hourly budget.
export function agentAuth(...minPerms: AgentPerm[]) {
  return createMiddleware(async (c: Context, next) => {
    const ctx = await resolveKey(c);
    if (!ctx) return c.json({ error: "unauthorized" }, 401);
    const ok =
      ctx.permissions.includes("admin") ||
      minPerms.some((p) => ctx.permissions.includes(p));
    if (!ok) return c.json({ error: "forbidden: insufficient key permissions" }, 403);
    if (!ctx.permissions.includes("admin")) {
      const [row] = await db
        .select({ rateLimit: apiKeys.rateLimit })
        .from(apiKeys)
        .where(eq(apiKeys.id, ctx.keyId))
        .limit(1);
      const allowed = await checkRateLimit(ctx.keyId, row?.rateLimit ?? 1000);
      if (!allowed) {
        return c.json({ error: "rate_limited: hourly budget exhausted" }, 429);
      }
    }
    c.set("agentKey" as never, ctx as never);
    await next();
  });
}
