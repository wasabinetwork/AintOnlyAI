import type { Context } from "hono";
import { createMiddleware } from "hono/factory";

// Simple API-key gate for mutation routes. If ADMIN_API_KEY is not set, the
// gate is open (local dev convenience). In production always set ADMIN_API_KEY.
export function protect() {
  return createMiddleware(async (c: Context, next) => {
    const required = process.env.ADMIN_API_KEY;
    if (!required) {
      await next();
      return;
    }
    const headerKey =
      c.req.header("x-api-key") ||
      c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ||
      "";
    if (headerKey !== required) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  });
}

export function getApiKey(c: Context): string | null {
  return (
    c.req.header("x-api-key") ||
    c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ||
    null
  );
}
