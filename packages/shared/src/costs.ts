// Cost accounting (§sustainability). Model prices are operator-maintained
// estimates per 1M tokens (USD) used to attribute LLM spend per key and
// enforce monthly spend caps. Verify against provider pricing periodically:
// these drift. `*-free` models cost nothing; unknown models log tokens with
// null cost (visible, unattributed) rather than a wrong number.
export interface ModelPrice {
  inputPer1M: number;
  outputPer1M: number;
}

export const MODEL_PRICES: Record<string, ModelPrice> = {
  // OpenAI (platform pricing, 2026).
  "gpt-4o": { inputPer1M: 2.5, outputPer1M: 10 },
  "gpt-4o-mini": { inputPer1M: 0.15, outputPer1M: 0.6 },
  "gpt-4.1": { inputPer1M: 2, outputPer1M: 8 },
  "gpt-4.1-mini": { inputPer1M: 0.4, outputPer1M: 1.6 },
  "o4-mini": { inputPer1M: 1.1, outputPer1M: 4.4 },
  // Anthropic (via OpenRouter).
  "anthropic/claude-sonnet-4": { inputPer1M: 3, outputPer1M: 15 },
  "anthropic/claude-haiku-4": { inputPer1M: 0.8, outputPer1M: 4 },
  // DeepSeek.
  "deepseek/deepseek-chat": { inputPer1M: 0.27, outputPer1M: 1.1 },
  "deepseek/deepseek-reasoner": { inputPer1M: 0.55, outputPer1M: 2.19 },
  // Google.
  "google/gemini-2.5-flash": { inputPer1M: 0.3, outputPer1M: 2.5 },
  "google/gemini-2.5-pro": { inputPer1M: 1.25, outputPer1M: 10 },
  // xAI / misc.
  "x-ai/grok-4": { inputPer1M: 3, outputPer1M: 15 },
  "qwen/qwen3-235b-a22b": { inputPer1M: 0.2, outputPer1M: 0.6 },
};

export function modelPriceFor(model: string): ModelPrice | null {
  // OpenRouter free-model convention: `:free` suffix (or `-free`).
  if (/(^|\/)free$|[-:]free(:|$)/i.test(model)) return { inputPer1M: 0, outputPer1M: 0 };
  if (MODEL_PRICES[model]) return MODEL_PRICES[model];
  const short = model.split("/").pop() ?? model;
  if (MODEL_PRICES[short]) return MODEL_PRICES[short];
  return null;
}

/** USD cost of one completion, or null when the model price is unknown. */
export function modelCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const p = modelPriceFor(model);
  if (!p) return null;
  return (inputTokens * p.inputPer1M + outputTokens * p.outputPer1M) / 1_000_000;
}

// Monthly LLM spend caps per tier (USD). Sized ≈25–30% of plan price so a
// single key can never cost more than a fraction of what it pays. Platform
// keys (admin/publish) are exempt — schedules are platform burn, budgeted in
// docs/COSTS.md instead.
export const TIER_SPEND_CAPS_USD: Record<string, number> = {
  developer: 2,
  research: 8,
  agent: 15,
  enterprise: 60,
};

export function spendCapFor(tier: string): number {
  return TIER_SPEND_CAPS_USD[tier] ?? TIER_SPEND_CAPS_USD.developer;
}

// x402 pay-per-call floor rule: price ≥ measured unit cost × this multiple.
// The multiple covers facilitator fees, failures/retries, and margin.
export const X402_COST_MULTIPLE = 3;

// Tavily free-tier guardrail (credits/month). Alert at 70%.
export const TAVILY_FREE_MONTHLY = 1000;
export const TAVILY_ALERT_FRAC = 0.7;
