import type { SourceConnector } from "./types";
import { safeFetch } from "./types";

// OpenAlex scholarly works API. Free, keyless JSON (polite pool).
export const openalexConnector: SourceConnector = {
  name: "openalex",
  async fetch(query, n) {
    try {
      const res = await safeFetch(
        `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${n}&select=id,doi,title,publication_year,authorships,cited_by_count,primary_location`,
        { headers: { accept: "application/json", "user-agent": "AintOnlyAI/1.0 (research; contact@aintonlyai.world)" } },
        "openalex",
      );
      const d: any = await res.json();
      return ((d.results ?? []) as any[]).map((w) => {
        const venue = w?.primary_location?.source?.display_name ?? "";
        return {
          title: `${w?.title ?? ""} (${w?.publication_year ?? ""})`,
          url: w?.doi ?? w?.id ?? "",
          content: `Cited by ${w?.cited_by_count ?? 0}. Venue: ${venue}`.slice(0, 600),
          sourceType: "academic_paper" as const,
          publisher: venue || "OpenAlex",
        };
      });
    } catch {
      return [];
    }
  },
};
