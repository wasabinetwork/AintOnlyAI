import { createHash } from "crypto";
import { canonicalSourceType, type SourceType } from "@aintonlyai/shared";

// Canonical URL form for cross-proposal source dedup: lowercase host, strip
// tracking params, drop trailing slash. Falls back to the raw string.
export function normalizeUrl(u: string): string {
  try {
    const url = new URL(u);
    url.hostname = url.hostname.toLowerCase();
    for (const k of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|mc_|igsh)/i.test(k)) url.searchParams.delete(k);
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    return u;
  }
}

export function contentHashFor(url: string, title: string): string {
  return createHash("sha256").update(`${normalizeUrl(url)}|${title}`).digest("hex").slice(0, 32);
}

// Host/URL-pattern → SourceType classifier. Central fix for the "everything
// is web" skew: every ingestion path (extraction, materialize fallback,
// backfill) resolves types here instead of defaulting to "web".
// Unknown hosts still fall back to "web" — honestly generic, not wrong.

const HOST_RULES: [RegExp, SourceType][] = [
  [/sec\.gov$/i, "sec_filing"],
  [/github\.com$/i, "github"],
  [/linkedin\.com$/i, "social_media"],
  [/youtube\.com$|youtu\.be$/i, "social_media"],
  [/facebook\.com$|instagram\.com$|x\.com$|twitter\.com$/i, "social_media"],
  [/finance\.yahoo\.com$|bloomberg\.com$|reuters\.com$|wsj\.com$|ft\.com$/i, "financial_filing"],
  [/arxiv\.org$/i, "academic_paper"],
  [/scholar\.google\.com$/i, "academic_paper"],
  [/nature\.com$|science\.org$|pnas\.org$|openalex\.org$/i, "academic_paper"],
  [/uspto\.gov$/i, "patent"],
  [/patents\.google\.com$/i, "patent"],
  [/fcc\.gov$|ferc\.gov$/i, "regulatory_document"],
  [/github\.io$/i, "technical_documentation"],
  [/whitehouse\.gov$|\.gov$/i, "government_document"],
  [/stackexchange\.com$|stackoverflow\.com$|reddit\.com$|discourse\.org$/i, "dev_community"],
  [/greenhouse\.io$|lever\.co$|workday\.com$/i, "job_posting"],
  [/sam\.gov$/i, "procurement_announcement"],
  [/gartner\.com$|forrester\.com$|idc\.com$|mckinsey\.com$/i, "industry_report"],
];

const PATH_RULES: [RegExp, SourceType][] = [
  [/\/investor|\/investors|\/ir\//i, "investor_presentation"],
  [/\/docket|\/regulation|\/regulatory/i, "regulatory_document"],
  [/press-release|press_release|newsroom/i, "press_release"],
  [/docs\.|\/docs\/|\/documentation\//i, "technical_documentation"],
  [/dataset|data-portal|open-data/i, "dataset"],
];

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** Publisher display name derived from the host (example.com → Example). */
export function publisherOf(url: string): string {
  const host = hostOf(url).replace(/^www\./, "");
  if (!host) return "";
  const main = host.split(".").slice(-2, -1)[0] ?? host;
  return main.charAt(0).toUpperCase() + main.slice(1);
}

export function classifySource(url: string, hint?: string): SourceType {
  const host = hostOf(url);
  for (const [re, type] of HOST_RULES) {
    if (re.test(host)) return type;
  }
  for (const [re, type] of PATH_RULES) {
    if (re.test(url)) return type;
  }
  if (hint) {
    const h = hint.toLowerCase();
    if (h.includes("press") || h.includes("announcement")) return "press_release";
    if (h.includes("conference") || h.includes("summit") || h.includes("keynote")) {
      return "conference_presentation";
    }
    if (h.includes("regulation") || h.includes("regulatory") || h.includes("docket")) {
      return "regulatory_document";
    }
    if (h.includes("news")) return "news_article";
  }
  return "web";
}

/** Resolve an explicit type (aliases included) when valid, else classify from the URL. */
export function resolveSourceType(type: unknown, url: string, title?: string): SourceType {
  const canonical = canonicalSourceType(type);
  if (canonical) return canonical;
  // Publisher-domain match: a company's own domain is its website even when
  // no path rule fires (fixes "everything is web" for the common case).
  const host = hostOf(url).replace(/^www\./, "");
  if (host && title) {
    const pub = title.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const bare = host.split(".").slice(0, -1).join("").replace(/[^a-z0-9]+/g, "");
    if (bare && pub.includes(bare) && bare.length >= 4) return "company_website";
  }
  return classifySource(url, title);
}

/** Narrowing guard kept for call sites that only need validity. */
export function isSourceType(t: unknown): t is SourceType {
  return canonicalSourceType(t) !== undefined;
}

// v1 reliability prior by source type (replaces the blanket 0.7): filings,
// academic, and patents outrank generic web/social. Multiplied by publisher
// diversity at the proposal level in verify confidence.
export const TYPE_RELIABILITY: Record<string, number> = {
  sec_filing: 0.95,
  financial_filing: 0.9,
  academic_paper: 0.9,
  patent: 0.9,
  government_document: 0.88,
  regulatory_document: 0.88,
  dataset: 0.85,
  technical_documentation: 0.85,
  investor_presentation: 0.82,
  company_website: 0.8,
  press_release: 0.78,
  conference_presentation: 0.78,
  industry_report: 0.75,
  news_article: 0.72,
  dev_community: 0.65,
  procurement_announcement: 0.7,
  job_posting: 0.6,
  social_media: 0.5,
  web: 0.55,
};
export function reliabilityFor(type: string): number {
  return TYPE_RELIABILITY[type] ?? 0.55;
}
