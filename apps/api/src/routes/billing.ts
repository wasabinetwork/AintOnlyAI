import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { randomUUID } from "crypto";
import { eq, desc, sql } from "drizzle-orm";
import { db } from "../db";
import { apiKeys, subscriptions, payments, agentRuns } from "../db/schema";
import { agentAuth, type KeyContext } from "../lib/auth";
import { TIER_PLANS, TOKEN_TIERS, tokenTierFor, annualPrice } from "@aintonlyai/shared";

export const billingRouter = new Hono();

const SITE = () => (process.env.SITE_URL ?? "https://aintonlyai.world").replace(/\/$/, "");
const TOKEN_CONTRACT = () => process.env.TOKEN_CONTRACT ?? "";
const RPCS: Record<string, string> = {
  ethereum: process.env.RPC_ETHEREUM ?? process.env.RPC_URL ?? "",
  base: process.env.RPC_BASE ?? process.env.RPC_URL ?? "",
  // AintOnlyAI token lives on Robinhood chain — operator supplies RPC_ROBINHOOD.
  robinhood: process.env.RPC_ROBINHOOD ?? "",
};

async function rpc(chain: string, method: string, params: unknown[]): Promise<any> {
  const url = RPCS[chain] ?? "";
  if (!url) throw new Error(`no RPC for chain ${chain} — set ${chain === "robinhood" ? "RPC_ROBINHOOD" : "RPC_" + chain.toUpperCase()} (Robinhood chainId 4663)`);
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC ${res.status} on ${chain} — check RPC URL and chainId 4663`);
  const d: any = await res.json();
  if (d.error) throw new Error(d.error.message ?? `RPC error on ${chain}`);
  return d.result;
}

const ERC20_BALANCE_OF = "0x70a08231";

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

// In-memory nonce store for wallet verification (single instance; 10m TTL).
// Production has one Coolify container, so this is safe without Redis.
const holderNonces = new Map<string, { address: string; expiresAt: number }>();

function buildHolderMessage(address: string, nonce: string): string {
  const issuedAt = new Date().toISOString();
  return `AintOnlyAI Holder Verification\n\nWallet: ${address.toLowerCase()}\nNonce: ${nonce}\nIssued At: ${issuedAt}\nDomain: aintonlyai.world\n\nSign this message to prove you own this wallet and verify your token tier discount. No gas required.`;
}

function parseIssuedAt(message: string): number | null {
  const m = message.match(/Issued At:\s*(.+)/);
  if (!m) return null;
  const t = Date.parse(m[1].trim());
  return Number.isNaN(t) ? null : t;
}

// GET /billing/nonce?address=0x… — issue a fresh message to sign.
billingRouter.get("/nonce", (c) => {
  const address = c.req.query("address") ?? "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return c.json({ error: "address required (0x… wallet, not contract)" }, 400);
  const nonce = randomUUID();
  const message = buildHolderMessage(address, nonce);
  holderNonces.set(nonce, { address: address.toLowerCase(), expiresAt: Date.now() + 10 * 60 * 1000 });
  // Prune expired nonces (opportunistic, keeps map bounded).
  for (const [k, v] of holderNonces) if (v.expiresAt < Date.now()) holderNonces.delete(k);
  return c.json({ address: address.toLowerCase(), nonce, message, expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString() });
});

// POST /billing/verify — prove wallet ownership + holder tier (live preview).
billingRouter.post(
  "/verify",
  zValidator(
    "json",
    z.object({
      address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      message: z.string().min(10).max(1000),
      signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
    }),
  ),
  async (c) => {
    const { address, message, signature } = c.req.valid("json");
    // Nonce + Issued At checks (replay + staleness).
    const nonceMatch = message.match(/Nonce:\s*([0-9a-fA-F-]{36})/);
    const nonce = nonceMatch?.[1];
    if (!nonce || !holderNonces.has(nonce)) return c.json({ error: "invalid or expired nonce — request a fresh one via GET /billing/nonce" }, 400);
    const entry = holderNonces.get(nonce)!;
    if (entry.address !== address.toLowerCase()) return c.json({ error: "nonce does not match address" }, 400);
    if (entry.expiresAt < Date.now()) {
      holderNonces.delete(nonce);
      return c.json({ error: "nonce expired" }, 400);
    }
    const issuedAt = parseIssuedAt(message);
    if (issuedAt == null || Math.abs(Date.now() - issuedAt) > 10 * 60 * 1000) return c.json({ error: "message expired — sign a fresh nonce" }, 400);
    if (!message.includes(address.toLowerCase())) return c.json({ error: "message does not contain wallet address" }, 400);
    // Cryptographic proof: signature must be from the claimed address.
    try {
      const { verifyMessage } = await import("viem");
      const valid = await verifyMessage({ address: address as `0x${string}`, message, signature: signature as `0x${string}` });
      if (!valid) return c.json({ error: "signature verification failed" }, 400);
    } catch (e) {
      return c.json({ error: "signature verification failed", detail: String(e).slice(0, 120) }, 400);
    }
    holderNonces.delete(nonce); // one-time use
    const result = await tokenTierForAddress(address);
    return c.json({ ...result, verified: true, message });
  },
);

// GET /billing/plans — public price list + rails + token perks.
billingRouter.get("/plans", (c) => {
  return c.json({
    plans: TIER_PLANS,
    token_tiers: TOKEN_TIERS,
    token_contract: TOKEN_CONTRACT() || null,
    rails: ["stripe", "paypal", "x402"],
    x402: {
      networks: ["base", "base-sepolia"],
      asset: "USDC",
      priced_calls: { "/agents/ask": 0.1, "/agents/forecast": 0.2 },
      note: "No account needed: call returns 402 with requirements, pay with any x402 wallet, retry with the payment header.",
    },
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
  cycle: "monthly" | "annual";
  keyId?: string | null;
  email?: string | null;
}): Promise<{ key_id: string | null }> {
  let keyId = opts.keyId ?? null;
  let freshPlaintext: string | null = null;
  if (!keyId && opts.email) {
    // New customer: issue a key, then upgrade it below. Plaintext goes out
    // exactly once, by email — never re-rendered afterwards.
    const { hashKey } = await import("../lib/auth");
    const { randomBytes } = await import("crypto");
    const key = `ak_${randomBytes(24).toString("hex")}`;
    freshPlaintext = key;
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
    const periodEnd = new Date();
    periodEnd.setFullYear(periodEnd.getFullYear() + (opts.cycle === "annual" ? 1 : 0));
    if (opts.cycle !== "annual") periodEnd.setMonth(periodEnd.getMonth() + 1);
    await db.insert(subscriptions).values({
      keyId,
      provider: `${opts.provider}:${opts.cycle}`,
      providerRef: opts.providerRef,
      plan: opts.plan,
      status: "active",
      currentPeriodEnd: periodEnd,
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
    metrics: { provider: opts.provider, plan: opts.plan, cycle: opts.cycle, key_id: keyId, amount_usd: opts.amountUsd },
  });
  // Receipt email (best-effort, never blocks fulfillment).
  if (opts.email && opts.email.includes("@")) {
    const { sendEmail, receiptHtml } = await import("../lib/email");
    void sendEmail({
      to: opts.email,
      subject: `AintOnlyAI ${opts.plan} (${opts.cycle}) — receipt`,
      html: receiptHtml({
        plan: opts.plan,
        amount: opts.amountUsd != null ? String(opts.amountUsd) : "0",
        currency: opts.currency ?? "USD",
      }),
      text: `AintOnlyAI ${opts.plan} active. Charged ${opts.amountUsd ?? 0} ${opts.currency ?? "USD"}.`,
      tags: { kind: "receipt", plan: opts.plan },
    }).catch(() => {});
    // New-customer key delivery: exactly once, by email only.
    if (freshPlaintext) {
      const { sendEmail: send2, keyDeliveryHtml } = await import("../lib/email");
      void send2({
        to: opts.email,
        subject: "Your AintOnlyAI API key",
        html: keyDeliveryHtml({ key: freshPlaintext, tier: opts.plan, agentId: keyId ?? "" }),
        text: `Your AintOnlyAI API key (${opts.plan}): ${freshPlaintext} — store it now, shown once.`,
        tags: { kind: "key-delivery" },
      }).catch(() => {});
    }
  }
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
      cycle: z.enum(["monthly", "annual"]).optional().default("monthly"),
      key_id: z.string().optional(),
      email: z.string().email().optional(),
      token_address: z.string().optional(),
      token_message: z.string().optional(),
      token_signature: z.string().optional(),
    }),
  ),
  async (c) => {
    const body = c.req.valid("json");
    const plan = TIER_PLANS.find((p) => p.plan === body.plan && p.priceUsd > 0);
    if (!plan) return c.json({ error: "unknown or free plan" }, 400);
    const cycle = body.cycle ?? "monthly";
    let discount = 0;
    if (body.token_address) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(body.token_address)) return c.json({ error: "token_address must be a wallet 0x… address" }, 400);
      // Gated: holder discount requires cryptographic proof of wallet ownership.
      // Prevents pasting any whale address or the token contract itself.
      if (!body.token_message || !body.token_signature) {
        return c.json({ error: "wallet signature required for holder discount — connect wallet and sign to verify" }, 400);
      }
      const issuedAt = parseIssuedAt(body.token_message);
      if (issuedAt == null || Math.abs(Date.now() - issuedAt) > 10 * 60 * 1000) {
        return c.json({ error: "holder message expired — sign a fresh nonce via GET /billing/nonce" }, 400);
      }
      if (!body.token_message.toLowerCase().includes(body.token_address.toLowerCase())) {
        return c.json({ error: "holder message does not match wallet" }, 400);
      }
      try {
        const { verifyMessage } = await import("viem");
        const valid = await verifyMessage({
          address: body.token_address as `0x${string}`,
          message: body.token_message,
          signature: body.token_signature as `0x${string}`,
        });
        if (!valid) return c.json({ error: "holder signature verification failed" }, 400);
      } catch (e) {
        return c.json({ error: "holder signature verification failed", detail: String(e).slice(0, 120) }, 400);
      }
      discount = (await tokenTierForAddress(body.token_address)).discountPct;
    }
    const base = cycle === "annual" ? annualPrice(plan) : plan.priceUsd;
    const amount = Math.round(base * (1 - discount / 100) * 100) / 100;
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
        "line_items[0][price_data][recurring][interval]": cycle === "annual" ? "year" : "month",
        "line_items[0][price_data][product_data][name]": `AintOnlyAI ${plan.name} (${cycle})`,
        "line_items[0][quantity]": "1",
        "metadata[plan]": plan.plan,
        "metadata[cycle]": cycle,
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
            description: `AintOnlyAI ${plan.name} (${cycle})`,
            custom_id: JSON.stringify({ plan: plan.plan, cycle, key_id: body.key_id ?? "", email: body.email ?? "", token_discount: discount }),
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
        cycle: s.metadata?.cycle === "annual" ? "annual" : "monthly",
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
  const KNOWN = ["CHECKOUT.ORDER.APPROVED", "CHECKOUT.ORDER.COMPLETED", "PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED"];
  if (!KNOWN.includes(event.event_type)) {
    return c.json({ received: true, ignored: event.event_type });
  }
  const tok = await fetch(`${api}/v1/oauth2/token`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${cid}:${csec}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  if (!tok.ok) return c.json({ error: "paypal auth failed" }, 502);
  const { access_token } = (await tok.json()) as any;
  // Capture events carry the capture id as resource.id — resolve the order
  // id from every known location before looking up.
  const r = event.resource ?? {};
  const orderId =
    (event.event_type ?? "").startsWith("PAYMENT.")
      ? (r.supplementary_data?.related_ids?.order_id ?? r.custom_id ?? "")
      : (r.id ?? "");
  if (!orderId) return c.json({ received: true, ignored: "no order id in event" });
  const lookup = await fetch(`${api}/v2/checkout/orders/${orderId}`, {
    headers: { authorization: `Bearer ${access_token}` },
  });
  if (!lookup.ok) return c.json({ error: "order not found", order_id: orderId }, 400);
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
    cycle: meta.cycle === "annual" ? "annual" : "monthly",
    keyId: meta.key_id || null,
    email: meta.email || null,
  });
  return c.json({ received: true });
});

// ---- Crypto via x402 (replaces the manual quote/confirm flow) ----
// Metered endpoints (ask, forecast, …) return HTTP 402 with payment
// requirements; any x402 wallet pays USDC and retries with X-PAYMENT.
// Verified + settled through the facilitator, recorded as provider "x402".
// See lib/x402.ts. Plan subscriptions stay on Stripe/PayPal.

// Token-holder tier lookup (discounts + perks) — unverified preview only.
// Checkout still requires a signed message; this endpoint is for display.
billingRouter.get("/token-tier", async (c) => {
  const address = c.req.query("address") ?? "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return c.json({ error: "address required (0x… wallet, not contract)" }, 400);
  return c.json({ ...(await tokenTierForAddress(address)), tiers: TOKEN_TIERS, verified: false, note: "preview only — sign with your wallet to apply at checkout" });
});

// Billing status for a key holder (own key) or admin.
billingRouter.get("/status", agentAuth("read"), async (c) => {
  const ctx = c.get("agentKey" as never) as KeyContext | undefined;
  const keyId = c.req.query("key_id") ?? ctx?.keyId;
  if (!keyId) return c.json({ error: "missing key" }, 400);
  if (!/^[0-9a-fA-F-]{36}$/.test(keyId)) return c.json({ error: "invalid key_id" }, 400);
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
