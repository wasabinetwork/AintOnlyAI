import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { proposals, sources, agentRuns } from "../db/schema";
import { webSearch } from "./search";
import { chatJSON, defaultModel } from "./llm";
import { runResearch } from "./agents";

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

export async function scanAnnouncements(limit = 3): Promise<AnnouncementResult> {
  const runId = randomUUID();
  await db.insert(agentRuns).values({
    id: runId,
    agentId: "announcement-agent",
    type: "announcement_scan",
    status: "running",
    metrics: { limit },
  });
  const created: AnnouncementResult["proposals"] = [];
  const failures: AnnouncementResult["failures"] = [];
  try {
    const hits = await webSearch(
      "new AI data center announcement campus MW capacity expansion",
      8,
      { timeRange: "month" },
    );
    const existing = await db.select({ url: sources.url }).from(sources);
    const seen = new Set(existing.map((r) => r.url));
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
            content: `Headline: ${h.title}\nSnippet: ${h.content.slice(0, 800)}\n\nReturn JSON: {"company": "<operating company or null>", "facility": "<named facility/site or null>", "capacity_mw": <number or null>, "location": "<place or null>"}${
              strict ? " Return ONLY the JSON object, no other text." : ""
            }`,
          },
        ];
        type Ner = {
          company?: string;
          facility?: string;
          capacity_mw?: number;
          location?: string;
        };
        let ner: Ner;
        try {
          ner = await chatJSON<Ner>({
            model: defaultModel("discovery"),
            messages: nerMessages(false) as any,
          });
        } catch {
          // LLMs sometimes trail prose after the JSON object — one strict retry.
          ner = await chatJSON<Ner>({
            model: defaultModel("discovery"),
            messages: nerMessages(true) as any,
          });
        }
        const name = ner.company || ner.facility || h.title;
        const outcome = await runResearch(name);
        // Attach the announcement as evidence + tag the research type so the
        // auto-publish rule can recognize announcement-sourced proposals.
        // Also insert the source row now so the next scan dedupes this URL.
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
            capacity_mw: ner.capacity_mw ?? null,
            location: ner.location ?? null,
          };
          await db
            .update(proposals)
            .set({ payload, researchType: "announcement_watch" })
            .where(eq(proposals.id, outcome.proposalId));
          await db
            .insert(sources)
            .values({
              id: `src_${randomUUID().slice(0, 10)}`,
              type: "news_article",
              title: h.title,
              url: h.url,
              publisher: "",
              reliability: "0.7",
            })
            .onConflictDoNothing();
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
    await db
      .update(agentRuns)
      .set({
        status: "finished",
        finishedAt: new Date(),
        metrics: { limit, count: created.length, failures: failures.length },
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
