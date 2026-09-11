import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";

export const load: PageLoad = async ({ fetch }) => {
  const metrics = await apiGet<any>("/api/v1/browse/metrics", fetch);
  return { metrics };
};
