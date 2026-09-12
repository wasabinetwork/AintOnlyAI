import { Hono } from "hono";
import { eq, and, desc } from "drizzle-orm";
import { randomUUID } from "crypto";
import { db } from "../db";
import { proposals, entities, relationships, claims, sources, agentRuns, changeEvents } from "../db/schema";
import { emitEvent } from "../lib/events";
import { protect, agentAuth } from "../lib/auth";
import { resolveSourceType, publisherOf } from "../lib/sources";
import { ensureSchemaColumns } from "./browse";
import {
  PREDICATES,
  isEntityType,
  canonicalCategories,
  canonicalSubcategories,
  type Predicate,
} from "@aintonlyai/shared";

const isPredicate = (p: unknown): p is Predicate =>
  typeof p === "string" && (PREDICATES as readonly string[]).includes(p);
// Canonical taxonomy comes from @aintonlyai/shared (TAXONOMY +
// canonicalCategories/canonicalSubcategories): aliases resolve retired names,
// unknown top-level values are dropped (original payload stays intact on the
// proposal row for reviewer inspection), and free-form sub-areas pass only
// under open-vocabulary categories (emerging_technologies).
const isStubRow = (row: { confidence: unknown; description: unknown; categories: unknown }) =>
  Number(row.confidence) < 0.6 &&
  !row.description &&
  (!Array.isArray(row.categories) || row.categories.length === 0);

// Research freshness: important entities get re-researched sooner.
// Drives the monitor's stale queue (Phase 3 self-improving loop).
function nextResearchDate(score: number | null | undefined): Date {
  const days = score == null ? 30 : score >= 85 ? 7 : score >= 70 ? 30 : 90;
  return new Date(Date.now() + days * 86400000);
}

export const proposalsRouter = new Hono();

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

// Materialize a proposal's payload into the canonical DB.
// Accepts agent-style payloads: entities/relationships/claims referenced by slug,
// and claims/sources carrying URLs (sources are created on the fly).
export async function materialize(payload: any, opts?: { agentId?: string | null }) {
  await ensureSchemaColumns();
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
      lastVerifiedAt: verifiedBatch ? new Date() : undefined,
      lastResearchedAt: new Date(),
      nextResearchAt: nextResearchDate(e.ai_adjacency_score ?? null),
    };
    const [existing] = await db
      .select()
      .from(entities)
      .where(eq(entities.slug, slug))
      .limit(1);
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
        await db
          .update(entities)
          .set({
            description,
            ...(nextCategories ? { categories: nextCategories } : {}),
            ...(nextSubcategories ? { subcategories: nextSubcategories } : {}),
            lastResearchedAt: new Date(),
            nextResearchAt: nextResearchDate(
              values.aiAdjacencyScore ?? existing.aiAdjacencyScore ?? null,
            ),
            metrics: mergedMetrics,
            ...(verifiedBatch && !existing.lastVerifiedAt
              ? { lastVerifiedAt: new Date() }
              : {}),
          })
          .where(eq(entities.id, existing.id));
      } else if (verifiedBatch && !existing.lastVerifiedAt) {
        await db
          .update(entities)
          .set({ lastVerifiedAt: new Date() })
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

  // 2. sources
  const sourceByUrl = new Map<string, string>();
  for (const s of payload?.sources ?? []) {
    if (!s?.url) continue;
    if (sourceByUrl.has(s.url)) continue;
    const sid = `src_${randomUUID().slice(0, 10)}`;
    const publishedAt = s.published_at ? new Date(s.published_at) : undefined;
    await db
      .insert(sources)
      .values({
        id: sid,
        type: resolveSourceType(s.type, s.url, s.title),
        title: s.title ?? "",
        url: s.url,
        publisher: s.publisher || publisherOf(s.url),
        publishedAt: publishedAt && !Number.isNaN(publishedAt.getTime()) ? publishedAt : undefined,
        reliability: String(s.reliability ?? "0.7"),
      })
      .onConflictDoNothing();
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
      })
      .onConflictDoNothing();
    emitEvent("entity.created", id, { name: slug, stub: true, type: declared });
    idBySlug.set(slug, id);
    return id;
  }

  // 3. relationships (slug-based)
  const insertedRels: { id: string; subjectId: string; objectId: string }[] = [];
  for (const r of payload?.relationships ?? []) {
    if (!isPredicate(r.predicate)) continue;
    const subjectId = await ensureEntity(r.subject_slug ?? r.subject_id);
    const objectId = await ensureEntity(r.object_slug ?? r.object_id);
    if (!subjectId || !objectId) continue;
    const relId = r.id ?? `rel_${randomUUID()}`;
    await db
      .insert(relationships)
      .values({
        id: relId,
        subjectId,
        predicate: r.predicate,
        objectId,
        confidence: String(r.confidence ?? "0.5"),
        verified: verifiedBatch,
        sourceIds: [],
        validFrom: r.valid_from ? new Date(r.valid_from) : new Date(),
        validTo: r.valid_to ? new Date(r.valid_to) : null,
      })
      .onConflictDoNothing();
    insertedRels.push({ id: relId, subjectId, objectId });
    await emitEvent("relationship.created", subjectId, {
      object_id: objectId,
      predicate: r.predicate,
    });
  }

  // 4. claims (slug-based, with source URLs)
  // Collect per-endpoint source ids so step 5 can attach evidence to the
  // relationships between the same endpoints (rels otherwise land sourceless).
  const sourcesByEndpoints = new Map<string, Set<string>>();
  const sourcesBySubjectSlug = new Map<string, Set<string>>();
  for (const c of payload?.claims ?? []) {
    const subjectId = await ensureEntity(c.subject_slug ?? c.subject_id);
    if (!subjectId || !c.statement) continue;
    const objectId = await ensureEntity(c.object_slug ?? c.object_id);
    const sourceIds = (c.source_urls ?? c.source_ids ?? [])
      .map((u: string) => sourceByUrl.get(u) ?? u)
      .filter(Boolean);
    await db
      .insert(claims)
      .values({
        id: c.id ?? `clm_${randomUUID()}`,
        subjectEntityId: subjectId,
        predicate: isPredicate(c.predicate) ? c.predicate : "ENABLES",
        objectEntityId: objectId ?? null,
        objectText: c.object_text ?? null,
        statement: c.statement,
        confidence: String(c.confidence ?? "0.6"),
        verified: c.verified ?? false,
        agentId: opts?.agentId ?? c.agent_id ?? null,
        sourceIds,
        validFrom: c.valid_from ? new Date(c.valid_from) : new Date(),
        validTo: c.valid_to ? new Date(c.valid_to) : null,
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
}

proposalsRouter.get("/", async (c) => {
  const status = c.req.query("status");
  const rows = await db
    .select()
    .from(proposals)
    .where(status ? eq(proposals.status, status) : undefined)
    .limit(200);
  return c.json({ count: rows.length, results: rows });
});

proposalsRouter.get("/:id", async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json(row);
});

proposalsRouter.post("/:id/approve", protect(), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!row) return c.json({ error: "not found" }, 404);
  if (row.status !== "pending") {
    return c.json({ id, status: row.status, error: "proposal is closed" }, 409);
  }
  await materialize(row.payload, { agentId: row.agentId });
  await db
    .update(proposals)
    .set({ status: "published", reviewedAt: new Date() })
    .where(eq(proposals.id, id));
  return c.json({ id, status: "published" });
});

proposalsRouter.post("/:id/approve-selected", protect(), async (c) => {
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
  await materialize(
    {
      entities: subEntities,
      relationships: subRels,
      claims: subClaims,
      sources: subSources,
    },
    { agentId: row.agentId },
  );
  await db
    .update(proposals)
    .set({ status: "published", reviewedAt: new Date() })
    .where(eq(proposals.id, id));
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
  });
});

// Standalone Validation: (re)run verification on a proposal and return the
// verdict without publishing. Dynamic import avoids the proposals↔verify
// module cycle (verify.ts imports materialize from here).
proposalsRouter.post("/:id/verify", agentAuth("research"), async (c) => {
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

proposalsRouter.post("/:id/reject", protect(), async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "missing id" }, 400);
  const [existing] = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  if (!existing) return c.json({ error: "not found" }, 404);
  // Revert path: auto-published rows can be reverted (data stays in the
  // graph — FK-safe; the row stops counting as published). Everything else
  // closed stays closed.
  const auto = (existing.payload as any)?.auto_publish;
  const reverting = existing.status === "published" && auto && !auto.reverted_at;
  if (existing.status !== "pending" && !reverting) {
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
  return c.json({ id, status: "rejected", reverted: reverting ? true : undefined });
});

// ---- agent run log (read) ----
export const agentRunsRouter = new Hono();

agentRunsRouter.get("/", async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 100) || 100, 1), 200);
  const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
  const rows = await db
    .select()
    .from(agentRuns)
    .orderBy(desc(agentRuns.startedAt))
    .limit(limit)
    .offset(offset);
  return c.json({ count: rows.length, results: rows });
});
