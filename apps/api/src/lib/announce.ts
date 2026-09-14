import { randomUUID } from "crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { entities, proposals, sources, agentRuns } from "../db/schema";
import { webSearch } from "./web-search";
import { chatCompletion, defaultModel } from "./llm";
import { runResearch } from "./agents";
import { verifyProposal } from "./verify";
import { type NewsEventType } from "@aintonlyai/shared";

// Balanced-brace JSON salvage: finds the first complete {...} object that
// parses, tolerating fences, leading/trailing prose, and concatenated
// objects that break naive first-{-to-last-} slicing.
function extractFirstJSON(text: string): any {
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          start = -1;
        }
      }
      if (depth < 0) depth = 0;
    }
  }
  throw new Error("LLM did not return valid JSON");
}

// Announcement ingress (PRD §46 step 1): time-boxed news search for fresh
// infrastructure announcements, NER extraction of the subject, dedup against
// already-seen source URLs, then the standard research chain per item.
// Everything lands as pending proposals; publishing stays gated (except the
// narrow Tier-A auto-publish rule in verify.ts).
export interface AnnouncementResult {
  count: number;
  proposals: { announcement: string; entity: string; proposalId: string }[];
  failures: { announcement: string; error: string }[];
  runId: string;
}

// GitHub release watch (spec §12 monitoring trigger "new GitHub releases"):
// polls latest releases for github_repository entities and stages a
// `release_watch` proposal per unseen tag. Proposal-gated — no direct DB
// writes; a tag already claimed or pending is skipped.
export async function scanReleases(limit = 5): Promise<AnnouncementResult> {
  const runId = randomUUID();
  await db.insert(agentRuns).values({
    id: runId,
    agentId: "release-agent",
    type: "release_scan",
    status: "running",
    metrics: { limit },
  });
  const created: AnnouncementResult["proposals"] = [];
  const failures: AnnouncementResult["failures"] = [];
  try {
    const repos = await db
      .select({ id: entities.id, slug: entities.slug, name: entities.name, website: entities.website })
      .from(entities)
      .where(sql`${entities.type} = 'github_repository' AND ${entities.website} ILIKE '%github.com%'`)
      .limit(Math.min(Math.max(limit, 1), 10));
    const pending = await db
      .select({ payload: proposals.payload })
      .from(proposals)
      .where(eq(proposals.status, "pending"))
      .limit(200);
    const pendingText = JSON.stringify(pending.map((p) => p.payload ?? {}));
    const headers: Record<string, string> = { accept: "application/vnd.github+json" };
    if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    for (const repo of repos) {
      try {
        const m = (repo.website ?? "").match(/github\.com\/([^/]+\/[^/?#]+)/i);
        if (!m) continue;
        const path = m[1].replace(/\.git$/, "");
        const res = await fetch(`https://api.github.com/repos/${path}/releases/latest`, { headers });
        if (!res.ok) continue;
        const rel: any = await res.json();
        const tag = String(rel.tag_name ?? "");
        if (!tag) continue;
        // Skip tags already claimed or staged.
        const seenClaim = await db.execute(
          sql`SELECT 1 FROM claims WHERE subject_entity_id = ${repo.id} AND statement ILIKE ${`%${tag}%`} LIMIT 1`,
        );
        const seenRows = ((seenClaim as any).rows ?? seenClaim) as unknown[];
        if (seenRows.length > 0 || pendingText.includes(tag)) continue;
        const url = String(rel.html_url ?? repo.website);
        const [row] = await db
          .insert(proposals)
          .values({
            agentId: "release-agent",
            researchType: "release_watch",
            payload: {
              entities: [],
              relationships: [],
              claims: [
                {
                  subject_slug: repo.slug,
                  statement: `${repo.name} released ${tag}${rel.name ? ` (${rel.name})` : ""}`,
                  source_urls: [url],
                  confidence: 0.85,
                },
              ],
              sources: [{ url, title: `${repo.name} ${tag}`, type: "github" }],
              news_event: {
                kind: "product_launch",
                title: `${repo.name} ${tag}`,
                url,
                company: null,
                event: `${repo.name} released ${tag}`,
              },
            },
            confidence: "0.85",
            reviewTier: "B",
          })
          .returning({ id: proposals.id });
        verifyProposal(row.id).catch((e) =>
          console.error(`[verify] background verification failed for ${row.id}:`, e),
        );
        created.push({ announcement: `${repo.name} ${tag}`, entity: repo.name, proposalId: row.id });
      } catch (err) {
        failures.push({ announcement: repo.name, error: String(err).slice(0, 200) });
      }
    }
    await db
      .update(agentRuns)
      .set({
        status: "finished",
        finishedAt: new Date(),
        metrics: {
          limit,
          count: created.length,
          failures: failures.length,
          failure_items: failures.slice(0, 10),
          proposal_ids: created.map((c) => c.proposalId),
        },
      })
      .where(eq(agentRuns.id, runId));
    return { count: created.length, proposals: created, failures, runId };
  } catch (err) {
    await db
      .update(agentRuns)
      .set({ status: "failed", finishedAt: new Date(), metrics: { limit, error: String(err) } })
      .where(eq(agentRuns.id, runId));
    throw err;
  }
}

// Per-trigger news queries (spec §12 monitoring triggers + §25 news kinds).
// The weekly schedule rotates through these; callers may pin one via
// `trigger`. `earnings` is a sanctioned extra (feeds funding-adjacent intel).
export const TRIGGER_QUERIES: Record<string, string> = {
  facility: "new AI data center announcement campus MW capacity expansion",
  facility_opening: "AI data center opens operational online campus launch",
  capacity_expansion: "data center capacity expansion MW added hyperscaler",
  funding: "AI infrastructure startup funding round raised data center",
  acquisition: "AI infrastructure acquisition merger data center chip company",
  ipo: "AI infrastructure IPO filing listing CoreWeave datacenter chip",
  partnership: "AI infrastructure partnership hyperscaler chipORenergy announcement",
  product_launch: "new AI chip accelerator launch data center hardware release",
  earnings: "data center REIT OR chipmaker earnings AI revenue results",
  leadership: "AI infrastructure company CEO appointed leadership change",
  publication: "major AI systems research publication breakthrough efficiency",
  regulatory: "AI data center regulation permit grid approval policy change",
  patent: "AI chip patent granted USPTO semiconductor packaging",
  production: "chip fab production increase shutdown line semiconductor",
};
export type TriggerKind = keyof typeof TRIGGER_QUERIES;

// NER → news-kind classifier (§25): keyword scan over headline/snippet/NER
// event text first, trigger default as fallback. Closed vocabulary:
// NEWS_EVENT_TYPES.
const KIND_KEYWORDS: [NewsEventType, RegExp][] = [
  ["ipo", /ipo|public offering|listing|debut on nasdaq|files to go public/i],
  ["acquisition", /acquir|merger|takeover|buyout|merge with/i],
  ["funding", /raises|funding round|series [a-z]|investment|backed by|valuation/i],
  ["partnership", /partner|joint venture|alliance|collaborat|signs .* deal/i],
  ["facility_opening", /opens|now operational|goes live|comes online|ribbon/i],
  ["capacity_expansion", /expansion|expands|adds .*mw|additional capacity|phase \d/i],
  ["facility_announcement", /announces|plans|to build|breaks ground|new campus|new facility/i],
  ["product_launch", /launch|unveil|introduces|releases|now available/i],
  ["executive_appointment", /appoints|names .* ceo|new ceo|leadership|joins as/i],
  ["regulatory_change", /permit|approv|ferc|regulation|clears|zoning/i],
  ["patent", /patent/i],
  ["research_publication", /paper|breakthrough|published|study finds|researchers/i],
  ["production_change", /shutdown|halts|ramps|production|fab .*utilization/i],
];
const TRIGGER_DEFAULT_KIND: Record<string, NewsEventType> = {
  facility: "facility_announcement",
  facility_opening: "facility_opening",
  capacity_expansion: "capacity_expansion",
  funding: "funding",
  acquisition: "acquisition",
  ipo: "ipo",
  partnership: "partnership",
  product_launch: "product_launch",
  earnings: "funding",
  leadership: "executive_appointment",
  publication: "research_publication",
  regulatory: "regulatory_change",
  patent: "patent",
  production: "production_change",
};

export function classifyNewsEvent(
  trigger: string,
  title: string,
  snippet: string,
  nerEvent?: string,
): NewsEventType {
  const hay = `${title}\n${snippet}\n${nerEvent ?? ""}`;
  for (const [kind, re] of KIND_KEYWORDS) {
    if (re.test(hay)) return kind;
  }
  return TRIGGER_DEFAULT_KIND[trigger] ?? "facility_announcement";
}

export async function scanAnnouncements(
  limit = 3,
  trigger: string = "facility",
): Promise<AnnouncementResult> {
  const kind = (TRIGGER_QUERIES[trigger] ? trigger : "facility") as TriggerKind;
  const runId = randomUUID();
  await db.insert(agentRuns).values({
    id: runId,
    agentId: "announcement-agent",
    type: "announcement_scan",
    status: "running",
    metrics: { limit, trigger: kind },
  });
  const created: AnnouncementResult["proposals"] = [];
  const failures: AnnouncementResult["failures"] = [];
  try {
    const hits = await webSearch(TRIGGER_QUERIES[kind], 8, { timeRange: "month" });
    // Dedup against canonical sources AND urls already staged in pending
    // proposals (scan stages rows in payloads now — never inserts directly).
    const existing = await db.select({ url: sources.url }).from(sources);
    const seen = new Set(existing.map((r) => r.url));
    const pending = await db
      .select({ payload: proposals.payload })
      .from(proposals)
      .where(eq(proposals.status, "pending"))
      .limit(200);
    for (const p of pending) {
      const pl = (p.payload ?? {}) as any;
      for (const s of pl.sources ?? []) if (s?.url) seen.add(s.url);
      if (pl.announcement?.url) seen.add(pl.announcement.url);
    }
    const fresh = hits.filter((h) => h.url && !seen.has(h.url)).slice(0, limit);

    for (const h of fresh) {
      try {
        const nerMessages = (strict: boolean) => [
          {
            role: "system",
            content:
              "Extract infrastructure-announcement subjects. Output valid JSON only.",
          },
          {
            role: "user",
            content: `Trigger kind: ${kind}\nHeadline: ${h.title}\nSnippet: ${h.content.slice(0, 800)}\n\nReturn JSON: {"company": "<operating company or null>", "facility": "<named facility/site or null>", "capacity_mw": <number or null>, "location": "<place or null>", "amount": "<funding/deal amount or null>", "counterparty": "<acquirer/partner/investor or null>", "event": "<one line: what happened>"}${strict ? " Return ONLY the JSON object, no other text." : ""}`,
          },
        ];
        type Ner = {
          company?: string;
          facility?: string;
          capacity_mw?: number;
          location?: string;
          amount?: string;
          counterparty?: string;
          event?: string;
        };
        let ner: Ner;
        try {
          ner = extractFirstJSON(
            await chatCompletion({
              model: defaultModel("discovery"),
              role: "discovery",
              messages: nerMessages(false) as any,
            }),
          );
        } catch {
          // One strict retry, then give up (recorded in failures).
          ner = extractFirstJSON(
            await chatCompletion({
              model: defaultModel("discovery"),
              role: "discovery",
              messages: nerMessages(true) as any,
            }),
          );
        }
        const name = ner.company || ner.facility || h.title;
        const outcome = await runResearch(name);
        // Attach the announcement as evidence + tag the research type so the
        // auto-publish rule can recognize announcement-sourced proposals.
        // The source row is STAGED in the pending payload only — materialize
        // dedups + hashes on approve, so the canonical DB is never touched
        // here (§13 invariant).
        const [prop] = await db
          .select()
          .from(proposals)
          .where(eq(proposals.id, outcome.proposalId))
          .limit(1);
        if (prop) {
          const payload = (prop.payload ?? {}) as any;
          const srcs: any[] = payload.sources ?? [];
          if (!srcs.find((s) => s.url === h.url)) {
            srcs.push({ url: h.url, title: h.title, type: "news_article" });
          }
          payload.sources = srcs;
          payload.announcement = {
            title: h.title,
            url: h.url,
            trigger: kind,
            capacity_mw: ner.capacity_mw ?? null,
            location: ner.location ?? null,
            amount: ner.amount ?? null,
            counterparty: ner.counterparty ?? null,
            event: ner.event ?? null,
          };
          // Classified news event (§25): staged for materialize, which
          // creates the type:event row + typed event emission on approve.
          payload.news_event = {
            kind: classifyNewsEvent(kind, h.title, h.content, ner.event),
            title: h.title,
            url: h.url,
            company: ner.company ?? null,
            facility: ner.facility ?? null,
            capacity_mw: ner.capacity_mw ?? null,
            location: ner.location ?? null,
            amount: ner.amount ?? null,
            counterparty: ner.counterparty ?? null,
            event: ner.event ?? null,
          };
          await db
            .update(proposals)
            .set({ payload, researchType: "announcement_watch" })
            .where(eq(proposals.id, outcome.proposalId));
        }
        created.push({
          announcement: h.title,
          entity: outcome.entityName,
          proposalId: outcome.proposalId,
        });
      } catch (err) {
        failures.push({ announcement: h.title, error: String(err).slice(0, 200) });
      }
    }
    // Stage ALL hits in the run metrics — including over-limit drops that
    // would otherwise vanish silently. The new_events queue surfaces the
    // unprocessed ones for follow-up.
    const failedTitles = new Set(failures.map((f) => f.announcement));
    const dropped = hits.filter((h) => h.url && !seen.has(h.url)).slice(limit);
    await db
      .update(agentRuns)
      .set({
        status: "finished",
        finishedAt: new Date(),
        metrics: {
          limit,
          trigger: kind,
          count: created.length,
          failures: failures.length,
          failure_items: failures.slice(0, 10),
          proposal_ids: created.map((c) => c.proposalId),
          staged: [
            ...fresh.map((h) => ({
              title: h.title,
              url: h.url,
              trigger: kind,
              processed: !failedTitles.has(h.title),
            })),
            ...dropped.slice(0, 20).map((h) => ({
              title: h.title,
              url: h.url,
              trigger: kind,
              processed: false,
            })),
          ],
        },
      })
      .where(eq(agentRuns.id, runId));
    return { count: created.length, proposals: created, failures, runId };
  } catch (err) {
    await db
      .update(agentRuns)
      .set({ status: "failed", finishedAt: new Date(), metrics: { limit, error: String(err) } })
      .where(eq(agentRuns.id, runId));
    throw err;
  }
}
