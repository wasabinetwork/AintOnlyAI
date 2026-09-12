import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";

export const load: PageLoad = async ({ fetch }) => {
  const [health, status, queues] = await Promise.all([
    fetch("https://api.aintonlyai.world/health").then((r) => r.json()).catch(() => ({ status: "down" })),
    apiGet<any>("/api/v1/agents/status", fetch).catch(() => ({})),
    apiGet<any>("/api/v1/browse/queues?limit=1", fetch).catch(() => ({})),
  ]);
  return { health, status, queues };
};
