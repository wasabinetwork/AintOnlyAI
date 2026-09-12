import { randomUUID } from "crypto";
import { eq, or } from "drizzle-orm";
import { db } from "../db";
import { proposals, agentRuns, entities, relationships, claims } from "../db/schema";
import { chatJSON, defaultModel } from "./llm";
import { webSearch, searchProvider, DEFAULT_EXCLUDED_DOMAINS } from "./search";
import { classifySource, publisherOf } from "./sources";
import { fetchByType } from "./connectors/index";
import { verifyProposal } from "./verify";
import { ENTITY_TYPES, TAXONOMY_CATEGORIES, isEntityType } from "@aintonlyai/shared";

const TYPE_LIST = ENTITY_TYPES.join(", ");
const CATEGORY_LIST = TAXONOMY_CATEGORIES.join(", ");

/** Best-effort ISO date parse for LLM/connector-provided source dates. */
export function parseSourceDate(v: unknown): string | undefined {
  if (typeof v !== "string" || !v) return undefined;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

const SYSTEM = `You are a meticulous research analyst building a knowledge graph of the companies, infrastructure, research, energy, capital, and systems behind the AI era. You only output valid JSON. Be precise and avoid hallucination; only assert what is supported by the provided sources.`;

interface ResearchPacket {
  entity: {
    name: string;
    type: string;
    description: string;
    website?: string;
    country?: string;
    founded?: number | null;
    categories: string[];
    subcategories?: string[];
    ticker?: string | null;
    // Facility/site fields (PRD §46 announcement workflow). Asked only when
    // relevant (facilities, data centers, energy projects); carried through
    // extraction into metrics and watched for capacity change events.
    site?: string;
    city?: string;
    coordinates?: string;
    capacity_mw?: number | null;
    capacity_status?: "announced" | "planned" | "operational" | null;
    construction_partners?: string[];
    power_suppliers?: string[];
    financing?: { amount?: string; round?: string; lenders?: string[] };
    // Investor lens (PRD vision Q5): how this entity benefits from AI
    // infrastructure spending without necessarily being an AI company.
    ai_revenue_exposure?: string;
  };
  relationships: {
    predicate: string;
    target_name: string;
    target_type: string;
    confidence: number;
    source_urls?: string[];
    valid_from?: string | null;
    valid_to?: string | null;
  }[];
  claims: {
    statement: string;
    predicate?: string;
    target_name?: string;
    // Literal object value when the claim's object is NOT an entity
    // (e.g. "100MW") — object_entity_id XOR object_text discipline.
    object_text?: string | null;
    confidence: number;
    source_url: string;
    source_title: string;
    source_date?: string;
    valid_from?: string | null;
    valid_to?: string | null;
  }[];
}

export async function researchEntity(name: string): Promise<{
  packet: ResearchPacket;
  sources: { url: string; title: string; snippet: string }[];
  connectorCounts: Record<string, number>;
}> {
  const provider = searchProvider();
  // Flywheel: when the subject already exists, feed its verified knowledge
  // back in so the LLM builds on (never duplicates) the graph and flags
  // contradictions instead of re-stating known facts.
  let knownContext = "";
  try {
    const slug = slugify(name);
    const [known] = await db
      .select()
      .from(entities)
      .where(or(eq(entities.slug, slug), eq(entities.id, slug)))
      .limit(1);
    if (known) {
      const [knownClaims, knownRels] = await Promise.all([
        db
          .select()
          .from(claims)
          .where(eq(claims.subjectEntityId, known.id))
          .limit(10),
        db
          .select()
          .from(relationships)
          .where(
            or(eq(relationships.subjectId, known.id), eq(relationships.objectId, known.id)),
          )
          .limit(15),
      ]);
      const verified = knownClaims.filter((c) => c.verified);
      knownContext =
        `\n\nKNOWN GRAPH CONTEXT for "${known.name}" (already in our database — do NOT re-propose these as new; extend them, and flag anything contradicting them):\n` +
        `Description: ${(known.description || "").slice(0, 600)}\n` +
        `Verified claims:\n${verified.map((c) => `- ${c.statement}`).join("\n") || "(none)"}\n` +
        `Known relationships:\n${knownRels.map((r) => `- ${r.subjectId} ${r.predicate} ${r.objectId}`).join("\n") || "(none)"}\n`;
    }
  } catch {
    knownContext = "";
  }
  const results = await webSearch(`${name} what they do AI infrastructure business`, 6, {
    excludeDomains: DEFAULT_EXCLUDED_DOMAINS,
  });
  // Typed connectors (SEC, GitHub, arXiv, OpenAlex, patents, Stack Exchange,
  // gov): pre-typed evidence that flows through extraction with provenance
  // intact instead of collapsing to "web".
  const { results: connResults, byConnector } = await fetchByType(name, 2);
  const connContext =
    connResults.length > 0
      ? `\n\nTYPED SOURCES (cite these URLs; each carries its source type — use sec_filing facts for financials, github for code, academic_paper for research claims, patent for IP, dev_community for practitioner evidence):\n` +
        connResults
          .map((r, i) => `TYPED ${i + 1} [${r.sourceType}] (${r.title} - ${r.url}):\n${r.content.slice(0, 800)}`)
          .join("\n\n")
      : "";
  // Second, ownership-angled pass: product-focused queries rarely surface
  // subsidiaries/acquisitions, so OWNS/ACQUIRED edges would otherwise never
  // be emitted even though the prompt allows them.
  const ownResults = await webSearch(`${name} subsidiaries acquisitions owns major shareholders`, 3).catch(
    () => [],
  );
  const context = results
    .map((r, i) => `SOURCE ${i + 1} (${r.title} - ${r.url}):\n${r.content.slice(0, 1200)}`)
    .join("\n\n");
  const ownContext =
    ownResults.length > 0
      ? `\n\nOWNERSHIP SOURCES (use these for OWNS / ACQUIRED / INVESTS_IN edges):\n` +
        ownResults
          .map((r, i) => `OWNERSHIP ${i + 1} (${r.title} - ${r.url}):\n${r.content.slice(0, 1200)}`)
          .join("\n\n")
      : "";

  const prompt = `Research the entity "${name}" for an AI-infrastructure knowledge graph.
${provider !== "none" ? `Use the sources below (prefer statements you can tie to a SOURCE URL).\n\n${context}${ownContext}${connContext}${knownContext}` : "Use your knowledge and provide plausible source URLs."}

Return JSON:
{
  "entity": { "name","type" (one of: ${TYPE_LIST}), "description", "website", "country", "founded" (number or null), "categories" (array of: ${CATEGORY_LIST}; prefer "cloud" over "data_centers" for hyperscalers/GPU clouds, never use legacy construction/logistics/cooling/materials for new rows), "subcategories" (array of sub-area slugs for the chosen categories, e.g. compute -> ["gpus"], data_centers -> ["hyperscale"]; free-form allowed ONLY under "emerging_technologies"), "ticker" (or null), plus ONLY for facility/data_center/energy_project/fab subjects: "site", "city", "coordinates", "capacity_mw" (number or null), "capacity_status" (announced|planned|operational or null), "construction_partners" (array), "power_suppliers" (array), "financing" ({amount, round, lenders}), plus for ANY subject "ai_revenue_exposure" (one line on how it benefits from AI infrastructure spending, or null) },
  "relationships": [ { "predicate" (SUPPLIES|USES|DEPENDS_ON|COMPETES_WITH|PARTNERS_WITH|OWNS|OPERATES|DEVELOPS|MANUFACTURES|INVESTS_IN|ACQUIRED|FUNDED_BY|ENABLES|USED_BY|CONSUMES), "target_name", "target_type" (one of: ${TYPE_LIST}), "confidence" (0-1) } ],
  Use CONSUMES whenever a data center, fab, or facility consumes electricity, power, water, or cooling from an energy/utility provider (e.g. "Equinix CONSUMES Constellation Energy"). Prefer CONSUMES over DEPENDS_ON for consumption flows.
  "claims": [ { "statement", "predicate" (optional, one of the predicates above), "target_name" (optional — the object ENTITY; omit when the object is a literal value), "object_text" (optional — literal object value like "100MW" when there is no target entity), "confidence" (0-1), "source_url", "source_title", "source_date" (publication date if known, or null), "valid_from"/"valid_to" (optional ISO dates bounding when the claim holds) } ],
  Relationships may carry "source_urls" (array), "valid_from", "valid_to" (optional).
}`;

  const packet = await chatJSON<ResearchPacket>({
    model: defaultModel("research"),
    role: "research",
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: prompt },
    ],
  });
  return {
    packet,
    sources: [
      ...results.map((r) => ({ url: r.url, title: r.title, snippet: r.content.slice(0, 300) })),
      ...connResults.map((r) => ({ url: r.url, title: r.title, snippet: r.content.slice(0, 300) })),
    ],
    connectorCounts: byConnector,
  };
}

export interface ResearchOutcome {
  proposalId: string;
  entityName: string;
  relationships: number;
  claims: number;
  agentRunId: string;
}

export interface ExtractionResult {
  entities: any[];
  relationships: any[];
  claims: any[];
  sources: any[];
  metrics: Record<string, unknown>;
  runId: string;
}

// Standalone Extraction stage (PRD §12): converts a research packet into
// slug-keyed entities/relationships/claims/sources plus structural metrics.
// Audited as its own agent_runs row (extraction-agent / packet_extraction).
export async function extractResearch(packet: ResearchPacket): Promise<ExtractionResult> {
  const runId = randomUUID();
  await db.insert(agentRuns).values({
    id: runId,
    agentId: "extraction-agent",
    type: "packet_extraction",
    status: "running",
    metrics: {},
  });
  try {
    const e = packet.entity;
    const mainSlug = slugify(e.name);

    const facilityMetrics: Record<string, unknown> = {};
    for (const k of [
      "site",
      "city",
      "coordinates",
      "capacity_mw",
      "capacity_status",
      "construction_partners",
      "power_suppliers",
      "financing",
      "ai_revenue_exposure",
    ] as const) {
      const v = (e as any)[k];
      if (v !== undefined && v !== null && v !== "") facilityMetrics[k] = v;
    }
    const entities: any[] = [
      {
        name: e.name,
        type: isEntityType(e.type) ? e.type : undefined,
        description: e.description,
        website: e.website ?? "",
        country: e.country ?? "",
        founded: e.founded ?? null,
        categories: e.categories ?? [],
        subcategories: e.subcategories ?? [],
        ticker: e.ticker ?? null,
        slug: mainSlug,
        confidence: 0.8,
        metrics: facilityMetrics,
      },
    ];
    const relationships: any[] = [];
    const claims: any[] = [];
    const srcList: any[] = [];

    for (const r of packet.relationships ?? []) {
      const tSlug = slugify(r.target_name);
      if (!entities.find((x) => x.slug === tSlug)) {
        // Invalid target types are left untyped: materialize skips untyped
        // stubs instead of defaulting them to "company".
        entities.push({
          name: r.target_name,
          ...(isEntityType(r.target_type) ? { type: r.target_type } : {}),
          slug: tSlug,
          confidence: 0.5,
        });
      }
      relationships.push({
        subject_slug: mainSlug,
        object_slug: tSlug,
        predicate: r.predicate,
        confidence: r.confidence ?? 0.6,
        ...(r.source_urls?.length ? { source_urls: r.source_urls } : {}),
        ...(r.valid_from ? { valid_from: r.valid_from } : {}),
        ...(r.valid_to ? { valid_to: r.valid_to } : {}),
      });
    }

    for (const c of packet.claims ?? []) {
      const srcUrl = c.source_url;
      const exists = srcList.find((s) => s.url === srcUrl);
      if (srcUrl && !exists) {
        srcList.push({
          url: srcUrl,
          title: c.source_title ?? "",
          type: classifySource(srcUrl, c.source_title ?? ""),
          publisher: publisherOf(srcUrl),
          published_at: parseSourceDate(c.source_date),
        });
      }
      const tSlug = c.target_name ? slugify(c.target_name) : undefined;
      if (tSlug && !entities.find((x) => x.slug === tSlug)) {
        entities.push({ name: c.target_name!, slug: tSlug, confidence: 0.5 });
      }
      claims.push({
        subject_slug: mainSlug,
        object_slug: tSlug,
        predicate: c.predicate ?? "ENABLES",
        statement: c.statement,
        confidence: c.confidence ?? 0.6,
        source_urls: srcUrl ? [srcUrl] : [],
        ...(c.object_text ? { object_text: c.object_text } : {}),
        ...(c.valid_from ? { valid_from: c.valid_from } : {}),
        ...(c.valid_to ? { valid_to: c.valid_to } : {}),
      });
    }

    const byType: Record<string, number> = {};
    for (const x of entities) byType[x.type ?? "unknown"] = (byType[x.type ?? "unknown"] ?? 0) + 1;
    const confs = [...entities, ...relationships, ...claims]
      .map((x) => Number(x.confidence ?? 0.5))
      .filter((n) => Number.isFinite(n));
    const metrics = {
      entities: entities.length,
      relationships: relationships.length,
      claims: claims.length,
      sources: srcList.length,
      byType,
      avgConfidence: confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : 0,
    };
    await db
      .update(agentRuns)
      .set({ status: "finished", finishedAt: new Date(), metrics })
      .where(eq(agentRuns.id, runId));
    return { entities, relationships, claims, sources: srcList, metrics, runId };
  } catch (err) {
    await db
      .update(agentRuns)
      .set({ status: "failed", finishedAt: new Date(), metrics: { error: String(err) } })
      .where(eq(agentRuns.id, runId));
    throw err;
  }
}

export async function runResearch(name: string): Promise<ResearchOutcome> {
  const runId = randomUUID();
  await db.insert(agentRuns).values({
    id: runId,
    agentId: "research-agent",
    type: "company_deep_research",
    status: "running",
    metrics: { entity: name },
  });

  try {
    const { packet, connectorCounts } = await researchEntity(name);
    const entityName = packet.entity.name;
    const { entities, relationships, claims, sources, metrics } =
      await extractResearch(packet);

    const [row] = await db
      .insert(proposals)
      .values({
        agentId: "research-agent",
        researchType: "company_deep_research",
        payload: { entity_hint: name, entities, relationships, claims, sources, metrics },
        confidence: "0.8",
        reviewTier: "C",
      })
      .returning({ id: proposals.id });

    // Verification runs in the background: advisory only, never publishes.
    // The detail page shows "pending" until its verdict lands on the payload.
    verifyProposal(row.id).catch((e) =>
      console.error(`[verify] background verification failed for ${row.id}:`, e),
    );

    await db
      .update(agentRuns)
      .set({ status: "finished", finishedAt: new Date(), metrics: { proposal_id: row.id, relationships: relationships.length, claims: claims.length, connectors: connectorCounts } })
      .where(eq(agentRuns.id, runId));

    return { proposalId: row.id, entityName, relationships: relationships.length, claims: claims.length, agentRunId: runId };
  } catch (err) {
    await db.update(agentRuns).set({ status: "failed", finishedAt: new Date(), metrics: { error: String(err) } }).where(eq(agentRuns.id, runId));
    throw err;
  }
}

export interface CandidateEntity {
  name: string;
  type: string;
  reason: string;
}

export async function runDiscovery(
  vertical: string,
): Promise<{ candidates: CandidateEntity[]; runId: string }> {
  const runId = randomUUID();
  await db.insert(agentRuns).values({
    id: runId,
    agentId: "discovery-agent",
    type: "vertical_discovery",
    status: "running",
    metrics: { vertical },
  });
  try {
    const prompt = `List 8-12 specific companies, labs, projects, facilities, funds, programs, people, standards, or investments that are part of the "${vertical}" layer of the AI industrial stack but are NOT typically thought of as "AI companies" (e.g. component suppliers, equipment makers, energy/fiber/cooling providers, fabs, data-center sites, infrastructure funds, government programs).
Return JSON: { "candidates": [ { "name", "type" (one of: ${TYPE_LIST}), "reason" } ] }`;
    const data = await chatJSON<{ candidates: CandidateEntity[] }>({
      model: defaultModel("discovery"),
      role: "discovery",
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: prompt },
      ],
    });
    const candidates = data.candidates ?? [];
    await db
      .update(agentRuns)
      .set({
        status: "finished",
        finishedAt: new Date(),
        metrics: { vertical, count: candidates.length },
      })
      .where(eq(agentRuns.id, runId));
    return { candidates, runId };
  } catch (err) {
    await db
      .update(agentRuns)
      .set({ status: "failed", finishedAt: new Date(), metrics: { vertical, error: String(err) } })
      .where(eq(agentRuns.id, runId));
    throw err;
  }
}
