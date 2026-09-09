import type { PageServerLoad, Actions } from "./$types";
import { env } from "$env/dynamic/private";
import { fail } from "@sveltejs/kit";

const API = env.PUBLIC_API_BASE ?? "http://localhost:8787";
const KEY = env.ADMIN_API_KEY ?? "";

async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { "content-type": "application/json", "x-api-key": KEY, ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`API ${res.status}`);
  return (await res.json()) as T;
}

export const load: PageServerLoad = async () => {
  const [proposals, runs, status] = await Promise.all([
    api<{ results: any[] }>("/api/v1/proposals?status=pending").catch(() => ({ results: [] })),
    api<{ results: any[] }>("/api/v1/agent-runs").catch(() => ({ results: [] })),
    api<{ search_provider: string; llm_configured: boolean; base_url: string }>("/api/v1/agents/status").catch(() => ({
      search_provider: "n/a",
      llm_configured: false,
      base_url: "",
    })),
  ]);
  const all = await api<{ results: any[] }>("/api/v1/proposals").catch(() => ({ results: [] }));
  return {
    pending: proposals.results ?? [],
    all: all.results ?? [],
    runs: runs.results ?? [],
    status,
  };
};

export const actions: Actions = {
  approve: async ({ request }) => {
    const f = await request.formData();
    const id = f.get("id")?.toString();
    if (!id) return fail(400, { error: "missing id" });
    await api(`/api/v1/proposals/${id}/approve`, { method: "POST" }).catch(() => {});
    return { ok: true, id };
  },
  reject: async ({ request }) => {
    const f = await request.formData();
    const id = f.get("id")?.toString();
    if (!id) return fail(400, { error: "missing id" });
    await api(`/api/v1/proposals/${id}/reject`, { method: "POST" }).catch(() => {});
    return { ok: true, id };
  },
  research: async ({ request }) => {
    const f = await request.formData();
    const name = f.get("name")?.toString();
    if (!name) return fail(400, { error: "missing name" });
    const result = await api("/api/v1/agents/research", {
      method: "POST",
      body: JSON.stringify({ name }),
    }).catch((e) => ({ error: String(e) }));
    return { result };
  },
};
