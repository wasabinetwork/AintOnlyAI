import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { createHash, timingSafeEqual } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { apiKeys } from "../db/schema";

// Timing-safe string comparison (master keys, webhook secrets).
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// Simple API-key gate for admin-only mutation routes. Fail-closed: the gate
// is open ONLY when ALLOW_OPEN_GATE=1 is explicitly set (local dev). In every
// other configuration without ADMIN_API_KEY, admin routes 401.
export function protect() {
  return createMiddleware(async (c: Context, next) => {
    const required = process.env.ADMIN_API_KEY;
    if (!required) {
      if (process.env.ALLOW_OPEN_GATE === "1") {
        await next();
        return;
      }
      return c.json({ error: "unauthorized: ADMIN_API_KEY not configured" }, 401);
    }
    const headerKey =
      c.req.header("x-api-key") ||
      c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ||
      "";
    if (!safeEqual(headerKey, required)) {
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

export type AgentPerm = "read" | "research" | "propose" | "publish" | "admin";

export interface KeyContext {
  keyId: string;
  name: string;
  permissions: AgentPerm[];
  agentId?: string;
}

async function resolveKey(c: Context): Promise<KeyContext | null> {
  const headerKey = getApiKey(c);
  const required = process.env.ADMIN_API_KEY;
  if (!required && !headerKey) {
    // Local dev convenience only when explicitly opened.
    if (process.env.ALLOW_OPEN_GATE === "1") {
      return { keyId: "local-dev", name: "local-dev", permissions: ["admin"] };
    }
    return null;
  }
  if (headerKey && required && safeEqual(headerKey, required)) {
    return { keyId: "admin", name: "admin", permissions: ["admin"] };
  }
  if (!headerKey) return null;
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, hashKey(headerKey)))
    .limit(1);
  if (!row) return null;
  // Expired keys authenticate as nothing.
  if (row.expiresAt && new Date(row.expiresAt).getTime() < Date.now()) return null;
  return {
    keyId: row.id,
    agentId: (row as any).agentId ?? undefined,
    name: row.name,
    permissions: (row.permissions ?? ["read"]) as AgentPerm[],
  };
}

// Hourly per-key rate limits (admin/master key exempt). In-memory buckets
// (documented limitation: restart resets budgets; multi-instance would need
// PG-backed buckets).
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

async function checkRateLimit(
  keyId: string,
  limit: number,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const now = Date.now();
  const b = rateBuckets.get(keyId);
  if (!b || b.resetAt <= now) {
    rateBuckets.set(keyId, { count: 1, resetAt: now + 3600000 });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (b.count >= limit) {
    return { allowed: false, retryAfterSec: Math.ceil((b.resetAt - now) / 1000) };
  }
  b.count++;
  return { allowed: true, retryAfterSec: 0 };
}

async function logAuthFailure(c: Context, status: number, reason: string, keyId?: string): Promise<void> {
  try {
    const { agentRuns } = await import("../db/schema");
    const { randomUUID } = await import("crypto");
    await db.insert(agentRuns).values({
      id: randomUUID(),
      agentId: "auth-gate",
      type: "auth_failure",
      status: "failed",
      metrics: {
        http_status: status,
        reason,
        path: new URL(c.req.url).pathname,
        key_id: keyId ?? null,
      },
    });
  } catch {
    // audit logging must never break auth
  }
}

// Tiered agent auth (PRD §34): `research` unlocks agent research/discovery/
// monitor/scan; `propose` adds ingestion + webhook subscription; `publish`
// unlocks approve/merge/retax/tombstone/reconcile/backfills (curated writes);
// `admin` (master key) unlocks everything incl. key management. 401 =
// unknown/missing key, 403 = valid key without the needed permission, 429 =
// over the key's hourly budget (with Retry-After). Auth failures are logged
// as failed agent_runs rows (audit trail, §34 audit_log).
// Permission implication: publish ⊃ research ⊃ read; admin ⊃ all.
// (propose stays separate: submission-only keys shouldn't research.)
const IMPLIED: Record<string, AgentPerm[]> = {
  publish: ["research", "read"],
  research: ["read"],
};

export function agentAuth(...minPerms: AgentPerm[]) {
  return createMiddleware(async (c: Context, next) => {
    const ctx = await resolveKey(c);
    if (!ctx) {
      void logAuthFailure(c, 401, "unauthorized").catch(() => {});
      return c.json({ error: "unauthorized" }, 401);
    }
    const effective = new Set<AgentPerm>(ctx.permissions);
    for (const p of ctx.permissions) {
      for (const q of IMPLIED[p] ?? []) effective.add(q);
    }
    const ok = effective.has("admin") || minPerms.some((p) => effective.has(p));
    if (!ok) {
      void logAuthFailure(c, 403, "insufficient key permissions", ctx.keyId).catch(() => {});
      return c.json({ error: "forbidden: insufficient key permissions" }, 403);
    }
    if (!ctx.permissions.includes("admin")) {
      const [row] = await db
        .select({ rateLimit: apiKeys.rateLimit })
        .from(apiKeys)
        .where(eq(apiKeys.id, ctx.keyId))
        .limit(1);
      const bucket = await checkRateLimit(ctx.keyId, row?.rateLimit ?? 1000);
      if (!bucket.allowed) {
        void logAuthFailure(c, 429, "hourly budget exhausted", ctx.keyId).catch(() => {});
        c.header("Retry-After", String(bucket.retryAfterSec));
        return c.json({ error: "rate_limited: hourly budget exhausted" }, 429);
      }
      // Attribution (§34): last-used stamp per key.
      void db
        .update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.id, ctx.keyId))
        .catch(() => {});
    }
    c.set("agentKey" as never, ctx as never);
    await next();
  });
}
