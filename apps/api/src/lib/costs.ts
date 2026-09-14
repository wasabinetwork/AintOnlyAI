import { sql } from "drizzle-orm";
import { randomUUID } from "crypto";
import { db } from "../db";
import { llmCosts, agentRuns } from "../db/schema";
import { TAVILY_FREE_MONTHLY, TAVILY_ALERT_FRAC } from "@aintonlyai/shared";

// Cost attribution + vendor guardrails (§sustainability). All writes are
// fire-and-forget: metering must never break requests.

export async function recordLlmCost(row: {
  keyId: string | null;
  endpoint: string;
  provider: string;
  model: string;
  role: string;
  inputTokens: number;
  outputTokens: number;
  usdMicros: number | null;
}): Promise<void> {
  try {
    await db.insert(llmCosts).values({
      keyId: row.keyId,
      endpoint: row.endpoint,
      provider: row.provider,
      model: row.model,
      role: row.role,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      usdMicros: row.usdMicros,
    });
  } catch {
    // llm_costs table missing (pre-migration) — skip silently
  }
}

/** Trailing-30d LLM spend for a key, in USD. */
export async function monthlySpendUsd(keyId: string): Promise<number> {
  try {
    const r = (await db.execute(sql`
      SELECT COALESCE(SUM(usd_micros),0)::bigint AS micros FROM llm_costs
      WHERE key_id = ${keyId} AND created_at > NOW() - INTERVAL '30 days'`)) as any;
    return Number((r.rows ?? r)[0]?.micros ?? 0) / 1_000_000;
  } catch {
    return 0;
  }
}

/** Platform-wide trailing-30d LLM spend (key_id NULL = schedules), in USD. */
export async function platformSpendUsd(): Promise<number> {
  try {
    const r = (await db.execute(sql`
      SELECT COALESCE(SUM(usd_micros),0)::bigint AS micros FROM llm_costs
      WHERE key_id IS NULL AND created_at > NOW() - INTERVAL '30 days'`)) as any;
    return Number((r.rows ?? r)[0]?.micros ?? 0) / 1_000_000;
  } catch {
    return 0;
  }
}

function monthBucket(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Increment the vendor credit counter; returns the month total. */
export async function recordVendorCredits(vendor: string, credits: number): Promise<number> {
  const month = monthBucket();
  try {
    const r = (await db.execute(sql`
      INSERT INTO vendor_usage (vendor, window_month, credits, calls)
      VALUES (${vendor}, ${month}, ${credits}, 1)
      ON CONFLICT (vendor, window_month)
      DO UPDATE SET credits = vendor_usage.credits + EXCLUDED.credits, calls = vendor_usage.calls + 1
      RETURNING credits`)) as any;
    const total = Number((r.rows ?? r)[0]?.credits ?? 0);
    await tavilyAlertCheck(vendor, total).catch(() => {});
    return total;
  } catch {
    return 0;
  }
}

export async function monthlyVendorCredits(vendor: string, month = monthBucket()): Promise<number> {
  try {
    const r = (await db.execute(sql`
      SELECT COALESCE(SUM(credits),0)::int AS c FROM vendor_usage
      WHERE vendor = ${vendor} AND window_month = ${month}`)) as any;
    return Number((r.rows ?? r)[0]?.c ?? 0);
  } catch {
    return 0;
  }
}

async function alreadyAlerted(kind: string, month: string): Promise<boolean> {
  try {
    const r = (await db.execute(sql`
      SELECT COUNT(*)::int AS n FROM agent_runs
      WHERE agent_id = 'cost-guard' AND type = ${kind}
      AND started_at > date_trunc('month', NOW())`)) as any;
    void month;
    return Number((r.rows ?? r)[0]?.n ?? 0) > 0;
  } catch {
    return true; // fail closed on alert state: don't spam
  }
}

async function auditAlert(kind: string, metrics: Record<string, unknown>): Promise<void> {
  try {
    await db.insert(agentRuns).values({
      id: randomUUID(),
      agentId: "cost-guard",
      type: kind,
      status: "finished",
      metrics,
    });
  } catch {
    // audit never breaks metering
  }
}

async function notifyOperator(subject: string, html: string, text: string, kind: string): Promise<void> {
  const to = process.env.NOTIFICATIONS_TO ?? "";
  if (to.includes("@")) {
    const { sendEmail } = await import("./email");
    await sendEmail({ to, subject, html, text, tags: { kind } }).catch(() => {});
  }
}

// Tavily free-tier tripwire: once per month, at 70% of the free allowance.
async function tavilyAlertCheck(vendor: string, total: number): Promise<void> {
  if (vendor !== "tavily") return;
  const threshold = Math.floor(TAVILY_FREE_MONTHLY * TAVILY_ALERT_FRAC);
  if (total < threshold) return;
  const month = monthBucket();
  if (await alreadyAlerted("vendor_alert", month)) return;
  await auditAlert("vendor_alert", { vendor, credits: total, threshold, month });
  await notifyOperator(
    `AintOnlyAI: Tavily free tier at ${total}/${TAVILY_FREE_MONTHLY} credits`,
    `<p>Tavily usage hit <b>${total}</b> of ${TAVILY_FREE_MONTHLY} free monthly credits. Paid plans start at $30/mo (4k credits). Consider trimming scheduled searches to basic depth.</p>`,
    `Tavily usage: ${total}/${TAVILY_FREE_MONTHLY} free credits used.`,
    "vendor-alert",
  );
}

/** Spend-cap breach audit + owner email (best-effort). */
export async function spendBreach(keyId: string, tier: string, spend: number, cap: number): Promise<void> {
  await auditAlert("spend_cap", { key_id: keyId, tier, spend_usd: spend, cap_usd: cap });
}

/** 80%-of-cap warning: owner email, throttled to once per key per day. */
export async function spendWarn(keyId: string, tier: string, spend: number, cap: number): Promise<void> {
  try {
    const r = (await db.execute(sql`
      SELECT COUNT(*)::int AS n FROM agent_runs
      WHERE agent_id = 'cost-guard' AND type = 'spend_warn'
      AND metrics->>'key_id' = ${keyId} AND started_at > NOW() - INTERVAL '1 day'`)) as any;
    if (Number((r.rows ?? r)[0]?.n ?? 0) > 0) return;
    await auditAlert("spend_warn", { key_id: keyId, tier, spend_usd: spend, cap_usd: cap });
    const k = (await db.execute(sql`
      SELECT owner_contact AS c FROM api_keys WHERE id = ${keyId} LIMIT 1`)) as any;
    const email = String((k.rows ?? k)[0]?.c ?? "");
    if (email.includes("@")) {
      const { sendEmail, spendHtml } = await import("./email");
      await sendEmail({
        to: email,
        subject: "AintOnlyAI LLM spend at 80% of monthly budget",
        html: spendHtml({ spend, cap, plan: tier }),
        text: `AintOnlyAI spend warning: $${spend.toFixed(2)} of $${cap} monthly LLM budget used. Upgrade: https://aintonlyai.world/pricing`,
        tags: { kind: "spend-warning" },
      }).catch(() => {});
    }
  } catch {
    // warning never breaks auth
  }
}
