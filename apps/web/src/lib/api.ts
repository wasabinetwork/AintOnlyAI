import { env } from "$env/dynamic/public";

export const API_BASE = env.PUBLIC_API_BASE ?? "https://api.aintonlyai.world";

export async function apiGet<T>(path: string, fetchFn: typeof fetch): Promise<T> {
  const res = await fetchFn(`${API_BASE}${path}`);
  if (!res.ok) {
    throw new Error(`API request failed: ${res.status} ${path}`);
  }
  return (await res.json()) as T;
}

// Canonical entity URL: /{type}/{slug}. Single source of truth for every
// link builder — never hardcode /company/ again.
export function entityUrl(e: { type: string; slug: string }): string {
  return `/${e.type}/${e.slug}`;
}
