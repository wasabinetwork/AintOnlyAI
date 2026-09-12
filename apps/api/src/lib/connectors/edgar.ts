import type { SourceConnector } from "./types";
import { safeFetch } from "./types";

// SEC EDGAR full-text search. Free, keyless; SEC requires a User-Agent.
export const edgarConnector: SourceConnector = {
  name: "edgar",
  async fetch(query, n) {
    try {
      const url =
        `https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(`"${query}"`)}&dateRange=custom&forms=10-K,10-Q,8-K`;
      const res = await safeFetch(
        url,
        { headers: { "user-agent": "AintOnlyAI research contact@aintonlyai.world", accept: "application/json" } },
        "edgar",
      );
      const d: any = await res.json();
      const hits = (d.hits?.hits ?? []).slice(0, n);
      return hits.map((h: any) => {
        const s = h._source ?? {};
        const cik = String(s.ciks?.[0] ?? "").replace(/^0+/, "");
        return {
          title: `${s.form ?? "Filing"} — ${s.display_names?.[0] ?? query}`,
          url: cik && s.adsh
            ? `https://www.sec.gov/Archives/edgar/data/${cik}/${s.adsh.replace(/-/g, "")}/`
            : "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany",
          content: `SEC ${s.form ?? "filing"} filed ${s.filed_at ?? s.period_ending ?? ""}`.slice(0, 600),
          sourceType: "sec_filing" as const,
          publisher: "SEC EDGAR",
        };
      });
    } catch {
      return [];
    }
  },
};
