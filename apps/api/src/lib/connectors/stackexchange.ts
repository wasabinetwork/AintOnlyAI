import type { SourceConnector } from "./types";
import { safeFetch } from "./types";

// Stack Exchange API (StackOverflow + network). Free, keyless (300 req/day
// without a key — plenty for bounded agent use).
export const stackexchangeConnector: SourceConnector = {
  name: "stackexchange",
  async fetch(query, n) {
    try {
      const res = await safeFetch(
        `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=votes&q=${encodeURIComponent(query)}&site=stackoverflow&pagesize=${n}&filter=!nNPvSNVZ7-`,
        { headers: { accept: "application/json" } },
        "stackexchange",
      );
      const d: any = await res.json();
      return ((d.items ?? []) as any[]).map((q) => ({
        title: `${q.title ?? ""} (score ${q.score ?? 0})`,
        url: q.link ?? "",
        content: `StackOverflow thread with ${q.answer_count ?? 0} answers. ${(q.tags ?? []).join(", ")}`.slice(0, 400),
        sourceType: "dev_community" as const,
        publisher: "Stack Overflow",
      }));
    } catch {
      return [];
    }
  },
};
