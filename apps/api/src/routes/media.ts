import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { uploadBuffer, publicUrl, r2Enabled } from "../lib/r2";
import { agentAuth } from "../lib/auth";

export const mediaRouter = new Hono();

const uploadSchema = z.object({
  key: z.string().min(1),
  contentBase64: z.string().min(1),
  contentType: z.string().default("application/octet-stream"),
});

mediaRouter.post("/upload", agentAuth("publish"), zValidator("json", uploadSchema), async (c) => {
  if (!r2Enabled) return c.json({ error: "R2 not configured" }, 501);
  const body = c.req.valid("json");
  const buffer = Buffer.from(body.contentBase64, "base64");
  const url = await uploadBuffer(body.key, buffer, body.contentType);
  return c.json({ key: body.key, url }, 201);
});

mediaRouter.get("/url", (c) => {
  const key = c.req.query("key") ?? "";
  return c.json({ url: publicUrl(key) });
});
