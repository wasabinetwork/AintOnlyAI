import type { SourceConnector } from "./types";
import { safeFetch } from "./types";

// GitHub repository search. Free tier unauthenticated; higher quota with
// optional GITHUB_TOKEN.
export const githubConnector: SourceConnector = {
  name: "github",
  async fetch(query, n) {
    try {
      const headers: Record<string, string> = { accept: "application/vnd.github+json" };
      if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
      const res = await safeFetch(
        `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=${n}&sort=stars`,
        { headers },
        "github",
      );
      const d: any = await res.json();
      return ((d.items ?? []) as any[]).map((r) => ({
        title: `${r.full_name} ★${r.stargazers_count ?? 0}`,
        url: r.html_url ?? "",
        content: (r.description ?? "").slice(0, 600),
        sourceType: "github" as const,
        publisher: "GitHub",
      }));
    } catch {
      return [];
    }
  },
};
