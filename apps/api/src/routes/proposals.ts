import { Hono } from "hono";
import { eq, and, desc, inArray, or, sql } from "drizzle-orm";
import { randomUUID } from "crypto";
import { db } from "../db";
import { proposals, entities, relationships, claims, sources, agentRuns, changeEvents } from "../db/schema";
import { emitEvent } from "../lib/events";
import { agentAuth } from "../lib/auth";
import { resolveSourceType, publisherOf, reliabilityFor, normalizeUrl, contentHashFor, hostOf } from "../lib/sources";
import { refreshAdjacency } from "../lib/adjacency";
import { refreshCriticality } from "../lib/criticality";
import { nextResearchDate } from "../lib/freshness";

export { normalizeUrl, contentHashFor };
import { ensureSchemaColumns } from "./browse";
import {
  isEntityType,
  canonicalPredicate,
  canonicalCategories,
  canonicalSubcategories,
  isNewsEventType,
} from "@aintonlyai/shared";


// Canonical taxonomy comes from @aintonlyai/shared (TAXONOMY +
// canonicalCategories/canonicalSubcategories): aliases resolve retired names,
// unknown top-level values are dropped (original payload stays intact on the
// proposal row for reviewer inspection), and free-form sub-areas pass only
// under open-vocabulary categories (emerging_technologies).
const isStubRow = (row: { confidence: unknown; description: unknown; categories: unknown }) =>
  Number(row.confidence) < 0.6 &&
  !row.description &&
    (!Array.isArray(row.categories) || row.categories.length === 0);

export const proposalsRouter = new Hono();

// Persist the materialize report onto the proposal (surgical jsonb_set, same
// pattern as verify): rejected/dropped counts survive the HTTP response and
// feed the trace view (§29).
export async function attachMaterializeReport(
  id: string,
  report: { entities: number; relationships: number; dropped: unknown[] },
): Promise<void> {
  await db.execute(sql`
    UPDATE proposals SET
      payload = jsonb_set(payload, '{materialize_report}', (${JSON.stringify({
        ...report,
        at: new Date().toISOString(),
      })}::jsonb))
    WHERE id = (${id}::uuid)
  `);
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

// Honest temporality: a valid_from/to the payload can't date-parse (or never
// states) stays NULL — never the materialize timestamp.
export function parseValidDate(v: unknown): Date | null {
  if (typeof v !== "string" || !v) return null;
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? null : t;
}

// Materialize a proposal's payload into the canonical DB.
// Accepts agent-style payloads: entities/relationships/claims referenced by slug,
// and claims/sources carrying URLs (sources are created on the fly).
export async function materialize(payload: any, opts?: { agentId?: string | null }) {
  await ensureSchemaColumns();
  // Step 0. Summary proposals (entity_summary): merge staged metrics into the
  // target row. This runs only on approve — the publish path — never on
  // composition, so the §13 invariant holds.
  if (payload?.summary_for_slug && payload?.metrics && typeof payload.metrics === "object") {
    const [target] = await db
      .select()
      .from(entities)
      .where(eq(entities.slug, payload.summary_for_slug))
      .limit(1);
    if (target) {
      const merged = { ...((target.metrics ?? {}) as Record<string, unknown>) };
      for (const [k, v] of Object.entries(payload.metrics)) {
        if (v === undefined || v === null || v === "") continue;
        if (JSON.stringify((merged as any)[k]) !== JSON.stringify(v)) {
          await db
            .insert(changeEvents)
            .values({
              entityId: target.id,
              field: `metrics.${k}`,
              oldValue: (merged as any)[k] ?? null,
              newValue: v as any,
              confidence: "0.8",
            });
        }
        (merged as any)[k] = v;
      }
      await db.update(entities).set({ metrics: merged }).where(eq(entities.id, target.id));
      await emitEvent("entity.updated", target.id, { summary_applied: true });
    }
  }
  const idBySlug = new Map<string, string>();
  const usedIds = new Set<string>();
  // Change-event ids created this run, keyed for source backfill once claim
  // source ids exist (sources are created after entities).
  const touchedEvents: { eventId: string; slug: string }[] = [];
  const recordChange = async (
    entityId: string,
    slug: string,
    field: string,
    oldV: unknown,
    newV: unknown,
    confidence?: unknown,
  ) => {
    const [row] = await db
      .insert(changeEvents)
      .values({
        entityId,
        field,
        oldValue: oldV as string,
        newValue: newV as string,
        confidence: String(confidence ?? "0.5"),
      })
      .returning({ id: changeEvents.id });
    if (row) touchedEvents.push({ eventId: row.id, slug });
    return row?.id;
  };

  // 1. entities
  // Unknown types are REJECTED (never defaulted to "company"); categories are
  // filtered to the canonical MVP taxonomy. Existing low-confidence stubs
  // (empty description + empty categories) are enriched in place instead of
  // skipped, so re-research actually improves them. Rows landing from a
  // verification-verdict=verified proposal get lastVerifiedAt stamped.
  const verifiedBatch = (payload as any)?.verification?.verdict === "verified";
  // Declared types by slug, so relationship/claim targets referenced but not
  // listed in `entities` inherit their real type instead of a default.
  const typeBySlug = new Map<string, string>();
  for (const e of payload?.entities ?? []) {
    if (!e?.name || !isEntityType(e?.type)) continue;
    typeBySlug.set(e.slug ?? slugify(e.name), e.type);
  }
  for (const e of payload?.entities ?? []) {
    if (!e?.name) continue;
    const slug = e.slug ?? slugify(e.name);
    if (idBySlug.has(slug)) continue;
    if (!isEntityType(e.type)) continue;
    const categories = canonicalCategories(e.categories);
    const values = {
      type: e.type,
      name: e.name,
      aliases: e.aliases ?? [],
      description: e.description ?? "",
      website: e.website ?? "",
      country: e.country ?? "",
      founded: e.founded ?? null,
      status: e.status ?? "active",
      categories,
      subcategories: categories.flatMap((c) => canonicalSubcategories(c, e.subcategories)),
      tags: e.tags ?? [],
      metrics: e.metrics ?? {},
      confidence: String(e.confidence ?? "0.5"),
      aiAdjacencyScore: e.ai_adjacency_score ?? null,
      ticker: e.ticker ?? null,
      visibility: e.visibility === "private" ? "private" : "public",
      orgId: typeof e.org_id === "string" && e.org_id ? e.org_id : null,
      lastVerifiedAt: verifiedBatch ? new Date() : undefined,
      lastResearchedAt: new Date(),
      nextResearchAt: nextResearchDate(e.ai_adjacency_score ?? null, {
        type: e.type,
        ticker: e.ticker ?? null,
        status: e.status ?? "active",
      }),
      updatedAt: new Date(),
    };
    let [existing] = await db
      .select()
      .from(entities)
      .where(eq(entities.slug, slug))
      .limit(1);
    // Exact-identity fallback (§23): slug miss → alias / ticker / domain-host
    // keys before creating a new row, so "AAOI" lands on Applied
    // Optoelectronics instead of forking.
    if (!existing) {
      const aliasKeys = [...new Set([...(e.aliases ?? []), e.name].filter(Boolean))].slice(0, 8);
      const host = hostOf(e.website ?? "");
      const keyConds = [
        ...aliasKeys.map((k) => sql`${entities.aliases} @> to_jsonb(ARRAY[${k}])`),
        ...(e.ticker ? [eq(entities.ticker, e.ticker)] : []),
        ...(host ? [sql`lower(${entities.website}) LIKE ${`%${host}%`}`] : []),
      ];
      if (keyConds.length > 0) {
        const [hit] = await db
          .select()
          .from(entities)
          .where(or(...keyConds))
          .limit(1);
        if (hit) {
          existing = hit;
          await emitEvent("entity.updated", hit.id, { identity_matched: slug });
        }
      }
    }
    if (existing) {
      idBySlug.set(slug, existing.id);
      if (isStubRow(existing) && (values.description || categories.length > 0)) {
        await db.update(entities).set(values).where(eq(entities.id, existing.id));
        // Stub enrichment is a real transition: record what filled in.
        if (!existing.description && values.description) {
          const eventId = await recordChange(existing.id, slug, "description", "", values.description, values.confidence);
          if (eventId) touchedEvents.push({ eventId, slug });
        }
        if ((existing.categories ?? []).length === 0 && categories.length > 0) {
          const eventId = await recordChange(existing.id, slug, "categories", [], categories, values.confidence);
          if (eventId) touchedEvents.push({ eventId, slug });
        }
        await emitEvent("entity.updated", existing.id, { name: e.name, enriched: true });
      } else if (
        !isStubRow(existing) &&
        (existing.description || (existing.categories ?? []).length > 0)
      ) {
        // Change detection: record transitions of previously-curated fields,
        // including facility capacity/status (PRD §46: the 100→140MW event).
        // Curated descriptions can now be corrected too (longer-new-wins),
        // with every transition preserved as an event — never blindly merged.
        const watched: [string, unknown, unknown][] = [
          ["website", existing.website, values.website],
          ["country", existing.country, values.country],
          // Identity/audit fields (§24): ticker, status, founded, and name
          // corrections are first-class transitions, rewindable via history.
          ["ticker", existing.ticker, values.ticker],
          ["status", existing.status, values.status],
          ["founded", existing.founded, values.founded],
          ["name", existing.name, values.name],
        ];
        const oldM = (existing.metrics ?? {}) as Record<string, unknown>;
        const newM = (values.metrics ?? {}) as Record<string, unknown>;
        for (const k of ["capacity_mw", "capacity_status", "site", "city"]) {
          watched.push([`metrics.${k}`, oldM[k], newM[k]]);
        }
        for (const [field, oldV, newV] of watched) {
          if (
            oldV !== undefined &&
            oldV !== null &&
            oldV !== "" &&
            newV !== undefined &&
            newV !== null &&
            newV !== "" &&
            JSON.stringify(oldV) !== JSON.stringify(newV)
          ) {
            const eventId = await recordChange(existing.id, slug, field, oldV, newV, values.confidence);
            if (eventId) touchedEvents.push({ eventId, slug });
          }
        }
        // Metrics key-level merge with per-key history.
        const mergedMetrics = { ...oldM };
        for (const [k, v] of Object.entries(newM)) {
          if (v === undefined || v === null || v === "") continue;
          if (
            oldM[k] !== undefined &&
            oldM[k] !== null &&
            oldM[k] !== "" &&
            JSON.stringify(oldM[k]) !== JSON.stringify(v)
          ) {
            const eventId = await recordChange(existing.id, slug, `metrics.${k}`, oldM[k], v, values.confidence);
            if (eventId) touchedEvents.push({ eventId, slug });
            // Production recall (§25): capacity transitions become typed
            // events — announced/planned → operational is a facility opening;
            // a capacity_mw increase is a capacity expansion.
            if (k === "capacity_status" && v === "operational" && oldM[k] !== "operational") {
              await emitEvent("facility_opening", existing.id, { slug, from: oldM[k], to: v });
            }
            if (k === "capacity_mw" && Number(v) > Number(oldM[k] ?? 0)) {
              await emitEvent("capacity_expansion", existing.id, {
                slug,
                from_mw: oldM[k],
                to_mw: v,
              });
            }
          }
          mergedMetrics[k] = v;
        }
        // Description correction: a substantially longer new description wins,
        // recorded as an event (stale curated text no longer persists forever).
        let description = existing.description;
        if (
          values.description &&
          values.description.length > (existing.description ?? "").length * 1.5
        ) {
          const eventId = await recordChange(
            existing.id,
            slug,
            "description",
            existing.description,
            values.description,
            values.confidence,
          );
          if (eventId) touchedEvents.push({ eventId, slug });
          description = values.description;
        }
        // Taxonomy re-tag: an approved proposal carrying a non-empty,
        // differing canonical category set re-tags the row (recorded as an
        // event, so e.g. data_centers -> cloud retags are auditable). This is
        // what keeps curated rows current as the taxonomy evolves.
        let nextCategories: string[] | undefined;
        let nextSubcategories: string[] | undefined;
        const sameSet = (a: unknown, b: string[]) =>
          Array.isArray(a) &&
          a.length === b.length &&
          [...a].sort().join("|") === [...b].sort().join("|");
        if (categories.length > 0 && !sameSet(existing.categories, categories)) {
          const eventId = await recordChange(
            existing.id,
            slug,
            "categories",
            existing.categories,
            categories,
            values.confidence,
          );
          if (eventId) touchedEvents.push({ eventId, slug });
          nextCategories = categories;
          nextSubcategories = values.subcategories;
        } else if (
          (values.subcategories ?? []).length > 0 &&
          !sameSet((existing as any).subcategories, values.subcategories ?? [])
        ) {
          const eventId = await recordChange(
            existing.id,
            slug,
            "subcategories",
            (existing as any).subcategories ?? [],
            values.subcategories,
            values.confidence,
          );
          if (eventId) touchedEvents.push({ eventId, slug });
          nextSubcategories = values.subcategories;
        }
        // Alias union (§23 identity fuel): newly evidenced aliases merge in,
        // recorded as an event. Never removes curator aliases.
        let nextAliases: string[] | undefined;
        const freshAliases = [...new Set(((e.aliases ?? []) as unknown[]).filter(
          (a): a is string => typeof a === "string" && a.length > 0,
        ))];
        const existingAliasList = ((existing.aliases ?? []) as unknown[]).filter(
          (a): a is string => typeof a === "string",
        );
        const missingAliases = freshAliases.filter((a) => !existingAliasList.includes(a));
        if (missingAliases.length > 0) {
          nextAliases = [...existingAliasList, ...missingAliases];
          const eventId = await recordChange(
            existing.id,
            slug,
            "aliases",
            existing.aliases,
            nextAliases,
            values.confidence,
          );
          if (eventId) touchedEvents.push({ eventId, slug });
        }
        // Tags union (enrichment path): new tags merge into existing ones,
        // recorded as an event. Never removes curator tags.
        let nextTags: string[] | undefined;
        const rawTags = (values.tags ?? []) as unknown[];
        const freshTags: string[] = [...new Set(rawTags.filter((t): t is string => typeof t === "string" && t.length > 0))];
        const existingTagList = ((existing.tags ?? []) as unknown[]).filter(
          (t): t is string => typeof t === "string",
        );
        const missingTags = freshTags.filter((t) => !existingTagList.includes(t));
        if (missingTags.length > 0) {
          nextTags = [...existingTagList, ...missingTags];
          const eventId = await recordChange(
            existing.id,
            slug,
            "tags",
            existing.tags,
            nextTags,
            values.confidence,
          );
          if (eventId) touchedEvents.push({ eventId, slug });
        }
        await db
          .update(entities)
          .set({
            description,
            ...(nextCategories ? { categories: nextCategories } : {}),
            ...(nextSubcategories ? { subcategories: nextSubcategories } : {}),
            ...(nextTags ? { tags: nextTags } : {}),
            ...(nextAliases ? { aliases: nextAliases } : {}),
            lastResearchedAt: new Date(),
            nextResearchAt: nextResearchDate(
              values.aiAdjacencyScore ?? existing.aiAdjacencyScore ?? null,
              {
                type: existing.type,
                ticker: (values.ticker ?? existing.ticker) as string | null,
                status: existing.status,
              },
            ),
            metrics: mergedMetrics,
            updatedAt: new Date(),
            // Re-verification re-stamps (not only the first stamp): the
            // timestamp means "last confirmed", not "first confirmed".
            ...(verifiedBatch ? { lastVerifiedAt: new Date() } : {}),
          })
          .where(eq(entities.id, existing.id));
        // Curated merge is a mutation like any other (§33): one summary
        // event naming the applied field groups (per-field before/after
        // lives in change_events, linked by entity + time).
        await emitEvent("entity.updated", existing.id, {
          slug,
          fields: [
            ...(nextCategories ? ["categories"] : []),
            ...(nextSubcategories ? ["subcategories"] : []),
            ...(nextTags ? ["tags"] : []),
            ...(nextAliases ? ["aliases"] : []),
            "metrics",
            "freshness",
          ],
        });
      } else if (verifiedBatch) {
        await db
          .update(entities)
          .set({ lastVerifiedAt: new Date(), updatedAt: new Date() })
          .where(eq(entities.id, existing.id));
      }
      continue;
    }
    let id = slug;
    while (usedIds.has(id)) id = `${slug}-${randomUUID().slice(0, 6)}`;
    usedIds.add(id);
    idBySlug.set(slug, id);
    await db
      .insert(entities)
      .values({ id, slug, ...values })
      .onConflictDoNothing();
    await emitEvent("entity.created", id, { name: e.name });
  }

  // 2. sources — first-class and deduplicated.
  // - Normalized URL (host case, tracking params, trailing slash) so the same
  //   article cited by two proposals yields ONE source row (cross-proposal
  //   dedup against existing rows, not just per-payload).
  // - content_hash = sha256(normalized_url|title): the auditability anchor.
  // - reliability = explicit value, else the v1 type prior (replaces the old
  //   blanket 0.7).
  const sourceByUrl = new Map<string, string>();
  const payloadSources: any[] = payload?.sources ?? [];
  const payloadUrls = [...new Set(payloadSources.map((s) => s?.url).filter(Boolean))].slice(0, 200);
  const existingSources =
    payloadUrls.length > 0
      ? await db.select({ id: sources.id, url: sources.url }).from(sources).where(inArray(sources.url, payloadUrls))
      : [];
  const existingByUrl = new Map(existingSources.map((r) => [normalizeUrl(r.url), r.id]));
  for (const s of payloadSources) {
    if (!s?.url) continue;
    const nurl = normalizeUrl(s.url);
    if (sourceByUrl.has(nurl)) continue;
    const reused = existingByUrl.get(nurl);
    if (reused) {
      sourceByUrl.set(nurl, reused);
      sourceByUrl.set(s.url, reused);
      continue;
    }
    const sid = `src_${randomUUID()}`;
    const resolvedType = resolveSourceType(s.type, s.url, s.title);
    const publishedAt = s.published_at ? new Date(s.published_at) : undefined;
    await db
      .insert(sources)
      .values({
        id: sid,
        type: resolvedType,
        title: s.title ?? "",
        url: s.url,
        publisher: s.publisher || publisherOf(s.url),
        publishedAt: publishedAt && !Number.isNaN(publishedAt.getTime()) ? publishedAt : undefined,
        contentHash: contentHashFor(s.url, s.title ?? ""),
        reliability: String(s.reliability ?? reliabilityFor(resolvedType)),
      })
      .onConflictDoNothing();
    sourceByUrl.set(nurl, sid);
    sourceByUrl.set(s.url, sid);
    await emitEvent("source.added", null, { url: s.url });
  }

  // Ensure any referenced slug has a corresponding entity row (LLM payloads may
  // reference relationship/claim targets that were not listed in `entities`).
  // Stubs inherit the payload-declared type; slugs with NO known type are
  // skipped (edge dropped, payload preserved for reviewer eyes) — never
  // defaulted to "company".
  async function ensureEntity(slug: string | undefined): Promise<string | undefined> {
    if (!slug) return undefined;
    if (idBySlug.has(slug)) return idBySlug.get(slug);
    // Reuse an entity that already owns this slug (seed import or prior run).
    const [existing] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(eq(entities.slug, slug))
      .limit(1);
    if (existing) {
      idBySlug.set(slug, existing.id);
      return existing.id;
    }
    const declared = typeBySlug.get(slug);
    if (!declared) return undefined;
    const id = slug;
    await db
      .insert(entities)
      .values({
        id,
        type: declared,
        name: slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        slug,
        aliases: [],
        description: "",
        website: "",
        country: "",
        founded: null,
        status: "active",
        categories: [],
        subcategories: [],
        tags: [],
        confidence: "0.4",
        lastResearchedAt: new Date(),
        nextResearchAt: nextResearchDate(null, { type: declared, status: "active" }),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
    await emitEvent("entity.created", id, { name: slug, stub: true, type: declared });
    idBySlug.set(slug, id);
    return id;
  }

  // Reject-with-visibility: every skipped item is recorded with its index
  // and reason and returned to the caller (approve endpoints surface the
  // counts; nothing is silently dropped or coerced anymore).
  const dropped: { kind: string; index: number; reason: string }[] = [];

  // 3. relationships (slug-based)
  const insertedRels: { id: string; subjectId: string; objectId: string }[] = [];
  const payloadRels: any[] = payload?.relationships ?? [];
  for (let ri = 0; ri < payloadRels.length; ri++) {
    const r = payloadRels[ri];
    const pred = canonicalPredicate(r.predicate);
    if (!pred) {
      dropped.push({ kind: "relationship", index: ri, reason: `invalid predicate: ${r.predicate}` });
      continue;
    }
    const subjectId = await ensureEntity(r.subject_slug ?? r.subject_id);
    const objectId = await ensureEntity(r.object_slug ?? r.object_id);
    if (!subjectId || !objectId) {
      dropped.push({ kind: "relationship", index: ri, reason: "unresolved endpoint (no declared type)" });
      continue;
    }
    // Direct evidence first (payload.relationships[].source_urls|source_ids),
    // claim-endpoint backfill in step 5 stays as supplement.
    const relSourceIds = (r.source_urls ?? r.source_ids ?? [])
      .map((u: string) => sourceByUrl.get(u) ?? sourceByUrl.get(normalizeUrl(u)) ?? u)
      .filter(Boolean);
    const relId = r.id ?? `rel_${randomUUID()}`;
    const relValidFrom = parseValidDate(r.valid_from);
    const relValidTo = parseValidDate(r.valid_to);
    await db
      .insert(relationships)
      .values({
        id: relId,
        subjectId,
        predicate: pred,
        objectId,
        confidence: String(r.confidence ?? "0.5"),
        verified: verifiedBatch,
        agentId: opts?.agentId ?? r.agent_id ?? null,
        sourceIds: relSourceIds,
        validFrom: relValidFrom,
        validTo: relValidTo,
      })
      .onConflictDoNothing();
    insertedRels.push({ id: relId, subjectId, objectId });
    await emitEvent("relationship.created", subjectId, {
      object_id: objectId,
      predicate: pred,
      agent_id: opts?.agentId ?? r.agent_id ?? null,
    });
  }

  // 4. claims (slug-based, with source URLs)
  // Collect per-endpoint source ids so step 5 can attach evidence to the
  // relationships between the same endpoints (rels otherwise land sourceless).
  const sourcesByEndpoints = new Map<string, Set<string>>();
  const sourcesBySubjectSlug = new Map<string, Set<string>>();
  const payloadClaims: any[] = payload?.claims ?? [];
  for (let ci = 0; ci < payloadClaims.length; ci++) {
    const c = payloadClaims[ci];
    const subjectId = await ensureEntity(c.subject_slug ?? c.subject_id);
    if (!subjectId || !c.statement) {
      dropped.push({ kind: "claim", index: ci, reason: !c.statement ? "empty statement" : "unresolved subject" });
      continue;
    }
    // No coercion: an invalid claim predicate is rejected with its reason,
    // never silently rewritten to ENABLES.
    const claimPred = c.predicate == null ? null : canonicalPredicate(c.predicate);
    if (c.predicate != null && !claimPred) {
      dropped.push({ kind: "claim", index: ci, reason: `invalid predicate: ${c.predicate}` });
      continue;
    }
    const objectId = await ensureEntity(c.object_slug ?? c.object_id);
    const sourceIds = (c.source_urls ?? c.source_ids ?? [])
      .map((u: string) => sourceByUrl.get(u) ?? sourceByUrl.get(normalizeUrl(u)) ?? u)
      .filter(Boolean);
    await db
      .insert(claims)
      .values({
        id: c.id ?? `clm_${randomUUID()}`,
        subjectEntityId: subjectId,
        predicate: claimPred,
        objectEntityId: objectId ?? null,
        objectText: c.object_text ?? null,
        statement: c.statement,
        confidence: String(c.confidence ?? "0.6"),
        verified: c.verified ?? false,
        agentId: opts?.agentId ?? c.agent_id ?? null,
        sourceIds,
        validFrom: parseValidDate(c.valid_from),
        validTo: parseValidDate(c.valid_to),
      })
      .onConflictDoNothing();
    if (objectId && sourceIds.length > 0) {
      const key = `${subjectId}|${objectId}`;
      if (!sourcesByEndpoints.has(key)) sourcesByEndpoints.set(key, new Set());
      for (const s of sourceIds) sourcesByEndpoints.get(key)!.add(s);
    }
    const subjSlug = c.subject_slug ?? c.subject_id;
    if (subjSlug && sourceIds.length > 0) {
      if (!sourcesBySubjectSlug.has(subjSlug)) sourcesBySubjectSlug.set(subjSlug, new Set());
      for (const s of sourceIds) sourcesBySubjectSlug.get(subjSlug)!.add(s);
    }
    await emitEvent("claim.created", subjectId, { statement: c.statement });
  }

  // 4b. Classified news event (§25 dual storage): a type:event row carrying
  // the kind + detail, a subject claim, and the typed event emission. Runs
  // only here on the publish path — never at scan time.
  const newsEvent = payload?.news_event;
  if (newsEvent && isNewsEventType(newsEvent.kind)) {
    const evBase = slugify(String(newsEvent.title ?? newsEvent.kind)).slice(0, 60) || "event";
    const evSlug = `${evBase}-${randomUUID().slice(0, 6)}`;
    const evSrcIds = newsEvent.url && sourceByUrl.get(newsEvent.url) ? [sourceByUrl.get(newsEvent.url)!] : [];
    const [evRow] = await db
      .insert(entities)
      .values({
        id: evSlug,
        type: "event",
        name: String(newsEvent.title ?? newsEvent.kind).slice(0, 200),
        slug: evSlug,
        aliases: [],
        description: String(newsEvent.event ?? newsEvent.title ?? ""),
        website: newsEvent.url ?? "",
        country: newsEvent.location ?? "",
        founded: null,
        status: "active",
        categories: [],
        subcategories: [],
        tags: [newsEvent.kind],
        metrics: {
          kind: newsEvent.kind,
          company: newsEvent.company ?? null,
          facility: newsEvent.facility ?? null,
          capacity_mw: newsEvent.capacity_mw ?? null,
          location: newsEvent.location ?? null,
          amount: newsEvent.amount ?? null,
          counterparty: newsEvent.counterparty ?? null,
        },
        confidence: "0.7",
        lastResearchedAt: new Date(),
        nextResearchAt: nextResearchDate(null, { type: "event", status: "active" }),
        updatedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning({ id: entities.id });
    if (evRow) {
      await emitEvent("entity.created", evRow.id, { name: evSlug, event: true, kind: newsEvent.kind });
      const [newsClaim] = await db
        .insert(claims)
        .values({
          id: `clm_${randomUUID()}`,
          subjectEntityId: evRow.id,
          predicate: "ENABLES",
          objectEntityId: null,
          objectText: (newsEvent.counterparty ?? newsEvent.company ?? null) as string | null,
          statement: String(newsEvent.event ?? newsEvent.title ?? newsEvent.kind),
          confidence: "0.7",
          verified: false,
          agentId: opts?.agentId ?? null,
          sourceIds: evSrcIds,
          validFrom: new Date(),
          validTo: null,
        })
        .returning({ id: claims.id });
      if (newsClaim) {
        await emitEvent("claim.created", evRow.id, {
          claim_id: newsClaim.id,
          statement: String(newsEvent.event ?? newsEvent.title ?? newsEvent.kind).slice(0, 140),
        });
      }
      await emitEvent(newsEvent.kind, evRow.id, {
        title: newsEvent.title,
        url: newsEvent.url,
        company: newsEvent.company,
        facility: newsEvent.facility,
        capacity_mw: newsEvent.capacity_mw,
        location: newsEvent.location,
        amount: newsEvent.amount,
        counterparty: newsEvent.counterparty,
      });
    }
  }

  // 5. relationship evidence: attach claim sources to rels between the same
  // endpoints (union with any existing ids).
  for (const r of insertedRels) {
    const srcs = sourcesByEndpoints.get(`${r.subjectId}|${r.objectId}`);
    if (!srcs || srcs.size === 0) continue;
    const [existing] = await db
      .select({ sourceIds: relationships.sourceIds })
      .from(relationships)
      .where(eq(relationships.id, r.id))
      .limit(1);
    const merged = [...new Set([...(existing?.sourceIds ?? []), ...srcs])];
    await db
      .update(relationships)
      .set({ sourceIds: merged })
      .where(eq(relationships.id, r.id));
  }

  // 6. change-event source backfill: events recorded during entity steps
  // (before claim source ids existed) get the subject's claim sources.
  for (const t of touchedEvents) {
    const srcs = sourcesBySubjectSlug.get(t.slug);
    if (!srcs || srcs.size === 0) continue;
    await db
      .update(changeEvents)
      .set({ sourceIds: [...srcs] })
      .where(eq(changeEvents.id, t.eventId));
  }

  // 7. Score recompute (§19 adjacency + §20 criticality): touched entities
  // + new rel endpoints get calculated scores persisted (bounded; writes
  // only on change, each a change-event).
  try {
    const touched = [...idBySlug.values(), ...insertedRels.flatMap((r) => [r.subjectId, r.objectId])];
    await refreshAdjacency(touched);
    await refreshCriticality(touched);
  } catch (e) {
    console.error("[materialize] score refresh failed:", e);
  }

  return {
    entities: idBySlug.size,
    relationships: insertedRels.length,
    dropped,
  };
}

// Pending payloads are pre-publication work product: gated to agent/admin
// keys (research tier), not public. Published/rejected rows stay visible to
// key-holders too (status filter); anonymous callers get 401.
proposalsRouter.get("/", agentAuth("research"), async (c) => {
  const status = c.req.query("status");
  const rows = await db
    .select()
    .from(proposals)
    .where(status ? eq(proposals.status, status) : undefined)
    .limit(200);
  return c.json({ count: rows.length, results: rows });
});

proposalsRouter.get("/:id", agentAuth("research"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json(row);
});

// POST /:id/approve-monitored (admin-only) — Tier-B "publish with
// monitoring": materializes like approve, but records status `approved`
// (distinct from `published`) with a watch deadline. The recheck job
// re-verifies past-deadline rows; reviewers roll back via reject.
proposalsRouter.post("/:id/approve-monitored", agentAuth("publish"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const body = await c.req.json().catch(() => ({}));
  const days = Math.min(Math.max(Number(body.days ?? 14) || 14, 1), 90);
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  if (row.status !== "pending") {
    return c.json({ id, status: row.status, error: "proposal is closed" }, 409);
  }
  const report = await materialize(row.payload, { agentId: row.agentId });
  await attachMaterializeReport(id, report);
  const until = new Date(Date.now() + days * 86400000).toISOString();
  await db
    .update(proposals)
    .set({
      status: "approved",
      reviewedAt: new Date(),
      payload: { ...(row.payload as any), monitored: { until, watch_days: days } },
    })
    .where(eq(proposals.id, id));
  await emitEvent("proposal.published", null, { proposal_id: id, monitored: true, until });
  return c.json({ id, status: "approved", monitored_until: until, materialize: report });
});

proposalsRouter.post("/:id/approve", agentAuth("publish"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  if (row.status !== "pending") {
    return c.json({ id, status: row.status, error: "proposal is closed" }, 409);
  }
  const report = await materialize(row.payload, { agentId: row.agentId });
  await attachMaterializeReport(id, report);
  await db
    .update(proposals)
    .set({ status: "published", reviewedAt: new Date() })
    .where(eq(proposals.id, id));
  await emitEvent("proposal.published", null, { proposal_id: id, ...report });
  return c.json({ id, status: "published", materialize: report });
});

proposalsRouter.post("/:id/approve-selected", agentAuth("publish"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  if (row.status !== "pending") {
    return c.json({ id, status: row.status, error: "proposal is closed" }, 409);
  }
  // Selection = indexes into the stored payload arrays (stable, no
  // client-side payload forging). Publish-once: remainder is discarded.
  const body = await c.req.json().catch(() => ({}));
  const pick = (v: unknown): number[] =>
    Array.isArray(v)
      ? [...new Set(v.filter((n) => Number.isInteger(n) && (n as number) >= 0))].map(Number)
      : [];
  const payload = (row.payload ?? {}) as any;
  const allEntities: any[] = payload.entities ?? [];
  const allRels: any[] = payload.relationships ?? [];
  const allClaims: any[] = payload.claims ?? [];
  const allSources: any[] = payload.sources ?? [];
  const ei = pick(body.entities).filter((i) => i < allEntities.length);
  const ri = pick(body.relationships).filter((i) => i < allRels.length);
  const ci = pick(body.claims).filter((i) => i < allClaims.length);
  if (ei.length + ri.length + ci.length === 0) {
    return c.json({ error: "empty selection" }, 400);
  }
  const subEntities = ei.map((i) => allEntities[i]);
  // Closure rule: a rel/claim is applied only if every endpoint slug is
  // either selected or already in the DB — otherwise approving would
  // silently auto-create the very stubs the reviewer unchecked.
  const selSlugs = new Set(
    subEntities.map((e) => e.slug ?? slugify(e.name)).filter(Boolean),
  );
  const existingRows = await db.select({ slug: entities.slug }).from(entities);
  const known = new Set([...existingRows.map((r) => r.slug), ...selSlugs]);
  const endSlugs = (o: any) => [o.subject_slug ?? o.subject_id, o.object_slug ?? o.object_id];
  const subRels = ri
    .map((i) => allRels[i])
    .filter((r) => endSlugs(r).every((s) => !s || known.has(s)));
  const subClaims = ci
    .map((i) => allClaims[i])
    .filter((cl) => endSlugs(cl).every((s) => !s || known.has(s)));
  const usedUrls = new Set<string>();
  for (const cl of subClaims) {
    for (const u of cl.source_urls ?? cl.source_ids ?? []) usedUrls.add(u);
  }
  const subSources = allSources.filter(
    (s) => (s.url && usedUrls.has(s.url)) || usedUrls.has(s.id),
  );
  const report = await materialize(
    {
      entities: subEntities,
      relationships: subRels,
      claims: subClaims,
      sources: subSources,
    },
    { agentId: row.agentId },
  );
  await attachMaterializeReport(id, report);
  await db
    .update(proposals)
    .set({ status: "published", reviewedAt: new Date() })
    .where(eq(proposals.id, id));
  await emitEvent("proposal.published", null, { proposal_id: id, selected: true });
  return c.json({
    id,
    status: "published",
    included: {
      entities: subEntities.length,
      relationships: subRels.length,
      claims: subClaims.length,
    },
    dropped: {
      relationships: ri.length - subRels.length,
      claims: ci.length - subClaims.length,
    },
    materialize_dropped: report.dropped,
  });
});

// Standalone Validation: (re)run verification on a proposal and return the
// verdict without publishing. Dynamic import avoids the proposals↔verify
// module cycle (verify.ts imports materialize from here).
proposalsRouter.post("/:id/verify", agentAuth("research", { cost: 2 }), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  try {
    const { verifyProposal } = await import("../lib/verify");
    const result = await verifyProposal(id);
    return c.json({ id, ...result }, 200);
  } catch (err) {
    return c.json({ error: "verify_failed", detail: String(err) }, 500);
  }
});

proposalsRouter.post("/:id/reject", agentAuth("publish"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [existing] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!existing) return c.json({ error: "not found" }, 404);
  // Revert path: auto-published rows can be reverted (data stays in the
  // graph — FK-safe; the row stops counting as published). Everything else
  // closed stays closed.
  const auto = (existing.payload as any)?.auto_publish;
  const reverting = existing.status === "published" && auto && !auto.reverted_at;
  // Rollback path: monitored (approved) publishes roll back via reject —
  // graph data stays, the row stops counting as approved.
  const rollingBack = existing.status === "approved";
  if (existing.status !== "pending" && !reverting && !rollingBack) {
    return c.json({ id, status: existing.status, error: "proposal is closed" }, 409);
  }
  await db
    .update(proposals)
    .set({
      status: "rejected",
      reviewedAt: new Date(),
      ...(reverting
        ? {
            payload: {
              ...((existing.payload ?? {}) as any),
              auto_publish: { ...auto, reverted_at: new Date().toISOString() },
            },
          }
        : {}),
    })
    .where(and(eq(proposals.id, id)));
  await emitEvent("proposal.rejected", null, {
    proposal_id: id,
    reverted_auto_publish: !!reverting,
    rolled_back_monitored: !!rollingBack,
  });
  return c.json({
    id,
    status: "rejected",
    reverted: reverting ? true : undefined,
    rolled_back: rollingBack ? true : undefined,
  });
});

// ---- agent run log (read) ----
export const agentRunsRouter = new Hono();

// Gated like proposal reads: run metrics carry error strings, staged
// announcement URLs, and proposal IDs — not anonymous-safe.
// GET /agent-runs/:id/trace (§29) — one joined view: run → child runs →
// proposal → verification → materialize report → publish outcome.
agentRunsRouter.get("/:id/trace", agentAuth("research"), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, id)).limit(1);
  if (!run) return c.json({ error: "not found" }, 404);
  const metrics = (run.metrics ?? {}) as any;
  const proposalId: string | undefined = metrics.proposal_id ?? metrics.proposal_ids?.[0];
  const children = await db
    .select()
    .from(agentRuns)
    .where(sql`metrics->>'parent_run_id' = ${id}`)
    .limit(20);
  let proposal: any = null;
  if (proposalId) {
    const [p] = await db.select().from(proposals).where(eq(proposals.id, proposalId)).limit(1);
    if (p) {
      proposal = {
        id: p.id,
        status: p.status,
        research_type: p.researchType,
        confidence: p.confidence != null ? Number(p.confidence) : null,
        verification: (p.payload as any)?.verification ?? null,
        materialize_report: (p.payload as any)?.materialize_report ?? null,
        monitored: (p.payload as any)?.monitored ?? null,
        auto_publish: (p.payload as any)?.auto_publish ?? null,
      };
    }
  }
  return c.json({
    run: {
      id: run.id,
      agent_id: run.agentId,
      type: run.type,
      status: run.status,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
      metrics: run.metrics,
    },
    child_runs: children.map((x) => ({
      id: x.id,
      agent_id: x.agentId,
      type: x.type,
      status: x.status,
      metrics: x.metrics,
    })),
    proposal,
  });
});

agentRunsRouter.get("/", agentAuth("research"), async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 100) || 100, 1), 200);
  const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
  const status = c.req.query("status");
  const rows = await db
    .select()
    .from(agentRuns)
    .where(status ? eq(agentRuns.status, status) : undefined)
    .orderBy(desc(agentRuns.startedAt))
    .limit(limit)
    .offset(offset);
  return c.json({ count: rows.length, results: rows });
});
