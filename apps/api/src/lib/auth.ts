import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { createHash, timingSafeEqual } from "crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { apiKeys, entities } from "../db/schema";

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

// Optional org resolution for public reads (§35 Enterprise): attaches the
// caller's org scope without enforcing auth — keyless callers simply see
// only public rows. Master key sees everything ("*").
export function optionalOrg() {
  return createMiddleware(async (c: Context, next) => {
    try {
      const key = getApiKey(c);
      const required = process.env.ADMIN_API_KEY;
      if (key && required && safeEqual(key, required)) {
        c.set("orgId" as never, "*" as never);
      } else if (key) {
        const [row] = await db
          .select({ orgId: apiKeys.orgId })
          .from(apiKeys)
          .where(eq(apiKeys.keyHash, hashKey(key)))
          .limit(1);
        if (row?.orgId) c.set("orgId" as never, row.orgId as never);
      }
    } catch {
      // org resolution never breaks reads
    }
    await next();
  });
}

export function orgVisibility(orgId: unknown) {
  if (orgId === "*") return undefined;
  if (typeof orgId === "string" && orgId) {
    return sql`(${entities.visibility} = 'public' OR (${entities.visibility} = 'private' AND ${entities.orgId} = ${orgId}))`;
  }
  return sql`${entities.visibility} = 'public'`;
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

// Product volume tiers (§35), orthogonal to capability permissions.
// Tier → default hourly budget; per-key `rateLimit` overrides (Enterprise lever).
export const TIER_BUDGETS: Record<string, number> = {
  public: 0, // keyless: governed by IP throttle, not key budgets
  developer: 1000,
  research: 10000,
  agent: 100000,
  enterprise: 1000000,
};
export type ProductTier = keyof typeof TIER_BUDGETS;

// PG-backed rate buckets (§35): atomic upsert per (key, hour-window).
// Restart-safe and multi-instance-safe (replaces the old in-memory Map).
async function checkRateLimit(
  keyId: string,
  limit: number,
  cost: number,
): Promise<{ allowed: boolean; retryAfterSec: number; remaining: number; resetAt: Date }> {
  const windowStart = new Date();
  windowStart.setMinutes(0, 0, 0);
  const resetAt = new Date(windowStart.getTime() + 3600000);
  try {
    const rows = (await db.execute(sql`
      INSERT INTO rate_buckets (key_id, window_start, count)
      VALUES (${keyId}, ${windowStart}, ${cost})
      ON CONFLICT (key_id, window_start)
      DO UPDATE SET count = rate_buckets.count + ${cost}
      RETURNING count
    `)) as any;
    const count = Number((rows.rows ?? rows)[0]?.count ?? limit + 1);
    if (count > limit) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000)),
        remaining: 0,
        resetAt,
      };
    }
    return { allowed: true, retryAfterSec: 0, remaining: Math.max(0, limit - count), resetAt };
  } catch {
    // Buckets table missing (pre-migration): fail open, never block traffic.
    return { allowed: true, retryAfterSec: 0, remaining: limit, resetAt };
  }
}

function clientIp(c: Context): string {
  return (
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

// Keyless IP throttle (§35 Public tier): shared hourly budget per IP on
// public reads. Generous (600/h) — abuse floor, not paywall.
export function publicThrottle(perHour = 600) {
  return createMiddleware(async (c: Context, next) => {
    if (getApiKey(c)) {
      await next();
      return;
    }
    const bucket = await checkRateLimit(`ip:${clientIp(c)}`, perHour, 1);
    c.header("RateLimit-Limit", String(perHour));
    c.header("RateLimit-Remaining", String(bucket.remaining));
    c.header("RateLimit-Reset", String(Math.floor(bucket.resetAt.getTime() / 1000)));
    if (!bucket.allowed) {
      c.header("Retry-After", String(bucket.retryAfterSec));
      return c.json({ error: "rate_limited: public budget exhausted — use an API key for higher limits" }, 429);
    }
    await next();
  });
}

// Usage ledger write (fire-and-forget; metering must never break requests).
async function recordUsage(keyId: string, endpoint: string, cost: number): Promise<void> {
  try {
    const windowStart = new Date();
    windowStart.setMinutes(0, 0, 0);
    await db.execute(sql`
      INSERT INTO api_usage (key_id, endpoint, window_start, requests, cost_sum)
      VALUES (${keyId}, ${endpoint}, ${windowStart}, 1, ${cost})
      ON CONFLICT (key_id, endpoint, window_start)
      DO UPDATE SET requests = api_usage.requests + 1, cost_sum = api_usage.cost_sum + ${cost}
    `);
  } catch {
    // usage table missing (pre-migration) — skip silently
  }
}

async function emitQuota(
  type: "quota.warning" | "quota.exhausted",
  keyId: string,
  limit: number,
  remaining: number,
): Promise<void> {
  const { emitEvent } = await import("./events");
  await emitEvent(type, null, { key_id: keyId, limit, remaining });
  // Email the key owner when contactable (best-effort).
  try {
    const [row] = await db
      .select({ ownerContact: apiKeys.ownerContact, tier: apiKeys.tier })
      .from(apiKeys)
      .where(eq(apiKeys.id, keyId))
      .limit(1);
    const email = row?.ownerContact ?? "";
    if (email.includes("@")) {
      const { sendEmail, quotaHtml } = await import("./email");
      await sendEmail({
        to: email,
        subject: `AintOnlyAI quota ${type === "quota.warning" ? "warning" : "exhausted"}`,
        html: quotaHtml({
          kind: type === "quota.warning" ? "warning (80% used)" : "exhausted",
          limit,
          remaining,
          plan: (row as any)?.tier ?? "developer",
        }),
        text: `AintOnlyAI quota ${type}: ${remaining}/${limit} remaining. Upgrade: https://aintonlyai.world/pricing`,
        tags: { kind: type },
      }).catch(() => {});
    }
  } catch {
    // quota email never breaks auth
  }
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

export function agentAuth(...minPerms: (AgentPerm | { cost?: number })[]) {
  const last = minPerms[minPerms.length - 1];
  const opts = (typeof last === "object" && last !== null ? minPerms.pop() : {}) as { cost?: number };
  const cost = Math.max(1, Math.floor(opts.cost ?? 1));
  return createMiddleware(async (c: Context, next) => {
    // x402-settled requests bypass key auth (payment IS the credential) but
    // still meter usage under the x402 pseudo-key.
    if (c.get("x402Paid" as never)) {
      void recordUsage("x402", new URL(c.req.url).pathname, cost).catch(() => {});
      const { runWithAccounting } = await import("./llm");
      await runWithAccounting(
        { keyId: null, endpoint: `${new URL(c.req.url).pathname}:x402` },
        () => next(),
      );
      return;
    }
    const ctx = await resolveKey(c);
    if (!ctx) {
      void logAuthFailure(c, 401, "unauthorized").catch(() => {});
      return c.json({ error: "unauthorized" }, 401);
    }
    const effective = new Set<AgentPerm>(ctx.permissions);
    for (const p of ctx.permissions) {
      for (const q of IMPLIED[p] ?? []) effective.add(q);
    }
    const ok = effective.has("admin") || minPerms.some((p) => typeof p === "string" && effective.has(p as AgentPerm));
    if (!ok) {
      void logAuthFailure(c, 403, "insufficient key permissions", ctx.keyId).catch(() => {});
      return c.json({ error: "forbidden: insufficient key permissions" }, 403);
    }
    if (!ctx.permissions.includes("admin")) {
      const [row] = await db
        .select({ rateLimit: apiKeys.rateLimit, tier: apiKeys.tier })
        .from(apiKeys)
        .where(eq(apiKeys.id, ctx.keyId))
        .limit(1);
      // Tier default budget unless the key carries a custom override
      // (Enterprise lever). NULL rateLimit also falls back to the tier.
      const tierBudget = TIER_BUDGETS[(row as any)?.tier ?? "developer"] ?? TIER_BUDGETS.developer;
      const limit = (row as any)?.rateLimit ?? tierBudget;
      const bucket = await checkRateLimit(ctx.keyId, limit, cost);
      c.header("RateLimit-Limit", String(limit));
      c.header("RateLimit-Remaining", String(bucket.remaining));
      c.header("RateLimit-Reset", String(Math.floor(bucket.resetAt.getTime() / 1000)));
      if (!bucket.allowed) {
        void logAuthFailure(c, 429, "hourly budget exhausted", ctx.keyId).catch(() => {});
        c.header("Retry-After", String(bucket.retryAfterSec));
        void emitQuota("quota.exhausted", ctx.keyId, limit, 0).catch(() => {});
        return c.json(
          { error: "rate_limited: hourly budget exhausted", upgrade_url: "https://aintonlyai.world/pricing#rate-limits" },
          429,
        );
      }
      // Warning hook: fire once when crossing below 20% remaining.
      if (bucket.remaining / limit <= 0.2 && (bucket.remaining + cost) / limit > 0.2) {
        void emitQuota("quota.warning", ctx.keyId, limit, bucket.remaining).catch(() => {});
      }
      // Monthly LLM spend cap (§sustainability): rate budgets cap request
      // rate, this caps dollars. Platform keys (admin/publish) are exempt —
      // schedule burn is budgeted in docs/COSTS.md, not capped per key.
      const tier = (row as any)?.tier ?? "developer";
      if (!ctx.permissions.includes("publish")) {
        const { monthlySpendUsd, spendBreach, spendWarn } = await import("./costs");
        const { spendCapFor } = await import("@aintonlyai/shared");
        const cap = spendCapFor(tier);
        const spend = await monthlySpendUsd(ctx.keyId).catch(() => 0);
        if (spend >= cap) {
          void spendBreach(ctx.keyId, tier, spend, cap).catch(() => {});
          void logAuthFailure(c, 429, "spend cap exhausted", ctx.keyId).catch(() => {});
          return c.json(
            { error: "spend_cap_exceeded: monthly LLM budget exhausted", upgrade_url: "https://aintonlyai.world/pricing" },
            429,
          );
        }
        if (spend >= cap * 0.8) {
          void spendWarn(ctx.keyId, tier, spend, cap).catch(() => {});
        }
      }
      // Metering (§35): usage ledger + last-used stamp, both fire-and-forget.
      void recordUsage(ctx.keyId, new URL(c.req.url).pathname, cost).catch(() => {});
      void db
        .update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.id, ctx.keyId))
        .catch(() => {});
    }
    c.set("agentKey" as never, ctx as never);
    const { runWithAccounting } = await import("./llm");
    await runWithAccounting({ keyId: ctx.keyId, endpoint: new URL(c.req.url).pathname }, () => next());
  });
}
