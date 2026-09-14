import type { EntityRow, SourceRow, ClaimRow, RelationshipRow, EventRow } from "../db/schema";

export function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isNaN(n) ? null : n;
}

function iso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

export const DATASET_LICENSE = "CC-BY-4.0 (Data: AintOnlyAI https://aintonlyai.world)";

export function serializeEntity(e: EntityRow) {
  return {
    id: e.id,
    license: DATASET_LICENSE,
    type: e.type,
    name: e.name,
    slug: e.slug,
    aliases: e.aliases,
    description: e.description,
    website: e.website,
    country: e.country,
    founded: e.founded,
    status: e.status,
    categories: e.categories,
    subcategories: (e as any).subcategories ?? [],
    tags: e.tags,
    metrics: e.metrics,
    confidence: num(e.confidence),
    ai_adjacency_score: e.aiAdjacencyScore,
    criticality_score: (e as any).criticalityScore ?? null,
    visibility: (e as any).visibility ?? "public",
    ticker: e.ticker,
    created_at: iso(e.createdAt),
    updated_at: iso(e.updatedAt),
    last_researched_at: iso(e.lastResearchedAt),
    last_verified_at: iso(e.lastVerifiedAt),
    next_research_at: iso(e.nextResearchAt),
    overdue:
      e.nextResearchAt != null ? new Date(e.nextResearchAt).getTime() < Date.now() : null,
  };
}

export function serializeSource(s: SourceRow) {
  return {
    id: s.id,
    type: s.type,
    title: s.title,
    url: s.url,
    publisher: s.publisher,
    published_at: iso(s.publishedAt),
    retrieved_at: iso(s.retrievedAt),
    content_hash: s.contentHash,
    reliability: num(s.reliability),
  };
}

export function serializeClaim(c: ClaimRow) {
  return {
    id: c.id,
    subject_entity_id: c.subjectEntityId,
    predicate: c.predicate,
    object_entity_id: c.objectEntityId,
    object_text: c.objectText,
    statement: c.statement,
    confidence: num(c.confidence),
    verified: c.verified,
    agent_id: c.agentId,
    source_ids: c.sourceIds,
    valid_from: iso(c.validFrom),
    valid_to: iso(c.validTo),
    created_at: iso(c.createdAt),
  };
}

export function serializeRelationship(r: RelationshipRow) {
  return {
    id: r.id,
    subject_id: r.subjectId,
    predicate: r.predicate,
    object_id: r.objectId,
    agent_id: (r as any).agentId ?? null,
    confidence: num(r.confidence),
    verified: r.verified,
    source_ids: r.sourceIds,
    valid_from: iso(r.validFrom),
    valid_to: iso(r.validTo),
    created_at: iso(r.createdAt),
  };
}

export function serializeEvent(ev: EventRow) {
  return {
    id: ev.id,
    type: ev.type,
    entity_id: ev.entityId,
    payload: ev.payload,
    created_at: iso(ev.createdAt),
  };
}
