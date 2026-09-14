import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";

export const load: PageLoad = async ({ fetch }) => {
  try {
    const d = await apiGet<{
      plans: unknown[];
      token_tiers: unknown[];
      token_contract: string | null;
    }>("/api/v1/billing/plans", fetch);
    return { plans: d.plans ?? [], tokenTiers: d.token_tiers ?? [], tokenContract: d.token_contract ?? null };
  } catch {
    return { plans: [], tokenTiers: [], tokenContract: null };
  }
};
