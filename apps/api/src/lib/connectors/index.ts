import type { SourceConnector, ConnectorResult } from "./types";
import { edgarConnector } from "./edgar";
import { githubConnector } from "./github";
import { arxivConnector } from "./arxiv";
import { openalexConnector } from "./openalex";
import { patentsConnector } from "./patents";
import { stackexchangeConnector } from "./stackexchange";
import { govinfoConnector } from "./govinfo";

export type { SourceConnector, ConnectorResult };

const ALL: SourceConnector[] = [
  edgarConnector,
  githubConnector,
  arxivConnector,
  openalexConnector,
  patentsConnector,
  stackexchangeConnector,
  govinfoConnector,
];

/** Fan out across connectors in parallel (each bounded + soft-failing).
 * Per-connector detail (count, latency, error) is returned — no more silent
 * `[]` swallowing which connector failed (§29 connector visibility). */
export interface ConnectorDetail {
  count: number;
  ms: number;
  error?: string;
}
export async function fetchByType(
  query: string,
  perConnector = 2,
  only?: string[],
): Promise<{
  results: ConnectorResult[];
  byConnector: Record<string, number>;
  details: Record<string, ConnectorDetail>;
}> {
  const picks = only ? ALL.filter((c) => only.includes(c.name)) : ALL;
  const settled = await Promise.all(
    picks.map(async (c) => {
      const t0 = Date.now();
      try {
        const results = await c.fetch(query, perConnector);
        return { name: c.name, results, ms: Date.now() - t0 };
      } catch (err) {
        return {
          name: c.name,
          results: [] as ConnectorResult[],
          ms: Date.now() - t0,
          error: String(err).slice(0, 200),
        };
      }
    }),
  );
  const byConnector: Record<string, number> = {};
  const details: Record<string, ConnectorDetail> = {};
  const results: ConnectorResult[] = [];
  for (const s of settled) {
    byConnector[s.name] = s.results.length;
    details[s.name] = { count: s.results.length, ms: s.ms, ...(s.error ? { error: s.error } : {}) };
    results.push(...s.results);
  }
  return { results, byConnector, details };
}
