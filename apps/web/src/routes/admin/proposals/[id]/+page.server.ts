import type { PageServerLoad, Actions } from "./$types";
import { env } from "$env/dynamic/private";
import { fail, redirect } from "@sveltejs/kit";

// Same runtime-env pattern as the /admin loader: platform.env first
// (Cloudflare Pages), $env/dynamic/private as fallback (local dev).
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

export const load: PageServerLoad = async ({ params, platform }) => {
  const { API, KEY } = config(platform);
  try {
    const [proposal, existing] = await Promise.all([
      api<any>(API, KEY, `/api/v1/proposals/${params.id}`),
      api<{ results: any[] }>(API, KEY, "/api/v1/entities?limit=200").catch(() => ({
        results: [],
      })),
    ]);
    return {
      proposal,
      existingSlugs: new Set((existing.results ?? []).map((e) => e.slug)),
      apiError: null as string | null,
      apiBase: API,
    };
  } catch (e) {
    return {
      proposal: null,
      existingSlugs: new Set<string>(),
      apiError: e instanceof Error ? e.message : String(e),
      apiBase: API,
    };
  }
}

export const actions: Actions = {
  approve: async ({ params, platform }) => {
    const { API, KEY } = config(platform);
    try {
      await api(API, KEY, `/api/v1/proposals/${params.id}/approve`, { method: "POST" });
    } catch {
      return fail(500, { error: "approve failed" });
    }
    throw redirect(303, "/admin");
  },
  reject: async ({ params, platform }) => {
    const { API, KEY } = config(platform);
    try {
      await api(API, KEY, `/api/v1/proposals/${params.id}/reject`, { method: "POST" });
    } catch {
      return fail(500, { error: "reject failed" });
    }
    throw redirect(303, "/admin");
  },
};
