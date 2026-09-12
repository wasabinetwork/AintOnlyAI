import type { SourceType } from "@aintonlyai/shared";

// A source connector fetches typed evidence from one public API.
// Contract: never throw (catch internally, return []), bounded latency,
// pre-typed results so extraction preserves provenance instead of "web".
export interface ConnectorResult {
  title: string;
  url: string;
  content: string;
  sourceType: SourceType;
  publisher: string;
}

export interface SourceConnector {
  /** Stable name for logs/metrics (e.g. "edgar"). */
  name: string;
  /** Fetch up to n items relevant to the query. Must not throw. */
  fetch(query: string, n: number): Promise<ConnectorResult[]>;
}

export async function withTimeout<T>(p: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${name} timeout after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function safeFetch(
  url: string,
  init: RequestInit,
  name: string,
  ms = 15000,
): Promise<Response> {
  const res = await withTimeout(fetch(url, init), ms, name);
  if (!res.ok) throw new Error(`${name} error ${res.status}`);
  return res;
}
