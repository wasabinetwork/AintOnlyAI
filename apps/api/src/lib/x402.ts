import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { db } from "../db";
import { payments } from "../db/schema";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { getApiKey } from "./auth";

// x402 crypto rail (§monetization) via the OFFICIAL @x402/hono middleware:
// HTTP 402 micropayments (USDC, exact scheme) replacing the manual
// quote/confirm flow. Paid routes accept EITHER a budgeted API key (existing
// auth) OR an x402 payment — no accounts, ideal for agent callers.
//
// Config (all env, no hardcoded money):
//   X402_NETWORK=eip155:84532 (base-sepolia) | eip155:8453 (base)
//   X402_PAY_TO=0x… (treasury receiving wallet)
//   X402_FACILITATOR_URL (testnet default https://x402.org/facilitator;
//     mainnet: CDP or PayAI facilitator — never testnet URL on mainnet)
// Unconfigured (no payTo) → key-only behavior, never open.

// Env accepts human names (base-sepolia|base); the SDK speaks CAIP-2.
const CAIP: Record<string, `eip155:${string}`> = {
  "base-sepolia": "eip155:84532",
  base: "eip155:8453",
  "eip155:84532": "eip155:84532",
  "eip155:8453": "eip155:8453",
};
const NETWORK = CAIP[process.env.X402_NETWORK ?? "eip155:84532"] ?? "eip155:84532";
const PAY_TO = process.env.X402_PAY_TO ?? "";
const FACILITATOR_URL = process.env.X402_FACILITATOR_URL ?? "https://x402.org/facilitator";

export function x402Enabled(): boolean {
  return Boolean(PAY_TO);
}

export interface PaidRoute {
  method: string;
  path: string;
  price: string;
  description: string;
}

function buildMiddleware(routes: PaidRoute[]) {
  const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
  const server = new x402ResourceServer(facilitatorClient).register(NETWORK, new ExactEvmScheme());
  const config: Record<string, any> = {};
  for (const r of routes) {
    config[`${r.method} ${r.path}`] = {
      accepts: [{ scheme: "exact", price: r.price, network: NETWORK, payTo: PAY_TO }],
      description: r.description,
      mimeType: "application/json",
    };
  }
  // The resource server must sync supported kinds with the facilitator
  // before serving 402s ("call initialize()"). Lazy + cached; a failed sync
  // fails the request closed (401 key-required), never open.
  let init: Promise<unknown> | null = null;
  const middleware = paymentMiddleware(config, server, undefined, undefined, false);
  return {
    middleware,
    async ensureInit() {
      init ??= server.initialize().catch((e) => {
        init = null;
        throw e;
      });
      await init;
    },
  };
}

// Gate: budgeted key OR verified x402 payment, else the official middleware
// answers 402 with payment requirements. Records settled payments.
export function x402Gate(price: string, description: string, fullPath: string) {
  const { middleware: paywall, ensureInit } = buildMiddleware([
    { method: "POST", path: fullPath, price, description },
  ]);
  // Warm the facilitator sync in the background at boot; requests await it.
  void ensureInit().catch(() => {});
  return createMiddleware(async (c: Context, next) => {
    // Path 1: existing key auth (budgets + cost weighting apply downstream).
    if (getApiKey(c)) {
      await next();
      return;
    }
    if (!x402Enabled()) {
      return c.json({ error: "unauthorized: API key required (x402 not configured)" }, 401);
    }
    try {
      await ensureInit();
    } catch {
      return c.json({ error: "unauthorized: API key required (payment rail unavailable)" }, 401);
    }
    return paywall(c, async () => {
      // Payment settled by the middleware — record + handshake downstream.
      try {
        await db.insert(payments).values({
          provider: "x402",
          providerRef: null,
          amountUsd: price.replace(/^\$/, ""),
          currency: `USDC:${NETWORK}`,
          tokenDiscountPct: 0,
          keyId: null,
          plan: null,
          status: "completed",
        });
      } catch {
        // ledger must never break a paid call
      }
      c.set("x402Paid" as never, { price } as never);
      await next();
    });
  });
}
