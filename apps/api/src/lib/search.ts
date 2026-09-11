import "dotenv/config";

// Live web search abstraction. Supports Tavily or Exa — whichever API key is
// present in the environment. Falls back to an empty list (so agents still run
// on model knowledge) when neither is configured.

export interface SearchResult {
  title: string;
  url: string;
  content: string;
}

export async function webSearch(
  query: string,
  n = 5,
  opts?: { timeRange?: string },
): Promise<SearchResult[]> {
  if (process.env.TAVILY_API_KEY) return tavily(query, n, opts?.timeRange);
  if (process.env.EXA_API_KEY) return exa(query, n);
  return [];
}

export function searchProvider(): "tavily" | "exa" | "none" {
  if (process.env.TAVILY_API_KEY) return "tavily";
  if (process.env.EXA_API_KEY) return "exa";
  return "none";
}

async function tavily(q: string, n: number, timeRange?: string): Promise<SearchResult[]> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      api_key: process.env.TAVILY_API_KEY,
      query: q,
      max_results: n,
      search_depth: "advanced",
      ...(timeRange ? { time_range: timeRange } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Tavily error ${res.status}`);
  const d: any = await res.json();
  return (d.results ?? []).map((x: any) => ({
    title: x.title ?? "",
    url: x.url ?? "",
    content: x.content ?? "",
  }));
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
