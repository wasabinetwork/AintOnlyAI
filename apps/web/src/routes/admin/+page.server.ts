import type { PageServerLoad, Actions } from "./$types";
import { env } from "$env/dynamic/private";
import { fail } from "@sveltejs/kit";

// NOTE: on Cloudflare Pages the server must read runtime env from platform.env
// ($env/dynamic/private alone does not see Pages env vars at runtime).
function config(platform: unknown) {
  const penv =
    ((platform as { env?: Record<string, string | undefined> } | undefined)?.env) ?? {};
  return {
    API: penv.PUBLIC_API_BASE ?? env.PUBLIC_API_BASE ?? "http://localhost:8787",
    KEY: penv.ADMIN_API_KEY ?? env.ADMIN_API_KEY ?? "",
  };
}

async function api<T = any>(
  API: string,
  KEY: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { "content-type": "application/json", "x-api-key": KEY, ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`API ${res.status} ${path}`);
  return (await res.json()) as T;
}

export const load: PageServerLoad = async ({ platform }) => {
  const { API, KEY } = config(platform);
  let apiError: string | null = null;
  const safe = async <T>(path: string, fallback: T): Promise<T> => {
    try {
      return await api<T>(API, KEY, path);
    } catch (e) {
      apiError = e instanceof Error ? e.message : String(e);
      return fallback;
    }
  };
  const [proposals, runs, status, queues, failedRuns, changes, sources] = await Promise.all([
    safe<{ results: any[] }>("/api/v1/proposals?status=pending", { results: [] }),
    safe<{ results: any[] }>("/api/v1/agent-runs?limit=30", { results: [] }),
    safe<{ search_provider: string; llm_configured: boolean; base_url: string }>(
      "/api/v1/agents/status",
      { search_provider: "n/a", llm_configured: false, base_url: "" },
    ),
    safe<Record<string, { count: number; sample: any[] }>>("/api/v1/browse/queues", {}),
    safe<{ results: any[] }>("/api/v1/agent-runs?status=failed&limit=20", { results: [] }),
    safe<{ results: any[] }>("/api/v1/browse/change-events?limit=20", { results: [] }),
    safe<{ results: any[] }>("/api/v1/browse/sources?limit=100", { results: [] }),
  ]);
  const all = await safe<{ results: any[] }>("/api/v1/proposals", { results: [] });
  const keys = await safe<{ results: any[] }>("/api/v1/keys", { results: [] });
  const keyRequests = await safe<{ results: any[] }>("/api/v1/keys/requests?status=pending", { results: [] });
  return {
    pending: proposals.results ?? [],
    all: all.results ?? [],
    runs: runs.results ?? [],
    failedRuns: failedRuns.results ?? [],
    queues,
    changes: changes.results ?? [],
    sources: sources.results ?? [],
    status,
    apiError,
    apiBase: API,
    keys: keys.results ?? [],
    keyRequests: keyRequests.results ?? [],
  };
};

export const actions: Actions = {
  approve: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const id = f.get("id")?.toString();
    if (!id) return fail(400, { error: "missing id" });
    await api(API, KEY, `/api/v1/proposals/${id}/approve`, { method: "POST" }).catch(() => {});
    return { ok: true, id };
  },
  reject: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const id = f.get("id")?.toString();
    if (!id) return fail(400, { error: "missing id" });
    await api(API, KEY, `/api/v1/proposals/${id}/reject`, { method: "POST" }).catch(() => {});
    return { ok: true, id };
  },
  issueKey: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const name = f.get("name")?.toString();
    if (!name) return fail(400, { error: "missing name" });
    const permissions = f.getAll("permissions").map(String).filter((p) => ["read", "research", "propose", "publish"].includes(p));
    const rateLimit = Math.min(Math.max(Number(f.get("rateLimit") ?? 1000) || 1000, 1), 100000);
    try {
      const created = await api(API, KEY, "/api/v1/keys", {
        method: "POST",
        body: JSON.stringify({ name, permissions: permissions.length ? permissions : ["read"], rateLimit }),
      });
      return { newKey: created };
    } catch (e) {
      return fail(500, { error: e instanceof Error ? e.message : "issue failed" });
    }
  },
  approveKeyRequest: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const id = f.get("id")?.toString();
    if (!id) return fail(400, { error: "missing id" });
    try {
      const created = await api(API, KEY, `/api/v1/keys/${id}/approve-request`, { method: "POST" });
      return { approvedKey: created };
    } catch (e) {
      return fail(500, { error: e instanceof Error ? e.message : "approve failed" });
    }
  },
  rejectKeyRequest: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const id = f.get("id")?.toString();
    if (!id) return fail(400, { error: "missing id" });
    try {
      await api(API, KEY, `/api/v1/keys/${id}/reject-request`, { method: "POST" });
      return { rejectedKey: id };
    } catch (e) {
      return fail(500, { error: e instanceof Error ? e.message : "reject failed" });
    }
  },
  revokeKey: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const id = f.get("id")?.toString();
    if (!id) return fail(400, { error: "missing id" });
    try {
      await api(API, KEY, `/api/v1/keys/${id}`, { method: "DELETE" });
      return { revoked: id };
    } catch (e) {
      return fail(500, { error: e instanceof Error ? e.message : "revoke failed" });
    }
  },
  research: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const name = f.get("name")?.toString();
    if (!name) return fail(400, { error: "missing name" });
    const result = await api(API, KEY, "/api/v1/agents/research", {
      method: "POST",
      body: JSON.stringify({ name }),
    }).catch((e) => ({ error: String(e) }));
    return { result };
  },
  lookupEntity: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const slug = f.get("slug")?.toString()?.toLowerCase().trim();
    if (!slug) return fail(400, { error: "missing slug" });
    try {
      const e = await api<any>(API, KEY, `/api/v1/entities/${encodeURIComponent(slug)}`);
      const [rels, clms] = await Promise.all([
        api<{ results: any[] }>(API, KEY, `/api/v1/entities/${encodeURIComponent(slug)}/relationships`).catch(() => ({ results: [] })),
        api<{ results: any[] }>(API, KEY, `/api/v1/entities/${encodeURIComponent(slug)}/claims`).catch(() => ({ results: [] })),
      ]);
      return {
        lookup: {
          slug: e.slug,
          name: e.name,
          type: e.type,
          categories: e.categories ?? [],
          confidence: e.confidence,
          rels: rels.results.length,
          claims: clms.results.length,
        },
      };
    } catch {
      return fail(404, { error: "entity not found" });
    }
  },
  mergeEntities: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const loser = f.get("loser")?.toString()?.toLowerCase().trim();
    const winner = f.get("winner")?.toString()?.toLowerCase().trim();
    const confirm = f.get("confirm")?.toString();
    if (!loser || !winner || loser === winner) {
      return fail(400, { error: "two different slugs required" });
    }
    if (confirm !== `${loser}>${winner}`) {
      return fail(400, { error: "type 'loser>winner' to confirm" });
    }
    try {
      const res = await api<any>(API, KEY, `/api/v1/entities/${encodeURIComponent(loser)}/merge`, {
        method: "POST",
        body: JSON.stringify({ into: winner }),
      });
      return { merged: res };
    } catch (e) {
      return fail(500, { error: e instanceof Error ? e.message : "merge failed" });
    }
  },
  deleteEntity: async ({ request, platform }) => {
    const { API, KEY } = config(platform);
    const f = await request.formData();
    const slug = f.get("slug")?.toString();
    const confirm = f.get("confirm")?.toString();
    if (!slug || confirm !== slug) return fail(400, { error: "type the slug to confirm" });
    try {
      const res = await api<any>(API, KEY, `/api/v1/entities/${encodeURIComponent(slug)}`, {
        method: "DELETE",
      });
      return { deleted: res };
    } catch (e) {
      return fail(500, { error: e instanceof Error ? e.message : "delete failed" });
    }
  },
};
