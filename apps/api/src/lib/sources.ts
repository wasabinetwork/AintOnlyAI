import { SOURCE_TYPES, type SourceType } from "@aintonlyai/shared";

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
  [/uspto\.gov$/i, "patent"],
  [/patents\.google\.com$/i, "patent"],
  [/whitehouse\.gov$|\.gov$/i, "government_document"],
  [/stackexchange\.com$|stackoverflow\.com$|reddit\.com$|discourse\.org$/i, "dev_community"],
  [/greenhouse\.io$|lever\.co$|workday\.com$/i, "job_posting"],
  [/sam\.gov$/i, "procurement_announcement"],
  [/gartner\.com$|forrester\.com$|idc\.com$|mckinsey\.com$/i, "industry_report"],
];

const PATH_RULES: [RegExp, SourceType][] = [
  [/\/investor|\/investors|\/ir\//i, "investor_presentation"],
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
    if (h.includes("news")) return "news_article";
  }
  return "web";
}

/** Resolve an explicit type when valid, else classify from the URL. */
export function resolveSourceType(type: unknown, url: string, title?: string): SourceType {
  if (typeof type === "string" && (SOURCE_TYPES as readonly string[]).includes(type)) {
    return type as SourceType;
  }
  return classifySource(url, title);
}

/** Narrowing guard kept for call sites that only need validity. */
export function isSourceType(t: unknown): t is SourceType {
  return typeof t === "string" && (SOURCE_TYPES as readonly string[]).includes(t);
}
