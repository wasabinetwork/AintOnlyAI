import type { SourceConnector } from "./types";
import { safeFetch } from "./types";

// GovInfo (government documents) + SAM.gov (procurement, key-gated) + a
// generic government-web fallback. GovInfo/SAM need free signup keys
// (GOVINFO_API_KEY / SAM_API_KEY); without them only the fallback runs.
async function govinfoSearch(
  query: string,
  n: number,
): Promise<ReturnType<SourceConnector["fetch"]>> {
  const key = process.env.GOVINFO_API_KEY;
  if (!key) return [];
  const res = await safeFetch(
    `https://api.govinfo.gov/search?query=${encodeURIComponent(query)}&pageSize=${n}&offsetMark=*&historical=true`,
    { headers: { accept: "application/json", "X-Api-Key": key } },
    "govinfo",
  );
  const d: any = await res.json();
  const packages = d?.packages ?? d?.results ?? [];
  return (Array.isArray(packages) ? packages : []).slice(0, n).map((p: any) => ({
    title: p.title ?? p.packageId ?? "",
    url: p.packageLink ?? `https://www.govinfo.gov/app/details/${p.packageId ?? ""}`,
    content: `${p.collectionName ?? "Government publication"}. ${p.dateIssued ?? ""}`.slice(0, 500),
    sourceType: "government_document" as const,
    publisher: p.agency ?? "GovInfo",
  }));
}

async function samSearch(
  query: string,
  n: number,
): Promise<ReturnType<SourceConnector["fetch"]>> {
  const key = process.env.SAM_API_KEY;
  if (!key) return [];
  const res = await safeFetch(
    `https://api.sam.gov/opportunities/v2/search?api_key=${encodeURIComponent(key)}&q=${encodeURIComponent(query)}&limit=${n}&postedFrom=01/01/2024&postedTo=12/31/2026`,
    { headers: { accept: "application/json" } },
    "samgov",
  );
  const d: any = await res.json();
  const opps = d?.opportunitiesData ?? [];
  return (Array.isArray(opps) ? opps : []).slice(0, n).map((o: any) => ({
    title: `${o.solicitationNumber ?? ""} — ${o.title ?? ""}`.slice(0, 200),
    url: o.uiLink ?? "https://sam.gov/search",
    content: `${o.department ?? ""}. Posted ${o.postedDate ?? ""}. ${String(o.description ?? "").slice(0, 400)}`,
    sourceType: "procurement_announcement" as const,
    publisher: o.department ?? "SAM.gov",
  }));
}

export const govinfoConnector: SourceConnector = {
  name: "govinfo",
  async fetch(query, n) {
    try {
      const [a, b] = await Promise.all([govinfoSearch(query, n), samSearch(query, n)]);
      return [...a, ...b].slice(0, n);
    } catch {
      return [];
    }
  },
};
