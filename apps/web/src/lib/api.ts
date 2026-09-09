export const API_BASE =
  (import.meta.env.PUBLIC_API_BASE as string | undefined) ?? "http://localhost:8787";

export async function apiGet<T>(path: string, fetchFn: typeof fetch): Promise<T> {
  const res = await fetchFn(`${API_BASE}${path}`);
  if (!res.ok) {
    throw new Error(`API request failed: ${res.status} ${path}`);
  }
  return (await res.json()) as T;
}
