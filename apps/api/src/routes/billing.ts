import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { randomUUID } from "crypto";
import { eq, desc, sql } from "drizzle-orm";
import { db } from "../db";
import { apiKeys, subscriptions, payments, agentRuns } from "../db/schema";
import { agentAuth, type KeyContext } from "../lib/auth";
import { TIER_PLANS, TOKEN_TIERS, tokenTierFor, discountedPrice } from "@aintonlyai/shared";

export const billingRouter = new Hono();

const SITE = () => (process.env.SITE_URL ?? "https://aintonlyai.world").replace(/\/$/, "");
const TOKEN_CONTRACT = () => process.env.TOKEN_CONTRACT ?? "";
const TREASURY: Record<string, string> = {
  ethereum: process.env.TREASURY_ETHEREUM ?? "",
  base: process.env.TREASURY_BASE ?? "",
};
const RPCS: Record<string, string> = {
  ethereum: process.env.RPC_ETHEREUM ?? process.env.RPC_URL ?? "",
  base: process.env.RPC_BASE ?? process.env.RPC_URL ?? "",
};

async function rpc(chain: string, method: string, params: unknown[]): Promise<any> {
  const url = RPCS[chain] ?? "";
  if (!url) throw new Error(`no RPC for chain ${chain}`);
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC ${res.status}`);
  const d: any = await res.json();
  if (d.error) throw new Error(d.error.message ?? "RPC error");
  return d.result;
}

const ERC20_BALANCE_OF = "0x70a08231";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function padAddress(addr: string): string {
  return "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

export async function tokenBalanceOf(address: string): Promise<number | null> {
  // Reads the AintOnlyAI token balance (assumes 18 decimals) via eth_call.
  // Chain-agnostic: tries configured RPCs in order.
  if (!TOKEN_CONTRACT()) return null;
  const data = ERC20_BALANCE_OF + padAddress(address).slice(2);
  for (const chain of Object.keys(RPCS)) {
    if (!RPCS[chain]) continue;
    try {
      const hex = await rpc(chain, "eth_call", [{ to: TOKEN_CONTRACT(), data }, "latest"]);
      const raw = BigInt(hex);
      return Number(raw / 10n ** 18n);
    } catch {
      continue;
    }
  }
  return null;
}

export async function tokenTierForAddress(address: string) {
  const balance = await tokenBalanceOf(address);
  if (balance == null) return { address, balance: null, tier: null, discountPct: 0 };
  const tier = tokenTierFor(balance);
  return { address, balance, tier, discountPct: tier?.discountPct ?? 0 };
}

// GET /billing/plans — public price list + rails + token perks.
billingRouter.get("/plans", (c) => {
  return c.json({
    plans: TIER_PLANS,
    token_tiers: TOKEN_TIERS,
    token_contract: TOKEN_CONTRACT() || null,
    rails: ["stripe", "paypal", "crypto"],
    crypto: { currencies: ["USDC", "USDT"], chains: ["ethereum", "base"] },
  });
});

// Shared fulfillment: plan → key tier, subscription row, payment row, audit.
async function fulfillPurchase(opts: {
  provider: string;
  providerRef: string;
  amountUsd: number | null;
  currency: string | null;
  tokenDiscountPct: number;
  plan: string;
  keyId?: string | null;
  email?: string | null;
}): Promise<{ key_id: string | null }> {
  let keyId = opts.keyId ?? null;
  if (!keyId && opts.email) {
    // New customer: issue a read key, then upgrade it below.
    const { hashKey } = await import("../lib/auth");
    const { randomBytes } = await import("crypto");
    const key = `ak_${randomBytes(24).toString("hex")}`;
    const [row] = await db
      .insert(apiKeys)
      .values({
        name: `purchase:${opts.email}`,
        agentId: `agent-purchase-${randomBytes(3).toString("hex")}`,
        keyHash: hashKey(key),
        permissions: ["read"],
        tier: opts.plan,
        rateLimit: null,
        ownerContact: opts.email,
      })
      .returning({ id: apiKeys.id });
    keyId = row.id;
    // NOTE: plaintext key delivery happens via the provider receipt email
    // flow (operator sends it); the API never re-renders secrets.
  }
  if (keyId) {
    await db.update(apiKeys).set({ tier: opts.plan, rateLimit: null }).where(eq(apiKeys.id, keyId));
    await db.insert(subscriptions).values({
      keyId,
      provider: opts.provider,
      providerRef: opts.providerRef,
      plan: opts.plan,
      status: "active",
    });
    await db.insert(payments).values({
      provider: opts.provider,
      providerRef: opts.providerRef,
      amountUsd: opts.amountUsd != null ? String(opts.amountUsd) : null,
      currency: opts.currency,
      tokenDiscountPct: opts.tokenDiscountPct,
      keyId,
      plan: opts.plan,
      status: "completed",
    });
  }
  await db.insert(agentRuns).values({
    id: randomUUID(),
    agentId: "billing",
    type: "purchase_fulfilled",
    status: "finished",
    metrics: { provider: opts.provider, plan: opts.plan, key_id: keyId, amount_usd: opts.amountUsd },
  });
  return { key_id: keyId };
}

// ---- Stripe (REST, no SDK): Checkout Sessions with inline price_data ----
billingRouter.post(
  "/checkout",
  zValidator(
    "json",
    z.object({
      plan: z.string().min(1),
      provider: z.enum(["stripe", "paypal"]),
      key_id: z.string().optional(),
      email: z.string().email().optional(),
      token_address: z.string().optional(),
    }),
  ),
  async (c) => {
    const body = c.req.valid("json");
    const plan = TIER_PLANS.find((p) => p.plan === body.plan && p.priceUsd > 0);
    if (!plan) return c.json({ error: "unknown or free plan" }, 400);
    let discount = 0;
    if (body.token_address) {
      discount = (await tokenTierForAddress(body.token_address)).discountPct;
    }
    const amount = discountedPrice(plan, discount);
    if (body.provider === "stripe") {
      const secret = process.env.STRIPE_SECRET_KEY;
      if (!secret) return c.json({ error: "stripe unconfigured" }, 501);
      const params = new URLSearchParams({
        "payment_method_types[0]": "card",
        mode: "subscription",
        success_url: `${SITE()}/pricing/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${SITE()}/pricing`,
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": String(Math.round(amount * 100)),
        "line_items[0][price_data][recurring][interval]": "month",
        "line_items[0][price_data][product_data][name]": `AintOnlyAI ${plan.name}`,
        "line_items[0][quantity]": "1",
        "metadata[plan]": plan.plan,
        "metadata[key_id]": body.key_id ?? "",
        "metadata[email]": body.email ?? "",
        "metadata[token_discount]": String(discount),
      });
      const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      });
      if (!res.ok) return c.json({ error: "stripe failed", detail: await res.text() }, 502);
      const sess: any = await res.json();
      return c.json({ provider: "stripe", url: sess.url, session_id: sess.id, amount_usd: amount, discount_pct: discount }, 201);
    }
    // PayPal: OAuth + order create, payer approves, capture webhook fulfills.
    const cid = process.env.PAYPAL_CLIENT_ID;
    const csec = process.env.PAYPAL_SECRET;
    if (!cid || !csec) return c.json({ error: "paypal unconfigured" }, 501);
    const api = process.env.PAYPAL_API ?? "https://api-m.paypal.com";
    const tok = await fetch(`${api}/v1/oauth2/token`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${cid}:${csec}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
    });
    if (!tok.ok) return c.json({ error: "paypal auth failed" }, 502);
    const { access_token } = (await tok.json()) as any;
    const order = await fetch(`${api}/v2/checkout/orders`, {
      method: "POST",
      headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [
          {
            amount: { currency_code: "USD", value: amount.toFixed(2) },
            description: `AintOnlyAI ${plan.name} (monthly)`,
            custom_id: JSON.stringify({ plan: plan.plan, key_id: body.key_id ?? "", email: body.email ?? "", token_discount: discount }),
          },
        ],
        application_context: { return_url: `${SITE()}/pricing/success`, cancel_url: `${SITE()}/pricing` },
      }),
    });
    if (!order.ok) return c.json({ error: "paypal order failed" }, 502);
    const o: any = await order.json();
    const approve = (o.links ?? []).find((l: any) => l.rel === "approve")?.href ?? null;
    return c.json({ provider: "paypal", url: approve, order_id: o.id, amount_usd: amount, discount_pct: discount }, 201);
  },
);

// Stripe webhook: signature-verified checkout completion → fulfill.
billingRouter.post("/webhook/stripe", async (c) => {
  const secret = process.env.STRIPE_SECRET_KEY;
  const whsec = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !whsec) return c.json({ error: "stripe unconfigured" }, 501);
  const raw = await c.req.text();
  const sig = c.req.header("stripe-signature") ?? "";
  const parts = Object.fromEntries(sig.split(",").map((p) => p.split("=", 2) as [string, string]));
  if (!parts.t || !parts.v1) return c.json({ error: "bad signature" }, 400);
  const { createHmac, timingSafeEqual } = await import("crypto");
  const expected = createHmac("sha256", whsec).update(`${parts.t}.${raw}`).digest("hex");
  const a = Buffer.from(parts.v1);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return c.json({ error: "bad signature" }, 400);
  let event: any;
  try {
    event = JSON.parse(raw);
  } catch {
    return c.json({ error: "bad json" }, 400);
  }
  if (event.type === "checkout.session.completed") {
    const s = event.data?.object ?? {};
    const plan = s.metadata?.plan ?? "";
    if (TIER_PLANS.some((p) => p.plan === plan)) {
      await fulfillPurchase({
        provider: "stripe",
        providerRef: s.id ?? "",
        amountUsd: (s.amount_total ?? 0) / 100,
        currency: (s.currency ?? "usd").toUpperCase(),
        tokenDiscountPct: Number(s.metadata?.token_discount ?? 0),
        plan,
        keyId: s.metadata?.key_id || null,
        email: s.metadata?.email || s.customer_details?.email || null,
      });
    }
  }
  return c.json({ received: true });
});

// PayPal webhook: verify via API event lookup, capture → fulfill.
billingRouter.post("/webhook/paypal", async (c) => {
  const cid = process.env.PAYPAL_CLIENT_ID;
  const csec = process.env.PAYPAL_SECRET;
  if (!cid || !csec) return c.json({ error: "paypal unconfigured" }, 501);
  const api = process.env.PAYPAL_API ?? "https://api-m.paypal.com";
  let event: any;
  try {
    event = await c.req.json();
  } catch {
    return c.json({ error: "bad json" }, 400);
  }
  if (event.event_type !== "CHECKOUT.ORDER.APPROVED" && event.event_type !== "PAYMENT.CAPTURE.COMPLETED") {
    return c.json({ received: true, ignored: event.event_type });
  }
  const tok = await fetch(`${api}/v1/oauth2/token`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${cid}:${csec}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  if (!tok.ok) return c.json({ error: "paypal auth failed" }, 502);
  const { access_token } = (await tok.json()) as any;
  const orderId = event.resource?.id ?? event.resource?.supplementary_data?.related_ids?.order_id ?? "";
  const lookup = await fetch(`${api}/v2/checkout/orders/${orderId}`, {
    headers: { authorization: `Bearer ${access_token}` },
  });
  if (!lookup.ok) return c.json({ error: "order not found" }, 400);
  const o: any = await lookup.json();
  if (o.status !== "APPROVED" && o.status !== "COMPLETED") return c.json({ received: true, pending: o.status });
  let meta: any = {};
  try {
    meta = JSON.parse(o.purchase_units?.[0]?.custom_id ?? "{}");
  } catch {
    meta = {};
  }
  if (!TIER_PLANS.some((p) => p.plan === meta.plan)) return c.json({ received: true, ignored: "unknown plan" });
  // Capture now (single charge for the first month).
  await fetch(`${api}/v2/checkout/orders/${orderId}/capture`, {
    method: "POST",
    headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" },
    body: "{}",
  }).catch(() => {});
  const amt = o.purchase_units?.[0]?.amount;
  await fulfillPurchase({
    provider: "paypal",
    providerRef: orderId,
    amountUsd: Number(amt?.value ?? 0),
    currency: amt?.currency_code ?? "USD",
    tokenDiscountPct: Number(meta.token_discount ?? 0),
    plan: meta.plan,
    keyId: meta.key_id || null,
    email: meta.email || null,
  });
  return c.json({ received: true });
});

// ---- Crypto (USDC/USDT on Ethereum + Base; token perks) ----
const STABLES: Record<string, { decimals: number }> = {
  USDC: { decimals: 6 },
  USDT: { decimals: 6 },
};

billingRouter.post(
  "/crypto/quote",
  zValidator(
    "json",
    z.object({
      plan: z.string().min(1),
      currency: z.enum(["USDC", "USDT"]),
      chain: z.enum(["ethereum", "base"]),
      key_id: z.string().optional(),
      token_address: z.string().optional(),
    }),
  ),
  async (c) => {
    const body = c.req.valid("json");
    const plan = TIER_PLANS.find((p) => p.plan === body.plan && p.priceUsd > 0);
    if (!plan) return c.json({ error: "unknown or free plan" }, 400);
    const treasury = TREASURY[body.chain] ?? "";
    if (!treasury) return c.json({ error: `treasury unconfigured for ${body.chain}` }, 501);
    let discount = 0;
    if (body.token_address) {
      discount = (await tokenTierForAddress(body.token_address)).discountPct;
    }
    const amount = discountedPrice(plan, discount);
    const [pay] = await db
      .insert(payments)
      .values({
        provider: "crypto",
        currency: `${body.currency}:${body.chain}`,
        amountUsd: String(amount),
        tokenDiscountPct: discount,
        keyId: body.key_id ?? null,
        plan: plan.plan,
        status: "pending",
      })
      .returning({ id: payments.id });
    return c.json(
      {
        payment_id: pay.id,
        provider: "crypto",
        currency: body.currency,
        chain: body.chain,
        amount_usd: amount,
        discount_pct: discount,
        treasury,
        expires_at: new Date(Date.now() + 30 * 60000).toISOString(),
        note: "Send exactly the quoted stablecoin amount to the treasury address, then POST /billing/crypto/confirm with the tx hash.",
      },
      201,
    );
  },
);

billingRouter.post(
  "/crypto/confirm",
  zValidator("json", z.object({ payment_id: z.string().min(1), tx_hash: z.string().min(1) })),
  async (c) => {
    const body = c.req.valid("json");
    const [pay] = await db.select().from(payments).where(eq(payments.id, body.payment_id)).limit(1);
    if (!pay || pay.status !== "pending") return c.json({ error: "payment not pending" }, 409);
    const [currency, chain] = String(pay.currency ?? ":").split(":");
    const treasury = (TREASURY[chain] ?? "").toLowerCase();
    const decimals = STABLES[currency]?.decimals ?? 6;
    let receipt: any;
    try {
      receipt = await rpc(chain, "eth_getTransactionReceipt", [body.tx_hash]);
    } catch (err) {
      return c.json({ error: "receipt lookup failed", detail: String(err) }, 502);
    }
    if (!receipt || receipt.status !== "0x1") return c.json({ error: "transaction failed or not found" }, 400);
    // Sum ERC-20 Transfer events paying the treasury (any stablecoin contract
    // — amount check is in USD terms via 6-decimal stables).
    let paid = 0n;
    for (const log of receipt.logs ?? []) {
      const topics: string[] = log.topics ?? [];
      if (topics[0]?.toLowerCase() !== TRANSFER_TOPIC) continue;
      if ((topics[2] ?? "").toLowerCase() !== padAddress(treasury)) continue;
      try {
        paid += BigInt(log.data);
      } catch {
        continue;
      }
    }
    const paidUsd = Number(paid) / 10 ** decimals;
    const due = Number(pay.amountUsd ?? 0);
    if (paidUsd + 1e-9 < due) {
      return c.json({ error: "insufficient payment", paid_usd: paidUsd, due_usd: due }, 402);
    }
    await db.update(payments).set({ status: "completed", providerRef: body.tx_hash }).where(eq(payments.id, pay.id));
    const r = await fulfillPurchase({
      provider: "crypto",
      providerRef: body.tx_hash,
      amountUsd: due,
      currency: pay.currency,
      tokenDiscountPct: pay.tokenDiscountPct ?? 0,
      plan: pay.plan ?? "",
      keyId: pay.keyId,
    });
    return c.json({ ok: true, ...r });
  },
);

// Token-holder tier lookup (discounts + perks).
billingRouter.get("/token-tier", async (c) => {
  const address = c.req.query("address") ?? "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return c.json({ error: "address required (0x…)" }, 400);
  return c.json({ ...(await tokenTierForAddress(address)), tiers: TOKEN_TIERS });
});

// Billing status for a key holder (own key) or admin.
billingRouter.get("/status", agentAuth("read"), async (c) => {
  const ctx = c.get("agentKey" as never) as KeyContext | undefined;
  const keyId = c.req.query("key_id") ?? ctx?.keyId;
  if (!keyId) return c.json({ error: "missing key" }, 400);
  const isAdmin = ctx?.permissions?.includes("admin") ?? false;
  if (!isAdmin && ctx?.keyId !== keyId) return c.json({ error: "forbidden: own key only" }, 403);
  const [key] = await db.select().from(apiKeys).where(eq(apiKeys.id, keyId)).limit(1);
  if (!key) return c.json({ error: "not found" }, 404);
  const subs = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.keyId, keyId))
    .orderBy(desc(subscriptions.createdAt))
    .limit(10);
  const usage = await db.execute(sql`
    SELECT COALESCE(SUM(requests),0)::int AS requests, COALESCE(SUM(cost_sum),0)::int AS cost
    FROM api_usage WHERE key_id = ${keyId} AND window_start > NOW() - INTERVAL '30 days'`);
  const u = ((usage as any).rows ?? usage)[0] ?? {};
  return c.json({
    key_id: keyId,
    tier: (key as any).tier ?? "developer",
    rate_limit: (key as any).rateLimit ?? null,
    subscriptions: subs,
    usage_30d: { requests: Number(u.requests ?? 0), cost: Number(u.cost ?? 0) },
  });
});
