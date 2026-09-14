import { eq, or } from "drizzle-orm";
import { db } from "../db";
import { proposals, entities, relationships, claims } from "../db/schema";
import { startRun, finishRun, failRun } from "./runs";
import { chatJSON, defaultModel } from "./llm";
import { webSearch, searchProvider, DEFAULT_EXCLUDED_DOMAINS } from "./web-search";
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
    tags?: string[];
    aliases?: string[];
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
    products?: string[];
    markets_served?: string | null;
    leadership?: { name: string; role: string }[];
    financials?: { revenue?: string; funding_rounds?: string; investors?: string[] } | null;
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
  connectorDetails: Record<string, { count: number; ms: number; error?: string }>;
  searchDiscovered: number;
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
  const {
    results: connResults,
    byConnector,
    details: connectorDetails,
  } = await fetchByType(name, 2);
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

Answer these questions with sourced claims where the evidence exists — omit (do NOT invent) what the sources don't support:
1. What does it do / what products does it make? (emit key products in "products")
2. Who are its customers? (USES / USED_BY edges + claims)
3. Who supplies it, and what technologies does it depend on? (SUPPLIES / DEPENDS_ON edges)
4. What markets does it serve? (one line in "markets_served")
5. Who leads it? (CEO/founders in "leadership"; only if sourced)
6. Financials? ("financials": {revenue, funding_rounds, investors} — only if sourced, with source_urls)
7. What facilities does it operate, and what RECENT developments (last 12 months) occurred? (facility fields + dated claims)

Return JSON:
{
  "entity": { "name","type" (one of: ${TYPE_LIST}), "aliases" (legal-name variants, abbreviations, ticker symbols — e.g. ["Applied Optoelectronics Inc.", "AAOI"]), "description", "website", "country", "founded" (number or null), "categories" (array of: ${CATEGORY_LIST}; prefer "cloud" over "data_centers" for hyperscalers/GPU clouds, never use legacy construction/logistics/cooling/materials for new rows), "subcategories" (array of sub-area slugs for the chosen categories, e.g. compute -> ["gpus"], data_centers -> ["hyperscale"]; free-form allowed ONLY under "emerging_technologies"), "ticker" (or null), "products" (array of product names, if any), "markets_served" (one line or null), "leadership" (array of {name, role} sourced, or []), "financials" ({revenue, funding_rounds, investors} or null), plus ONLY for facility/data_center/energy_project/fab subjects: "site", "city", "coordinates", "capacity_mw" (number or null), "capacity_status" (announced|planned|operational or null), "construction_partners" (array), "power_suppliers" (array), "financing" ({amount, round, lenders}), plus for ANY subject "ai_revenue_exposure" (one line on how it benefits from AI infrastructure spending, or null), plus when evidenced: "switching_cost" (one line on what it costs customers to switch away), "lead_time_days" (number or null: typical fulfillment/lead time), "market_share_pct" (number or null: estimated share of its niche) },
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
    connectorDetails,
    searchDiscovered: results.length + ownResults.length + connResults.length,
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
// Identity fuel for duplicate detection (§23): legal-suffix variants,
// ticker, domain host, and LLM-supplied abbreviations, deduplicated.
export function deriveAliases(name: string, ticker?: string | null, website?: string): string[] {
  const out: string[] = [];
  const stripped = name
    .replace(/\s+(Inc|Incorporated|Corp|Corporation|LLC|Ltd|Limited|Co|Company|GmbH|AG|S\.?A\.?|SAS|BV|Pte|KK|PLC)\.?$/i, "")
    .trim();
  if (stripped && stripped.toLowerCase() !== name.toLowerCase()) out.push(stripped);
  if (ticker) out.push(ticker);
  try {
    const host = new URL(website ?? "").hostname.replace(/^www\./, "").toLowerCase();
    if (host) out.push(host);
  } catch {
    // no website, no host alias
  }
  return [...new Set(out)].slice(0, 8);
}

export async function extractResearch(
  packet: ResearchPacket,
  parentRunId?: string,
): Promise<ExtractionResult> {
  const runId = await startRun("extraction-agent", "packet_extraction", {
    task: `extract packet for ${packet.entity?.name ?? "unknown"}`,
    parent_run_id: parentRunId,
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
      "products",
      "markets_served",
      "leadership",
      "financials",
      "switching_cost",
      "lead_time_days",
      "market_share_pct",
    ] as const) {
      const v = (e as any)[k];
      if (v === undefined || v === null || v === "") continue;
      if (Array.isArray(v) && v.length === 0) continue;
      facilityMetrics[k] = v;
    }
    const entities: any[] = [
      {
        name: e.name,
        aliases: [...new Set([...(e.aliases ?? []), ...deriveAliases(e.name, e.ticker, e.website)])],
        type: isEntityType(e.type) ? e.type : undefined,
        description: e.description,
        website: e.website ?? "",
        country: e.country ?? "",
        founded: e.founded ?? null,
        categories: e.categories ?? [],
        tags: e.tags ?? [],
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
    // Spec-literal metrics[]: measured facts with units + provenance, derived
    // from the packet's quantitative fields (capacity, financing, counts).
    const facts: { name: string; value: unknown; unit?: string }[] = [];
    const fm = facilityMetrics as Record<string, unknown>;
    if (typeof fm.capacity_mw === "number") facts.push({ name: "capacity_mw", value: fm.capacity_mw, unit: "MW" });
    if (fm.financing && typeof fm.financing === "object") {
      for (const [k, v] of Object.entries(fm.financing as Record<string, unknown>)) {
        if (v !== undefined && v !== null && v !== "") facts.push({ name: `financing.${k}`, value: v });
      }
    }
    const metrics = {
      entities: entities.length,
      relationships: relationships.length,
      claims: claims.length,
      sources: srcList.length,
      byType,
      avgConfidence: confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : 0,
      facts,
      proposed: {
        entities: entities.length,
        relationships: relationships.length,
        claims: claims.length,
        sources: srcList.length,
      },
    };
    await finishRun(runId, metrics);
    return { entities, relationships, claims, sources: srcList, metrics, runId };
  } catch (err) {
    await failRun(runId, { error: String(err), step_failed: "extract" });
    throw err;
  }
}

export async function runResearch(name: string): Promise<ResearchOutcome> {
  const runId = await startRun("research-agent", "company_deep_research", {
    task: `deep research ${name}`,
    role: "research",
    entity: name,
  });

  try {
    const { packet, connectorCounts, connectorDetails, searchDiscovered } = await researchEntity(name);
    const entityName = packet.entity.name;
    const { entities, relationships, claims, sources, metrics } = await extractResearch(packet, runId);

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

    await finishRun(runId, {
      proposal_id: row.id,
      search_discovered: searchDiscovered,
      sources_accepted: sources.length,
      proposed: {
        entities: entities.length,
        relationships: relationships.length,
        claims: claims.length,
        sources: sources.length,
      },
      connectors: connectorCounts,
      connector_details: connectorDetails,
    });

    return { proposalId: row.id, entityName, relationships: relationships.length, claims: claims.length, agentRunId: runId };
  } catch (err) {
    await failRun(runId, { entity: name, error: String(err), step_failed: "research" });
    throw err;
  }
}

export interface CandidateEntity {
  name: string;
  type: string;
  reason: string;
  evidence_urls?: string[];
}

// Enrichment agent (spec §12): fills tags, categories, products,
// competitors, suppliers, technologies, geography, and financials for an
// existing entity. Proposal-gated — approving merges tags/metrics/rels;
// nothing writes in place.
export async function runEnrich(
  slug: string,
): Promise<{ proposalId: string; entityName: string; runId: string }> {
  const runId = await startRun("enrichment-agent", "entity_enrichment", {
    task: `enrich ${slug}`,
    role: "research",
    slug,
  });
  try {
    const [entity] = await db
      .select()
      .from(entities)
      .where(or(eq(entities.slug, slug), eq(entities.id, slug)))
      .limit(1);
    if (!entity) throw new Error("entity not found");
    const [entityClaims, entityRels] = await Promise.all([
      db.select().from(claims).where(eq(claims.subjectEntityId, entity.id)).limit(12),
      db
        .select()
        .from(relationships)
        .where(or(eq(relationships.subjectId, entity.id), eq(relationships.objectId, entity.id)))
        .limit(15),
    ]);
    const hits = await webSearch(`${entity.name} competitors suppliers products funding geography`, 5, {
      excludeDomains: DEFAULT_EXCLUDED_DOMAINS,
    }).catch(() => []);
    const ctx = hits.map((r, i) => `SOURCE ${i + 1} (${r.title} - ${r.url}):\n${r.content.slice(0, 800)}`).join("\n\n");
    const prompt = `Enrich this knowledge-graph entity with structured metadata. Only assert what the sources support; omit the rest.
Entity: ${entity.name} (${entity.type}) — ${entity.description}
Existing categories: ${(entity.categories ?? []).join(", ")} | tags: ${(entity.tags ?? []).join(", ")}
Verified claims: ${entityClaims.filter((c) => c.verified).map((c) => `- ${c.statement}`).join("\n") || "(none)"}
Known relationships: ${entityRels.map((r) => `${r.subjectId} ${r.predicate} ${r.objectId}`).join("; ") || "(none)"}
${ctx ? `Sources:\n${ctx}` : "(no live sources — use knowledge, keep confidence low)"}

Return JSON in research-packet shape:
{
  "entity": { "name": "${entity.name.replace(/"/g, "")}", "type": "${entity.type}", "description": "${(entity.description ?? "").slice(0, 200).replace(/"/g, "")}", "categories": [additional canonical categories from: ${CATEGORY_LIST} — repeat existing ones too], "tags": [lowercase topic tags, e.g. "hyperscaler", "liquid-cooling"], "products": [product names], "markets_served": "...", "leadership": [{"name","role"}], "financials": {"revenue": "...", "funding_rounds": "...", "investors": [...]}, "supplier_names": ["..."], "technology_names": ["..."], "geography": ["countries/regions of operation"] },
  "relationships": [ { "predicate": "COMPETES_WITH", "target_name": "<competitor>", "target_type": "company", "confidence": 0.6 } ],
  "claims": [ { "statement": "<sourced enrichment fact>", "confidence": 0.6, "source_url": "<url>", "source_title": "<title>" } ]
}`;
    const packet = await chatJSON<ResearchPacket>({
      model: defaultModel("research"),
      role: "research",
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: prompt },
      ],
    });
    // Guard: never let enrichment narrow curated categories — union.
    packet.entity.categories = [...new Set([...(entity.categories ?? []), ...(packet.entity.categories ?? [])])];
    packet.entity.tags = [...new Set([...(entity.tags ?? []), ...(packet.entity.tags ?? [])])];
    for (const k of ["supplier_names", "technology_names", "geography"] as const) {
      const v = (packet.entity as any)[k];
      if (v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0)) {
        (packet.entity as any).metrics = { ...((packet.entity as any).metrics ?? {}), [k]: v };
      }
    }
    const { entities: ents, relationships: rels, claims: clms, sources } = await extractResearch(packet, runId);
    // extractResearch maps packet.entity.metrics? No — facility fields only.
    // Merge enrichment metrics explicitly.
    const extraMetrics = (packet.entity as any).metrics ?? {};
    if (Object.keys(extraMetrics).length > 0 && ents[0]) {
      ents[0].metrics = { ...(ents[0].metrics ?? {}), ...extraMetrics };
    }
    const [row] = await db
      .insert(proposals)
      .values({
        agentId: "enrichment-agent",
        researchType: "entity_enrichment",
        payload: { entity_hint: entity.name, entities: ents, relationships: rels, claims: clms, sources },
        confidence: "0.7",
        reviewTier: "B",
      })
      .returning({ id: proposals.id });
    verifyProposal(row.id).catch((e) =>
      console.error(`[verify] background verification failed for ${row.id}:`, e),
    );
    await finishRun(runId, {
      proposal_id: row.id,
      entity: entity.slug,
      search_discovered: hits.length,
      sources_accepted: sources.length,
      proposed: {
        entities: ents.length,
        relationships: rels.length,
        claims: clms.length,
        sources: sources.length,
      },
    });
    return { proposalId: row.id, entityName: entity.name, runId };
  } catch (err) {
    await failRun(runId, { slug, error: String(err), step_failed: "enrich" });
    throw err;
  }
}

export async function runDiscovery(
  vertical: string,
): Promise<{ candidates: CandidateEntity[]; runId: string }> {
  const runId = await startRun("discovery-agent", "vertical_discovery", {
    task: `discover ${vertical}`,
    role: "discovery",
    vertical,
  });
  try {
    // Grounded discovery: seed the LLM with live search + typed-connector
    // evidence so candidates are verifiable, not model-known.
    const [searchHits, conn] = await Promise.all([
      webSearch(`${vertical} AI infrastructure suppliers companies facilities`, 5, {
        excludeDomains: DEFAULT_EXCLUDED_DOMAINS,
      }).catch(() => []),
      fetchByType(vertical, 1).catch(() => ({ results: [], byConnector: {}, details: {} })),
    ]);
    const groundCtx =
      searchHits.length + conn.results.length > 0
        ? `\n\nGROUNDING (prefer candidates appearing here; cite their URLs in evidence_urls):\n` +
          searchHits.map((r) => `- ${r.title} (${r.url})`).join("\n") +
          conn.results.map((r) => `\n- [${r.sourceType}] ${r.title} (${r.url})`).join("")
        : "";
    const prompt = `List 8-12 specific companies, labs, projects, facilities, funds, programs, people, standards, or investments that are part of the "${vertical}" layer of the AI industrial stack but are NOT typically thought of as "AI companies" (e.g. component suppliers, equipment makers, energy/fiber/cooling providers, fabs, data-center sites, infrastructure funds, government programs).${groundCtx}
List ONLY entities you can tie to a verifiable public source (company site, filing, paper, repo, reputable press). Omit anything you cannot evidence.
Return JSON: { "candidates": [ { "name", "type" (one of: ${TYPE_LIST}), "reason", "evidence_urls" (1-3 URLs backing this candidate) } ] }`;
    const data = await chatJSON<{ candidates: CandidateEntity[] }>({
      model: defaultModel("discovery"),
      role: "discovery",
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: prompt },
      ],
    });
    const candidates = data.candidates ?? [];
    // Persist as a discovery proposal (never ephemeral): candidates become
    // stub entity rows on approve; ones already in the DB are flagged so the
    // reviewer skips them. Verification runs in the background as usual.
    const existingRows = await db.select({ slug: entities.slug, name: entities.name }).from(entities);
    const existSlugs = new Set(existingRows.map((r) => r.slug));
    const existNames = new Set(existingRows.map((r) => r.name.toLowerCase()));
    const candEntities = candidates.map((cd) => {
      const slug = slugify(cd.name);
      return {
        name: cd.name,
        slug,
        type: isEntityType(cd.type) ? cd.type : undefined,
        description: cd.reason ?? "",
        confidence: 0.5,
        in_db: existSlugs.has(slug) || existNames.has(cd.name.toLowerCase()),
      };
    });
    const candSources = [...new Set(candidates.flatMap((cd) => cd.evidence_urls ?? []))]
      .filter((u) => typeof u === "string" && u.startsWith("http"))
      .slice(0, 30)
      .map((u) => ({ url: u, title: "", type: classifySource(u) }));
    const [propRow] = await db
      .insert(proposals)
      .values({
        agentId: "discovery-agent",
        researchType: "vertical_discovery",
        payload: { vertical, entities: candEntities, relationships: [], claims: [], sources: candSources },
        confidence: "0.6",
        reviewTier: "B",
      })
      .returning({ id: proposals.id });
    verifyProposal(propRow.id).catch((e) =>
      console.error(`[verify] background verification failed for ${propRow.id}:`, e),
    );
    const inDb = candEntities.filter((c) => c.in_db).length;
    const evidenced = candidates.filter((c) => (c.evidence_urls ?? []).length > 0).length;
    await finishRun(runId, {
      vertical,
      count: candidates.length,
      proposal_id: propRow.id,
      search_discovered: searchHits.length + conn.results.length,
      sources_accepted: candSources.length,
      proposed: { entities: candEntities.length },
      in_db: inDb,
      new: candidates.length - inDb,
      evidenced,
    });
    return { candidates, runId };
  } catch (err) {
    await failRun(runId, { vertical, error: String(err), step_failed: "discovery" });
    throw err;
  }
}
