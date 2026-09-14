import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { db } from "../db";
import { payments } from "../db/schema";
import { tokenTierForAddress } from "../routes/billing";
import { getApiKey } from "./auth";

// x402 crypto rail (§monetization): HTTP 402 micropayments replacing the
// manual quote/confirm flow. Paid routes accept EITHER a budgeted API key
// (existing auth) OR a valid X-PAYMENT header verified + settled through a
// facilitator. No accounts, no sessions — ideal for agent callers.
//
// Config (all env, no hardcoded money):
//   X402_NETWORK=base|base-sepolia, X402_PAY_TO=0x… (treasury),
//   X402_USDC_{BASE,BASE_SEPOLIA}=0x… (asset contracts),
//   X402_FACILITATOR_URL (default: protocol default facilitator).
// Unconfigured → key-only behavior (today's default), never open.

function cfg() {
  const network = (process.env.X402_NETWORK ?? "base-sepolia") as "base" | "base-sepolia";
  const payTo = process.env.X402_PAY_TO ?? "";
  const asset =
    (network === "base" ? process.env.X402_USDC_BASE : process.env.X402_USDC_BASE_SEPOLIA) ?? "";
  const facilitatorUrl = process.env.X402_FACILITATOR_URL ?? "";
  return { network, payTo, asset, facilitatorUrl };
}

export function x402Enabled(): boolean {
  const c = cfg();
  return Boolean(c.payTo && c.asset);
}

function toAtomicUsd(amountUsd: number): string {
  return String(Math.round(amountUsd * 1_000_000));
}

export function buildRequirements(amountUsd: number, resource: string, description: string) {
  const c = cfg();
  return {
    scheme: "exact" as const,
    network: c.network,
    maxAmountRequired: toAtomicUsd(amountUsd),
    resource,
    description,
    mimeType: "application/json",
    payTo: c.payTo,
    maxTimeoutSeconds: 300,
    asset: c.asset,
  };
}

// Facilitator REST (x402 protocol): POST {x402Version, scheme, network,
// payload, paymentRequirements} to /verify then /settle. No SDK signer
// needed server-side — the facilitator holds no keys for verification.
async function facilitatorCall(path: "verify" | "settle", body: unknown): Promise<any> {
  const { facilitatorUrl } = cfg();
  if (!facilitatorUrl) throw new Error("X402_FACILITATOR_URL unconfigured");
  const res = await fetch(`${facilitatorUrl.replace(/\/$/, "")}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`facilitator ${path} ${res.status}`);
  return res.json();
}

// Amount with optional token-holder discount (query ?token_address= or
// JSON body field — verified on-chain, never trusted from the client).
export async function pricedAmount(baseUsd: number, c: Context): Promise<{ amount: number; discountPct: number }> {
  let addr = c.req.query("token_address") ?? "";
  if (!addr && c.req.method === "POST") {
    try {
      const body = await c.req.json().catch(() => ({}));
      addr = (body as any)?.token_address ?? "";
    } catch {
      addr = "";
    }
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return { amount: baseUsd, discountPct: 0 };
  const t = await tokenTierForAddress(addr);
  const price = Math.round(baseUsd * (1 - t.discountPct / 100) * 100) / 100;
  return { amount: price, discountPct: t.discountPct };
}

// Gate: budgeted key OR verified x402 payment, else 402 with requirements.
export function x402Gate(baseUsd: number, description: string) {
  return createMiddleware(async (c: Context, next) => {
    // Path 1: existing key auth (budgets + cost weighting apply in agentAuth
    // downstream — this gate only decides key-vs-payment-vs-402).
    if (getApiKey(c)) {
      await next();
      return;
    }
    if (!x402Enabled()) {
      return c.json({ error: "unauthorized: API key required (x402 not configured)" }, 401);
    }
    const { amount } = await pricedAmount(baseUsd, c);
    const resource = new URL(c.req.url).pathname;
    const requirements = buildRequirements(amount, resource, description);
    const raw = c.req.header("x-payment") ?? c.req.header("X-PAYMENT") ?? "";
    if (!raw) {
      return c.json(
        { x402Version: 1, error: "payment required", accepts: [requirements] },
        402,
      );
    }
    let decoded: any;
    try {
      decoded = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    } catch {
      return c.json({ x402Version: 1, error: "invalid payment payload", accepts: [requirements] }, 402);
    }
    try {
      const base = {
        x402Version: 1,
        scheme: "exact",
        network: cfg().network,
        payload: decoded,
        paymentRequirements: requirements,
      };
      const vres: any = await facilitatorCall("verify", base);
      if (!vres?.isValid) {
        return c.json(
          { x402Version: 1, error: vres?.invalidReason ?? "verification failed", accepts: [requirements] },
          402,
        );
      }
      const sres: any = await facilitatorCall("settle", base);
      if (!sres?.success) {
        return c.json(
          { x402Version: 1, error: sres?.errorReason ?? "settlement failed", accepts: [requirements] },
          402,
        );
      }
      await db.insert(payments).values({
        provider: "x402",
        providerRef: sres.transaction ?? null,
        amountUsd: String(amount),
        currency: `USDC:${cfg().network}`,
        tokenDiscountPct: 0,
        keyId: null,
        plan: null,
        status: "completed",
      });
      // Handshake: downstream agentAuth treats x402-settled requests as paid
      // (skips key auth, still records usage under the x402 pseudo-key).
      c.set("x402Paid" as never, { amount, tx: sres.transaction ?? null } as never);
      await next();
    } catch (err) {
      return c.json(
        { x402Version: 1, error: `facilitator error: ${String(err).slice(0, 160)}`, accepts: [requirements] },
        402,
      );
    }
  });
}


