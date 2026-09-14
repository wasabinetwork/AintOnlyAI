import "dotenv/config";
import { AsyncLocalStorage } from "node:async_hooks";

// Provider-agnostic OpenAI-compatible chat client with quota failover.
//
// Chain (all OpenAI-compatible /chat/completions):
//   1. Primary  — OPENAI_BASE_URL / OPENAI_API_KEY (+ OPENAI_MODEL[_ROLE])
//   2. Fallback — ORCA_BASE_URL / ORCA_API_KEY (+ ORCA_MODEL[_ROLE])
//   3. Fallback — BAI_BASE_URL / BAI_API_KEY (+ BAI_MODEL[_ROLE])
//
// On retryable failures (429 quota/rate-limit, 5xx, timeouts) the client walks
// provider models in order, then moves to the next provider. Non-retryable
// errors (400/401/404) fail fast so config errors never silently burn fallback
// quota. Throws only when the whole chain is exhausted. No secrets here —
// everything comes from the environment (see .env.example).

export type LlmRole = "discovery" | "research" | "extract" | "verify";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  messages: ChatMessage[];
  model?: string;
  role?: LlmRole;
  temperature?: number;
  /** Use the provider's JSON mode if available. Falls back to prompt-based JSON. */
  json?: boolean;
  maxTokens?: number;
}

// Cost attribution context (§sustainability): which key/endpoint caused this
// call. Carried via AsyncLocalStorage so deep lib call chains need no
// signature changes; keyId NULL = platform schedules. Set by agentAuth (keyed
// routes) and x402Gate (pay-per-call), read in chatCompletion.
export interface AccountingCtx {
  keyId: string | null;
  endpoint: string;
}

const accountingStore = new AsyncLocalStorage<AccountingCtx>();

/** Run fn with LLM cost attribution (keyed request or platform job). */
export function runWithAccounting<T>(ctx: AccountingCtx, fn: () => T | Promise<T>): Promise<T> {
  return accountingStore.run(ctx, () => Promise.resolve().then(fn));
}

export function currentAccounting(): AccountingCtx | undefined {
  return accountingStore.getStore();
}

interface ProviderAttempt {
  provider: string;
  base: string;
  key: string;
  model: string;
}

const ORCA_MODELS = [
  "z-ai/glm-5.3-flash-free",
  "deepseek/deepseek-v4-flash-free",
  "tencent/hy3-free",
];

const BAI_MODELS = [
  "deepseek-v4-flash",
  "deepseek-v4-flash-vision-exp",
  "hy3",
  "mimo-v2.5",
  "qwen3.8-flash",
];

const ROLE_ENV: Record<LlmRole, { openai: string; orca: string; bai: string }> = {
  discovery: {
    openai: "OPENAI_MODEL_DISCOVERY",
    orca: "ORCA_MODEL_DISCOVERY",
    bai: "BAI_MODEL_DISCOVERY",
  },
  research: {
    openai: "OPENAI_MODEL_RESEARCH",
    orca: "ORCA_MODEL_RESEARCH",
    bai: "BAI_MODEL_RESEARCH",
  },
  extract: {
    openai: "OPENAI_MODEL_EXTRACT",
    orca: "ORCA_MODEL_EXTRACT",
    bai: "BAI_MODEL_EXTRACT",
  },
  verify: {
    openai: "OPENAI_MODEL_VERIFICATION",
    orca: "ORCA_MODEL_VERIFICATION",
    bai: "BAI_MODEL_VERIFICATION",
  },
};

function primaryModel(role: LlmRole): string {
  return process.env[ROLE_ENV[role].openai] ?? process.env.OPENAI_MODEL ?? "gpt-4o";
}

export function defaultModel(role: LlmRole = "research"): string {
  return primaryModel(role);
}

function withOverride(first: string | undefined, rest: string[]): string[] {
  return [...(first ? [first] : []), ...rest];
}

function buildChain(role: LlmRole, explicitModel?: string): ProviderAttempt[] {
  const chain: ProviderAttempt[] = [];
  const openaiKey = process.env.OPENAI_API_KEY ?? "";
  if (openaiKey) {
    chain.push({
      provider: "openai",
      base: (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, ""),
      key: openaiKey,
      model: explicitModel ?? primaryModel(role),
    });
  }
  const orcaKey = process.env.ORCA_API_KEY ?? "";
  if (orcaKey) {
    const base = (process.env.ORCA_BASE_URL ?? "https://api.orcarouter.ai/v1").replace(/\/$/, "");
    for (const model of withOverride(process.env[ROLE_ENV[role].orca] ?? process.env.ORCA_MODEL, ORCA_MODELS)) {
      chain.push({ provider: "orca", base, key: orcaKey, model });
    }
  }
  const baiKey = process.env.BAI_API_KEY ?? "";
  if (baiKey) {
    const base = (process.env.BAI_BASE_URL ?? "https://api.b.ai/v1").replace(/\/$/, "");
    for (const model of withOverride(process.env[ROLE_ENV[role].bai] ?? process.env.BAI_MODEL, BAI_MODELS)) {
      chain.push({ provider: "bai", base, key: baiKey, model });
    }
  }
  return chain;
}

function retryableStatus(message: string): boolean | null {
  const m = message.match(/LLM error (\d+)/);
  if (!m) return null;
  const status = Number(m[1]);
  if (status === 429 || status >= 500) return true;
  return false;
}

function isRetryable(err: unknown): boolean {
  const message = String(err);
  const byStatus = retryableStatus(message);
  if (byStatus !== null) return byStatus;
  // Network/timeout failures (fetch TypeError, AbortError) are retryable;
  // everything else (bad request shape, auth, not found) fails fast.
  return /fetch failed|timeout|abort|ECONNRESET|ETIMEDOUT|ENOTFOUND/i.test(message);
}

let lastServed: { provider: string; model: string } | null = null;

/** Provider + model of the most recent successful call (observability). */
export function lastProviderInfo(): { provider: string; model: string } | null {
  return lastServed;
}

async function recordCost(
  attempt: ProviderAttempt,
  role: LlmRole,
  inputTokens: number,
  outputTokens: number,
): Promise<void> {
  const acct = currentAccounting();
  if (!acct) return; // unscoped call (boot, scripts) — skip attribution
  const { modelCostUsd } = await import("@aintonlyai/shared");
  const usd = modelCostUsd(attempt.model, inputTokens, outputTokens);
  const { recordLlmCost } = await import("./costs");
  await recordLlmCost({
    keyId: acct.keyId,
    endpoint: acct.endpoint,
    provider: attempt.provider,
    model: attempt.model,
    role,
    inputTokens,
    outputTokens,
    usdMicros: usd == null ? null : Math.round(usd * 1_000_000),
  });
}

async function callOnce(
  attempt: ProviderAttempt,
  opts: ChatOptions,
): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
  const body: Record<string, unknown> = {
    model: attempt.model,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.3,
  };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (opts.json) body.response_format = { type: "json_object" };

  const res = await fetch(`${attempt.base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${attempt.key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`LLM error ${res.status}: ${text.slice(0, 500)}`);
  }
  const data: any = await res.json();
  const usage = data?.usage ?? {};
  return {
    text: data?.choices?.[0]?.message?.content ?? "",
    inputTokens: Number(usage.prompt_tokens ?? 0),
    outputTokens: Number(usage.completion_tokens ?? 0),
  };
}

export async function chatCompletion(opts: ChatOptions): Promise<string> {
  const role = opts.role ?? "research";
  const chain = buildChain(role, opts.model);
  if (chain.length === 0) {
    throw new Error("No LLM provider configured (set OPENAI_API_KEY and/or ORCA_API_KEY / BAI_API_KEY)");
  }
  let lastErr: unknown = null;
  for (const attempt of chain) {
    try {
      const out = await callOnce(attempt, opts);
      lastServed = { provider: attempt.provider, model: attempt.model };
      if (attempt.provider !== "openai") {
        console.error(`[llm] served by fallback ${attempt.provider}/${attempt.model}`);
      }
      // Cost attribution (fire-and-forget; never breaks the call).
      void recordCost(attempt, role, out.inputTokens, out.outputTokens).catch(() => {});
      return out.text;
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err)) throw err;
      console.error(
        `[llm] ${attempt.provider}/${attempt.model} failed (${String(err).slice(0, 160)}), failing over`,
      );
    }
  }
  throw lastErr;
}

function extractJSON(text: string): any {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return JSON.parse(candidate.slice(start, end + 1));
  }
  throw new Error("LLM did not return valid JSON");
}

export async function chatJSON<T = any>(opts: ChatOptions): Promise<T> {
  return extractJSON(await chatCompletion(opts)) as T;
}
