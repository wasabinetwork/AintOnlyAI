// Product plans (§monetization). Prices USD/mo; overage in credits.
// Free Public tier stays throttled-but-open; paid tiers lift budgets and
// unlock intelligence products. Stripe/PayPal price IDs + treasury addresses
// come from env; code never hardcodes money movement details.
export interface PlanDef {
  plan: string;
  name: string;
  priceUsd: number;
  budget: number;
  blurb: string;
  features: string[];
}

export const TIER_PLANS: PlanDef[] = [
  {
    plan: "developer",
    name: "Developer",
    priceUsd: 0,
    budget: 1000,
    blurb: "Explore the graph. Free forever.",
    features: ["1k req/h", "Public entities + search", "Community support"],
  },
  {
    plan: "research",
    name: "Research",
    priceUsd: 49,
    budget: 10000,
    blurb: "For analysts reading the AI stack daily.",
    features: ["10k req/h", "Evidence breakdowns", "CSV export", "Saved analyses"],
  },
  {
    plan: "agent",
    name: "Agent",
    priceUsd: 199,
    budget: 100000,
    blurb: "High-volume machine access for autonomous agents.",
    features: ["100k req/h", "NL reasoning + watchlists", "Webhooks + alerts", "Intelligence feeds"],
  },
  {
    plan: "enterprise",
    name: "Enterprise",
    priceUsd: 999,
    budget: 1000000,
    blurb: "Private research environments + custom limits.",
    features: ["1M req/h + custom", "Private org scope", "Custom agents", "Audit export", "SLA"],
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
