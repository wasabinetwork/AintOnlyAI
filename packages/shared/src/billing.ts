// Product plans (§monetization). Prices USD; overage in credits.
// Keyless public traffic stays throttled-but-open (600 req/h per IP); every
// paid tier is keyed. Stripe/PayPal price IDs + treasury addresses come from
// env; code never hardcodes money movement details.
export interface PlanDef {
  plan: string;
  name: string;
  priceUsd: number;
  budget: number;
  blurb: string;
  features: string[];
  guarantee?: string;
}

export const ANNUAL_MONTHS_FREE = 2;

export function annualPrice(plan: PlanDef): number {
  return Math.round(plan.priceUsd * (12 - ANNUAL_MONTHS_FREE) * 100) / 100;
}

export const MONEY_BACK = "7-day money-back guarantee, no questions asked.";

export const TIER_PLANS: PlanDef[] = [
  {
    plan: "developer",
    name: "Developer",
    priceUsd: 9,
    budget: 1000,
    blurb: "Be known to the graph. Keyed access with identity.",
    features: [
      "API key + 1k req/h",
      "Usage history dashboard",
      "Saved analyses",
      "Higher burst headroom",
      "Community support",
    ],
  },
  {
    plan: "research",
    name: "Research",
    priceUsd: 29,
    budget: 10000,
    blurb: "For analysts reading the AI stack daily.",
    features: [
      "10k req/h",
      "Evidence breakdowns",
      "CSV export",
      "Saved analyses + watchlists",
      "Change alerts",
    ],
    guarantee: MONEY_BACK,
  },
  {
    plan: "agent",
    name: "Agent",
    priceUsd: 49,
    budget: 100000,
    blurb: "High-volume machine access for autonomous agents.",
    features: [
      "100k req/h",
      "NL reasoning + scenario outlooks",
      "Watchlists + alerts",
      "Webhooks + intelligence feeds",
      "Priority support",
    ],
    guarantee: MONEY_BACK,
  },
  {
    plan: "enterprise",
    name: "Enterprise",
    priceUsd: 199,
    budget: 1000000,
    blurb: "Private research environments + custom limits.",
    features: [
      "1M req/h + custom",
      "Private org scope",
      "Custom agents",
      "Audit export",
      "SLA + onboarding",
    ],
  },
];

// AintOnlyAI token-holder discount tiers (§monetization): holding the token
// reduces every price automatically. Thresholds in whole tokens.
export interface TokenTier {
  minHold: number;
  discountPct: number;
  label: string;
  perks: string[];
}

export const TOKEN_TIERS: TokenTier[] = [
  { minHold: 1000000, discountPct: 10, label: "Bronze", perks: ["10% off all plans"] },
  { minHold: 5000000, discountPct: 25, label: "Silver", perks: ["25% off", "Early feature access"] },
  { minHold: 25000000, discountPct: 50, label: "Gold", perks: ["50% off", "Higher burst limits", "Priority support"] },
];

export function tokenTierFor(balance: number): TokenTier | null {
  let best: TokenTier | null = null;
  for (const t of TOKEN_TIERS) {
    if (balance >= t.minHold && (!best || t.minHold > best.minHold)) best = t;
  }
  return best;
}

export function discountedPrice(plan: PlanDef, discountPct: number): number {
  return Math.round(plan.priceUsd * (1 - discountPct / 100) * 100) / 100;
}
