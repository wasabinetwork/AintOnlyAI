import type { SourceConnector } from "./types";
import { safeFetch } from "./types";

// USPTO PatentsView API. Free tier; works without a key at modest volume.
export const patentsConnector: SourceConnector = {
  name: "patents",
  async fetch(query, n) {
    try {
      const res = await safeFetch("https://api.patentsview.org/patents/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          q: { _text_any: { patent_title: query } },
          f: ["patent_number", "patent_title", "patent_date"],
          o: { per_page: n },
        }),
      }, "patents");
      const d: any = await res.json();
      const pats = d?.patents ?? [];
      return (Array.isArray(pats) ? pats : []).slice(0, n).map((p: any) => ({
        title: `US${p.patent_number ?? ""} — ${p.patent_title ?? ""}`.slice(0, 200),
        url: p.patent_number
          ? `https://ppubs.uspto.gov/dirsearch-public/print/downloadPdf/${p.patent_number}`
          : "https://www.uspto.gov/patents/search",
        content: `US Patent ${p.patent_number ?? ""}, granted ${p.patent_date ?? ""}`.slice(0, 400),
        sourceType: "patent" as const,
        publisher: "USPTO",
      }));
    } catch {
      return [];
    }
  },
};
