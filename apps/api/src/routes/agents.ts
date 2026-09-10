import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { protect } from "../lib/auth";
import { runResearch, runDiscovery } from "../lib/agents";
import { searchProvider } from "../lib/search";

export const agentsRouter = new Hono();

const researchSchema = z.object({
  name: z.string().min(1),
});

agentsRouter.post("/research", protect(), zValidator("json", researchSchema), async (c) => {
  try {
    const { name } = c.req.valid("json");
    const outcome = await runResearch(name);
    return c.json({ ...outcome, status: "proposal_created" }, 202);
  } catch (err) {
    return c.json({ error: "research_failed", detail: String(err) }, 500);
  }
});

const discoverSchema = z.object({
  vertical: z.string().min(1),
});

agentsRouter.post("/discover", protect(), zValidator("json", discoverSchema), async (c) => {
  try {
    const { vertical } = c.req.valid("json");
    const { candidates, runId } = await runDiscovery(vertical);
    return c.json({ vertical, count: candidates.length, candidates, runId }, 200);
  } catch (err) {
    return c.json({ error: "discovery_failed", detail: String(err) }, 500);
  }
});

agentsRouter.get("/status", (c) => {
  return c.json({
    search_provider: searchProvider(),
    llm_configured: Boolean(process.env.OPENAI_API_KEY),
    base_url: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
  });
});
