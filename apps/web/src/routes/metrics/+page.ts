import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";

export const load: PageLoad = async ({ fetch }) => {
  const [metrics, history] = await Promise.all([
    apiGet<any>("/api/v1/browse/metrics", fetch),
    apiGet<{ results: any[] }>("/api/v1/browse/metrics/history?days=90", fetch).catch(
      () => ({ results: [] }),
    ),
  ]);
  return { metrics, history: history.results ?? [] };
};
