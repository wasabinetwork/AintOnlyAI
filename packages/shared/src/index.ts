// Shared domain model for AintOnlyAI (AI Era Directory).
// Mirrors the PRD entity / relationship / claim / source / event abstractions.

export const ENTITY_TYPES = [
  "company",
  "project",
  "research_lab",
  "university",
  "person",
  "product",
  "technology",
  "dataset",
  "paper",
  "github_repository",
  "facility",
  "data_center",
  "energy_project",
  "semiconductor",
  "hardware_component",
  "investment",
  "fund",
  "government_program",
  "organization",
  "standard",
  "event",
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const PREDICATES = [
  "SUPPLIES",
  "USES",
  "DEPENDS_ON",
  "COMPETES_WITH",
  "PARTNERS_WITH",
  "OWNS",
  "OPERATES",
  "DEVELOPS",
  "MANUFACTURES",
  "INVESTS_IN",
  "ACQUIRED",
  "FUNDED_BY",
  "ENABLES",
  "USED_BY",
  "CONSUMES",
] as const;
export type Predicate = (typeof PREDICATES)[number];

// Accepted spellings -> canonical predicate. DEVELOPED is the spec-literal
// past tense; the code canonical is DEVELOPS (present tense like all others).
export const PREDICATE_ALIASES: Record<string, string> = {
  DEVELOPED: "DEVELOPS",
};
export function canonicalPredicate(p: unknown): Predicate | undefined {
  if (typeof p !== "string") return undefined;
  const v = PREDICATE_ALIASES[p] ?? p;
  return (PREDICATES as readonly string[]).includes(v) ? (v as Predicate) : undefined;
}

export const SOURCE_TYPES = [
  // "web" = generic web source (e.g. search-engine result without a clearer type)
  "web",
  "company_website",
  "sec_filing",
  "government_document",
  "academic_paper",
  "github",
  "press_release",
  "financial_filing",
  "investor_presentation",
  "technical_documentation",
  "news_article",
  "patent",
  "regulatory_document",
  "social_media",
  "conference_presentation",
  "dataset",
  "industry_report",
  "procurement_announcement",
  "job_posting",
  "dev_community",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

// Source-type naming: snake_case is canonical in storage; spaces are display
// only. company_filing (spec §10 example) is not a type — it aliases to
// sec_filing. Beyond the required 15, web/industry_report/
// procurement_announcement/job_posting/dev_community are sanctioned extensions.
export const SOURCE_ALIASES: Record<string, string> = {
  company_filing: "sec_filing",
  "company website": "company_website",
  "SEC filing": "sec_filing",
  "government document": "government_document",
  "academic paper": "academic_paper",
  "press release": "press_release",
  "financial filing": "financial_filing",
  "investor presentation": "investor_presentation",
  "technical documentation": "technical_documentation",
  "news article": "news_article",
  "regulatory document": "regulatory_document",
  "social media": "social_media",
  "conference presentation": "conference_presentation",
};
export function canonicalSourceType(t: unknown): SourceType | undefined {
  if (typeof t !== "string") return undefined;
  const v = SOURCE_ALIASES[t] ?? t;
  return (SOURCE_TYPES as readonly string[]).includes(v) ? (v as SourceType) : undefined;
}
// Claim stance (spec §11 support-or-contradict): stance lives on the
// claim↔source link inside verification output, NOT as a predicate —
// PREDICATES stay entity-scoped. Two claims conflict when their stances on
// the same statement disagree; conflicts are recorded on the verification
// payload and block Tier-A auto-publish.
export const CLAIM_STANCES = ["supports", "refutes", "unclear"] as const;
export type ClaimStance = (typeof CLAIM_STANCES)[number];

export const EVENT_TYPES = [
  "entity.created",
  "entity.updated",
  "entity.deleted",
  "claim.created",
  "claim.changed",
  "relationship.created",
  "relationship.removed",
  "source.added",
  "research.completed",
  "verification.completed",
  "proposal.published",
  "proposal.rejected",
  // Typed news kinds (spec §25). Subscribed like any other event type;
  // each delivery carries the news payload {kind, ...detail}.
  "funding",
  "acquisition",
  "ipo",
  "partnership",
  "product_launch",
  "facility_announcement",
  "facility_opening",
  "capacity_expansion",
  "research_publication",
  "patent",
  "regulatory_change",
  "executive_appointment",
  "production_change",
  // Billing hooks (§35): quota threshold crossings for subscriber webhooks.
  "quota.warning",
  "quota.exhausted",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

// Human descriptions for the public GET /webhooks/events catalogue.
export const EVENT_DESCRIPTIONS: Record<string, string> = {
  "entity.created": "A new entity row entered the graph (materialize or stub).",
  "entity.updated": "Entity fields changed (enrichment, summary, retag).",
  "entity.deleted": "An entity was tombstoned (rows + history retained).",
  "claim.created": "A claim was materialized with its evidence.",
  "claim.changed": "A claim was edited — or removed via entity-delete cascade.",
  "relationship.created": "A relationship edge was materialized.",
  "relationship.removed": "A relationship was removed (entity-delete cascade).",
  "source.added": "A source row was created (materialize dedup).",
  "research.completed": "An agent research run finished (proposal staged).",
  "verification.completed": "Verification judged a proposal (verdict in payload).",
  "proposal.published": "A proposal was approved into the graph.",
  "proposal.rejected": "A proposal was rejected (auto-publishes reverted).",
  // Typed news kinds (spec §25) — emitted on publish paths with the news
  // payload {kind, entities, amount/capacity/counterparty/location, source}.
  funding: "Funding round or infrastructure investment announced.",
  acquisition: "Acquisition or merger announced/closed.",
  ipo: "IPO filing or listing.",
  partnership: "Partnership or joint venture announced.",
  product_launch: "Product launch or release (incl. GitHub releases).",
  facility_announcement: "New facility / campus announced.",
  facility_opening: "Facility became operational.",
  capacity_expansion: "Capacity increase at an existing site.",
  research_publication: "Major research publication or breakthrough.",
  patent: "Patent granted or filed.",
  regulatory_change: "Permit, regulation, or policy decision affecting sites.",
  executive_appointment: "CEO / leadership appointment or change.",
  production_change: "Production increase, shutdown, or line change.",
  "quota.warning": "Key crossed 80% of its hourly budget.",
  "quota.exhausted": "Key exhausted its hourly budget (429s follow).",
};

// News kinds are a separate axis from lifecycle EVENT_TYPES (above): they
// travel inside events.payload ({kind, ...news}) AND as type:event rows.
// This const is the closed vocabulary for both.
export const NEWS_EVENT_TYPES = [
  "funding",
  "acquisition",
  "ipo",
  "partnership",
  "product_launch",
  "facility_announcement",
  "facility_opening",
  "capacity_expansion",
  "research_publication",
  "patent",
  "regulatory_change",
  "executive_appointment",
  "production_change",
] as const;
export type NewsEventType = (typeof NEWS_EVENT_TYPES)[number];
export function isNewsEventType(t: unknown): t is NewsEventType {
  return typeof t === "string" && (NEWS_EVENT_TYPES as readonly string[]).includes(t);
}

export const PROPOSAL_STATUSES = ["pending", "approved", "rejected", "published"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const REVIEW_TIERS = ["A", "B", "C"] as const;
export type ReviewTier = (typeof REVIEW_TIERS)[number];

export interface Entity {
  id: string;
  type: EntityType;
  name: string;
  slug: string;
  aliases: string[];
  description: string;
  website: string;
  country: string;
  founded: number | null;
  status: string;
  categories: string[];
  subcategories?: string[];
  tags: string[];
  metrics: Record<string, unknown>;
  confidence: number;
  ai_adjacency_score: number | null;
  criticality_score?: number | null;
  visibility?: string;
  ticker?: string | null;
  // View-only joins (populated at serialize/read time, not stored on the row).
  sources?: Source[];
  relationships?: Relationship[];
  created_at: string;
  updated_at: string;
  last_researched_at: string | null;
  last_verified_at: string | null;
  next_research_at: string | null;
  overdue?: boolean | null;
}

export interface Source {
  id: string;
  type: SourceType;
  title: string;
  url: string;
  publisher: string;
  published_at: string | null;
  retrieved_at: string;
  content_hash: string;
  reliability: number;
}

export interface Claim {
  id: string;
  subject_entity_id: string;
  predicate: Predicate;
  object_entity_id: string | null;
  object_text: string | null;
  statement: string;
  confidence: number;
  verified: boolean;
  agent_id: string | null;
  source_ids: string[];
  sources?: {
    id?: string;
    title?: string;
    url?: string;
    type?: string;
    publisher?: string;
    published_at?: string | null;
    retrieved_at?: string | null;
    content_hash?: string;
    reliability?: number | null;
  }[];
  valid_from: string | null;
  valid_to: string | null;
  created_at: string;
}

export interface Relationship {
  id: string;
  subject_id: string;
  predicate: Predicate;
  object_id: string;
  agent_id?: string | null;
  confidence: number;
  verified: boolean;
  source_ids: string[];
  valid_from: string | null;
  valid_to: string | null;
  created_at: string;
}

export interface EventRecord {
  id: string;
  type: EventType;
  entity_id: string | null;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface Proposal {
  id: string;
  status: ProposalStatus;
  agent_id: string | null;
  research_type: string | null;
  payload: {
    entities?: Partial<Entity>[];
    relationships?: Partial<Relationship>[];
    claims?: Partial<Claim>[];
    sources?: Partial<Source>[];
    findings?: unknown[];
  };
  confidence: number | null;
  review_tier: ReviewTier;
  created_at: string;
  reviewed_at: string | null;
}

// Extensible taxonomy (spec §7): top-level categories with sub-area vocab.
// - `label` is the canonical display name (DB value stays a stable slug, so
//   renames like "optics" -> "Optical Infrastructure" need no migration).
// - `openVocabulary`: only emerging_technologies accepts free-form subs.
// - `legacy`: kept valid for already-stored rows; agents should prefer the
//   successor (e.g. cooling -> data_centers/cooling, construction ->
//   manufacturing). Unknown TOP-LEVEL values are still dropped at materialize
//   time; only subs under an open-vocabulary category pass through freely.
export interface TaxonomyNode {
  label: string;
  subcategories: string[];
  openVocabulary?: boolean;
  legacy?: boolean;
  successor?: string;
}
export const TAXONOMY: Record<string, TaxonomyNode> = {
  compute: {
    label: "Compute",
    subcategories: ["gpus", "cpus", "tpus", "ai_accelerators", "inference_chips", "training_hardware", "edge_compute", "neuromorphic_computing"],
  },
  semiconductors: {
    label: "Semiconductors",
    subcategories: ["chip_designers", "foundries", "semiconductor_equipment", "packaging", "testing", "lithography", "wafer_manufacturing", "specialty_materials"],
  },
  memory: {
    label: "Memory",
    subcategories: ["dram", "hbm", "nand", "storage", "memory_controllers"],
  },
  networking: {
    label: "Networking",
    subcategories: ["switches", "routers", "network_processors", "ethernet", "infiniband", "interconnect", "cabling"],
  },
  optics: {
    label: "Optical Infrastructure",
    subcategories: ["fiber_optics", "optical_transceivers", "lasers", "photonics", "optical_switches", "optical_components", "coherent_optics"],
  },
  data_centers: {
    label: "Data Centers",
    subcategories: ["hyperscale", "colocation", "developers", "cooling", "liquid_cooling", "hvac", "power_distribution", "backup_generation"],
  },
  energy: {
    label: "Energy",
    subcategories: ["generation", "renewable_energy", "natural_gas", "nuclear", "geothermal", "batteries", "energy_storage", "transmission", "grid_infrastructure"],
  },
  cloud: {
    label: "Cloud",
    subcategories: ["hyperscalers", "gpu_clouds", "inference_clouds", "infrastructure_providers", "managed_ai_infrastructure"],
  },
  ai_infrastructure_software: {
    label: "AI Software Infrastructure",
    subcategories: ["orchestration", "inference", "serving", "mlops", "vector_databases", "observability", "evaluation", "training_infrastructure"],
  },
  data: {
    label: "Data",
    subcategories: ["datasets", "data_marketplaces", "synthetic_data", "labeling", "data_pipelines", "web_scale_data", "proprietary_datasets"],
  },
  research: {
    label: "Research",
    subcategories: ["universities", "research_labs", "institutes", "academic_projects", "research_papers", "benchmarks", "open_research"],
  },
  robotics: {
    label: "Robotics",
    subcategories: ["humanoids", "industrial_robotics", "autonomous_vehicles", "drones", "embodied_ai", "robot_hardware"],
  },
  manufacturing: {
    label: "Manufacturing",
    subcategories: ["advanced_manufacturing", "machine_tools", "electronics_manufacturing", "industrial_automation", "precision_components"],
  },
  capital: {
    label: "Capital",
    subcategories: ["venture_capital", "private_equity", "public_markets", "government_funding", "infrastructure_financing"],
  },
  policy_institutions: {
    label: "Policy & Institutions",
    subcategories: ["governments", "regulators", "standards_organizations", "industry_associations", "public_research_programs"],
  },
  open_source: {
    label: "Open Source",
    subcategories: ["github_projects", "model_ecosystems", "developer_tooling", "ai_frameworks", "datasets", "protocols"],
  },
  emerging_technologies: {
    label: "Emerging Technologies",
    subcategories: ["photonic_computing", "quantum_computing", "silicon_photonics", "advanced_cooling", "new_memory_architectures", "alternative_compute", "novel_power", "advanced_packaging", "optical_interconnect", "edge_intelligence"],
    openVocabulary: true,
  },
  // Legacy values: valid for existing rows, not emitted by agents.
  construction: { label: "Construction", subcategories: [], legacy: true, successor: "manufacturing" },
  logistics: { label: "Logistics", subcategories: [], legacy: true, successor: "manufacturing" },
  cooling: { label: "Cooling", subcategories: [], legacy: true, successor: "data_centers" },
  materials: { label: "Materials", subcategories: [], legacy: true, successor: "manufacturing" },
};
export const TAXONOMY_CATEGORIES = Object.keys(TAXONOMY);
// Back-compat alias (same values, new name preferred in new code).
export const MVP_CATEGORIES = TAXONOMY_CATEGORIES;
export type MvpCategory = (typeof MVP_CATEGORIES)[number];

// Retired/alternate spellings -> canonical DB value.
export const CATEGORY_ALIASES: Record<string, string> = {
  optical_infrastructure: "optics",
  research_labs: "research",
  cloud_computing: "cloud",
  hyperscaler: "cloud",
  hyperscalers: "cloud",
  data_center: "data_centers",
  ai_software: "ai_infrastructure_software",
  ai_infra_software: "ai_infrastructure_software",
  policy: "policy_institutions",
  venture_capital: "capital",
  dataset: "data",
  manufacturing_industrial: "manufacturing",
  emerging: "emerging_technologies",
  emerging_tech: "emerging_technologies",
};

export function canonicalCategory(c: unknown): string | undefined {
  if (typeof c !== "string") return undefined;
  const v = CATEGORY_ALIASES[c] ?? c;
  return (TAXONOMY_CATEGORIES as readonly string[]).includes(v) ? v : undefined;
}
export function canonicalCategories(cats: unknown): string[] {
  if (!Array.isArray(cats)) return [];
  const out: string[] = [];
  for (const c of cats) {
    const v = canonicalCategory(c);
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}
// Sub-area validation: known subs pass; free-form passes ONLY under an
// open-vocabulary category (emerging_technologies), slugified.
export function canonicalSubcategories(cat: string, subs: unknown): string[] {
  if (!Array.isArray(subs)) return [];
  const node = TAXONOMY[cat];
  if (!node) return [];
  const out: string[] = [];
  for (const s of subs) {
    if (typeof s !== "string" || !s) continue;
    const slug = s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
    if (!slug) continue;
    if (node.subcategories.includes(slug) || node.subcategories.includes(s)) {
      const v = node.subcategories.includes(slug) ? slug : s;
      if (!out.includes(v)) out.push(v);
    } else if (node.openVocabulary && !out.includes(slug)) {
      out.push(slug);
    }
  }
  return out;
}
export function isEntityType(t: unknown): t is EntityType {
  return typeof t === "string" && (ENTITY_TYPES as readonly string[]).includes(t);
}
export function taxonomyLabel(cat: string): string {
  return TAXONOMY[cat]?.label ?? cat;
}
export * from "./billing";
export * from "./costs";
export * from "./brand";
export * from "./chains";
