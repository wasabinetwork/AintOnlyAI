// Brand system (§brand, docs/BRAND.md). Single source of truth for category
// colors so API payloads and web surfaces agree — a graph reader can tell
// what it's looking at by color. Keys are TAXONOMY slugs (plus legacy).
export const CATEGORY_COLORS: Record<string, string> = {
  compute: "#247BFF",
  semiconductors: "#00D9FF",
  memory: "#6366F1",
  networking: "#06B6D4",
  optics: "#00F0FF",
  data_centers: "#39FF88",
  energy: "#FFC857",
  cooling: "#14B8A6",
  ai_infrastructure_software: "#8B5CF6",
  data: "#A78BFA",
  robotics: "#F97316",
  research: "#E84DFF",
  open_source: "#22C55E",
  capital: "#FACC15",
  policy_institutions: "#94A3B8",
  emerging_technologies: "#FF4DFF",
  cloud: "#38BDF8",
  manufacturing: "#64748B",
  // legacy (resolve to successors visually)
  construction: "#64748B",
  logistics: "#64748B",
  materials: "#64748B",
};

export function categoryColor(slug: string): string {
  return CATEGORY_COLORS[slug] ?? "#8FA3BF";
}

// Semantic signal colors (status, verdicts, trends).
export const SEMANTIC_COLORS = {
  positive: "#39FF88",
  research: "#8B5CF6",
  emerging: "#E84DFF",
  signal: "#FFC857",
  risk: "#FF4D67",
  info: "#247BFF",
  accent: "#00D9FF",
} as const;

export const PHOTON_GRADIENT = "linear-gradient(90deg, #00D9FF, #247BFF, #8B5CF6, #E84DFF)";
export const INFRA_GRADIENT = "linear-gradient(90deg, #39FF88, #00D9FF, #247BFF)";
