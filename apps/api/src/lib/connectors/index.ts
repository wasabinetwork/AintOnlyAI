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

/** Fan out across connectors in parallel (each bounded + soft-failing). */
export async function fetchByType(
  query: string,
  perConnector = 2,
  only?: string[],
): Promise<{ results: ConnectorResult[]; byConnector: Record<string, number> }> {
  const picks = only ? ALL.filter((c) => only.includes(c.name)) : ALL;
  const settled = await Promise.all(
    picks.map(async (c) => {
      try {
        return { name: c.name, results: await c.fetch(query, perConnector) };
      } catch {
        return { name: c.name, results: [] as ConnectorResult[] };
      }
    }),
  );
  const byConnector: Record<string, number> = {};
  const results: ConnectorResult[] = [];
  for (const s of settled) {
    byConnector[s.name] = s.results.length;
    results.push(...s.results);
  }
  return { results, byConnector };
}
