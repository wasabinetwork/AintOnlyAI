import "dotenv/config";

// Provider-agnostic OpenAI-compatible chat client.
// Point OPENAI_BASE_URL at any OpenAI-compatible endpoint (OpenAI, OpenRouter,
// Together, a local llama.cpp/vLLM, etc). No provider is hardcoded.

const BASE = (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
const KEY = process.env.OPENAI_API_KEY ?? "";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  /** Use the provider's JSON mode if available. Falls back to prompt-based JSON. */
  json?: boolean;
  maxTokens?: number;
}

export function defaultModel(role: "discovery" | "research" | "extract" | "verify" = "research"): string {
  const map: Record<string, string | undefined> = {
    discovery: process.env.OPENAI_MODEL_DISCOVERY,
    research: process.env.OPENAI_MODEL_RESEARCH,
    extract: process.env.OPENAI_MODEL_EXTRACT,
    verify: process.env.OPENAI_MODEL_VERIFICATION,
  };
  return map[role] ?? process.env.OPENAI_MODEL ?? "gpt-4o";
}

export async function chatCompletion(opts: ChatOptions): Promise<string> {
  if (!KEY) throw new Error("OPENAI_API_KEY is not configured");
  const model = opts.model ?? defaultModel();
  const body: Record<string, unknown> = {
    model,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.3,
  };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (opts.json) body.response_format = { type: "json_object" };

  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`LLM error ${res.status}: ${text.slice(0, 500)}`);
  }
  const data: any = await res.json();
  return data?.choices?.[0]?.message?.content ?? "";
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
