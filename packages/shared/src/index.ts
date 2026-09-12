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

export const EVENT_TYPES = [
  "entity.created",
  "entity.updated",
  "claim.created",
  "claim.changed",
  "relationship.created",
  "relationship.removed",
  "source.added",
  "research.completed",
  "verification.completed",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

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
  tags: string[];
  metrics: Record<string, unknown>;
  confidence: number;
  ai_adjacency_score: number | null;
  ticker?: string | null;
  created_at: string;
  updated_at: string;
  last_researched_at: string | null;
  last_verified_at: string | null;
  next_research_at: string | null;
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
  sources?: { title?: string; url?: string; type?: string; publisher?: string; published_at?: string | null }[];
  valid_from: string | null;
  valid_to: string | null;
  created_at: string;
}

export interface Relationship {
  id: string;
  subject_id: string;
  predicate: Predicate;
  object_id: string;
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

// MVP taxonomy categories (PRD §7, §36, §38, §44:
// optics/compute/semiconductors/memory/networking/data_centers/energy +
// software/research/open_source/robotics + physical-world layers)
export const MVP_CATEGORIES = [
  "compute",
  "semiconductors",
  "memory",
  "networking",
  "optics",
  "data_centers",
  "energy",
  "ai_infrastructure_software",
  "research",
  "open_source",
  "robotics",
  "construction",
  "logistics",
  "cooling",
  "materials",
] as const;
export type MvpCategory = (typeof MVP_CATEGORIES)[number];
