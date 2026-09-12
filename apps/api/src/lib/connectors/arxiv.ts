import { XMLParser } from "fast-xml-parser";
import type { SourceConnector } from "./types";
import { safeFetch } from "./types";

// arXiv API (ATOM XML). Free, keyless.
const parser = new XMLParser({ ignoreAttributes: false });

export const arxivConnector: SourceConnector = {
  name: "arxiv",
  async fetch(query, n) {
    try {
      const res = await safeFetch(
        `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${n}&sortBy=submittedDate&sortOrder=descending`,
        { headers: { accept: "application/atom+xml" } },
        "arxiv",
      );
      const d: any = parser.parse(await res.text());
      const entries = d?.feed?.entry;
      const list = Array.isArray(entries) ? entries : entries ? [entries] : [];
      return list.slice(0, n).map((e: any) => {
        const authors = e?.author;
        const names = Array.isArray(authors)
          ? authors.map((a: any) => a?.name).filter(Boolean).join(", ")
          : (authors?.name ?? "");
        return {
          title: String(e?.title ?? "").replace(/\s+/g, " ").trim(),
          url: String(e?.id ?? ""),
          content: `${String(e?.summary ?? "").replace(/\s+/g, " ").slice(0, 600)} Authors: ${names}`,
          sourceType: "academic_paper" as const,
          publisher: "arXiv",
        };
      });
    } catch {
      return [];
    }
  },
};
