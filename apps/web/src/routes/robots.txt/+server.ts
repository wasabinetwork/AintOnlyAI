import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async () => {
  const body = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /admin",
    "Sitemap: https://aintonlyai.world/sitemap.xml",
  ].join("\n");
  return new Response(body, { headers: { "content-type": "text/plain" } });
};
