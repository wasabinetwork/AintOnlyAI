import { PUBLIC_API_BASE } from "$env/static/public";

export const API_BASE = PUBLIC_API_BASE ?? "http://localhost:8787";

export async function apiGet<T>(path: string, fetchFn: typeof fetch): Promise<T> {
  const res = await fetchFn(`${API_BASE}${path}`);
  if (!res.ok) {
    throw new Error(`API request failed: ${res.status} ${path}`);
  }
  return (await res.json()) as T;
}
