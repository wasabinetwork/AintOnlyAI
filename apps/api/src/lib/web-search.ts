import "dotenv/config";

// Live web search abstraction. Supports Tavily or Exa — whichever API key is
// present in the environment. Falls back to an empty list (so agents still run
// on model knowledge) when neither is configured.

export interface SearchResult {
  title: string;
  url: string;
  content: string;
}

export interface SearchOpts {
  timeRange?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
}
export async function webSearch(query: string, n = 5, opts?: SearchOpts): Promise<SearchResult[]> {
  if (process.env.TAVILY_API_KEY) return tavily(query, n, opts);
  if (process.env.EXA_API_KEY) return exa(query, n);
  return [];
}

export function searchProvider(): "tavily" | "exa" | "none" {
  if (process.env.TAVILY_API_KEY) return "tavily";
  if (process.env.EXA_API_KEY) return "exa";
  return "none";
}

async function tavily(q: string, n: number, opts?: SearchOpts): Promise<SearchResult[]> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      api_key: process.env.TAVILY_API_KEY,
      query: q,
      max_results: n,
      search_depth: "advanced",
      ...(opts?.timeRange ? { time_range: opts.timeRange } : {}),
      ...(opts?.includeDomains?.length ? { include_domains: opts.includeDomains } : {}),
      ...(opts?.excludeDomains?.length ? { exclude_domains: opts.excludeDomains } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Tavily error ${res.status}`);
  const d: any = await res.json();
  // Credit accounting (§sustainability): advanced search = 2 credits.
  // Fire-and-forget; the 70%-of-free-tier alert lives in lib/costs.
  void import("./costs")
    .then((m) => m.recordVendorCredits("tavily", 2))
    .catch(() => {});
  return (d.results ?? []).map((x: any) => ({
    title: x.title ?? "",
    url: x.url ?? "",
    content: x.content ?? "",
  }));
}

// Domain allowlists per evidence topic (Tavily skill: scope search to
// authoritative hosts instead of the open web).
export const DOMAIN_HINTS: Record<string, string[]> = {
  financial: ["sec.gov"],
  research: ["arxiv.org", "openalex.org", "nature.com", "science.org"],
  policy: ["gov", "europa.eu"],
  patents: ["patents.google.com", "uspto.gov", "espacenet.com"],
  code: ["github.com"],
};
// Low-signal hosts excluded from broad research passes.
export const DEFAULT_EXCLUDED_DOMAINS = ["pinterest.com", "quora.com", "facebook.com"];

// Tavily Extract skill: query-focused chunks from cited URLs (JS-rendered OK).
// Used by the verify judge so verdicts rest on page content, not titles.
export async function extractUrls(
  urls: string[],
  query: string,
  chunksPerSource = 2,
): Promise<{ url: string; content: string }[]> {
  if (!process.env.TAVILY_API_KEY || urls.length === 0) return [];
  try {
    const res = await fetch("https://api.tavily.com/extract", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: process.env.TAVILY_API_KEY,
        urls: urls.slice(0, 6),
        query,
        chunks_per_source: chunksPerSource,
        extract_depth: "advanced",
      }),
    });
    if (!res.ok) return [];
    const d: any = await res.json();
    const out: { url: string; content: string }[] = [];
    for (const r of d.results ?? []) {
      const text = [r.content, ...(r.chunks ?? [])].filter(Boolean).join("\n").slice(0, 4000);
      if (text) out.push({ url: r.url ?? "", content: text });
    }
    // Extract bills ~1 credit per 5 URLs.
    const credits = Math.max(1, Math.ceil(urls.slice(0, 6).length / 5));
    void import("./costs")
      .then((m) => m.recordVendorCredits("tavily", credits))
      .catch(() => {});
    return out;
  } catch {
    return [];
  }
}

// Tavily Map skill: discover the right pages on a site before extracting
// (map -> extract beats full-crawl on cost/latency).
export async function mapSite(url: string, instructions?: string, limit = 20): Promise<string[]> {
  if (!process.env.TAVILY_API_KEY) return [];
  try {
    const res = await fetch("https://api.tavily.com/map", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: process.env.TAVILY_API_KEY,
        url,
        ...(instructions ? { instructions } : {}),
        max_depth: 2,
        limit,
      }),
    });
    if (!res.ok) return [];
    const d: any = await res.json();
    // Map call: attribute a nominal 1 credit (bills per pages mapped).
    void import("./costs")
      .then((m) => m.recordVendorCredits("tavily", 1))
      .catch(() => {});
    return (d.results ?? []).map((r: any) => (typeof r === "string" ? r : r.url)).filter(Boolean);
  } catch {
    return [];
  }
}

// Tavily Research skill (cited report, 30-120s): reserved for Tier-A
// auto-publish candidates, where a genuinely multi-source cited input makes
// auto-publish safer. Gated — off unless TAVILY_RESEARCH_TIER_A=1.
export async function deepResearch(query: string): Promise<string | null> {
  if (!process.env.TAVILY_API_KEY || process.env.TAVILY_RESEARCH_TIER_A !== "1") return null;
  try {
    const res = await fetch("https://api.tavily.com/research", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: process.env.TAVILY_API_KEY, query, model: "mini" }),
    });
    if (!res.ok) return null;
    const d: any = await res.json();
    // Research/mini burns 4–110+ credits; attribute reported usage when
    // present, else a conservative 10.
    const reported = Number(d?.usage?.credits ?? 0);
    void import("./costs")
      .then((m) => m.recordVendorCredits("tavily", reported > 0 ? reported : 10))
      .catch(() => {});
    return (d.report ?? d.content ?? null) as string | null;
  } catch {
    return null;
  }
}

async function exa(q: string, n: number): Promise<SearchResult[]> {
  const res = await fetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.EXA_API_KEY! },
    body: JSON.stringify({ query: q, num_results: n }),
  });
  if (!res.ok) throw new Error(`Exa error ${res.status}`);
  const d: any = await res.json();
  return (d.results ?? []).map((x: any) => ({
    title: x.title ?? "",
    url: x.url ?? "",
    content: x.text ?? x.summary ?? "",
  }));
}
