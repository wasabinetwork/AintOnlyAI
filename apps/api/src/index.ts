import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import "dotenv/config";

import { publicThrottle, optionalOrg } from "./lib/auth";
import { entitiesRouter, buildTypeRouter, graphHandler, impactHandler, graphQueryHandler } from "./routes/entities";
import { browseRouter } from "./routes/browse";
import { ingestionRouter } from "./routes/ingestion";
import { proposalsRouter, agentRunsRouter } from "./routes/proposals";
import { agentsRouter } from "./routes/agents";
import { webhooksRouter } from "./routes/webhooks";
import { mediaRouter } from "./routes/media";
import { keysRouter } from "./routes/keys";
import { billingRouter } from "./routes/billing";
import { exportRouter } from "./routes/export";
import { openapiRouter } from "./routes/openapi";

const app = new Hono();

app.use("*", logger());
app.use(
  "*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["content-type", "x-api-key", "authorization"],
  }),
);

app.get("/", (c) => c.json({ name: "AintOnlyAI API", version: "0.1.0", docs: "/api/v1" }));
app.get("/health", (c) => c.json({ status: "ok" }));

const v1 = new Hono();

// Keyless abuse floor (§35 Public tier): 600 req/h per IP. Keyed requests
// bypass (their key budget + cost weighting apply instead).
v1.use("*", publicThrottle());
// Org scope (§35 Enterprise): attaches caller org for visibility filtering.
// Keyless callers see public rows only.
v1.use("*", optionalOrg());

v1.route("/entities", entitiesRouter);
v1.get("/graph/query", graphQueryHandler);
v1.get("/graph/:entityId", graphHandler);
v1.get("/graph/:entityId/impact", impactHandler);
v1.route("/companies", buildTypeRouter("company"));
v1.route("/projects", buildTypeRouter("project"));
v1.route("/technologies", buildTypeRouter("technology"));
v1.route("/research", buildTypeRouter("research_lab"));
v1.route("/browse", browseRouter);
v1.route("/ingestion", ingestionRouter);
v1.route("/proposals", proposalsRouter);
v1.route("/agents", agentsRouter);
v1.route("/agent-runs", agentRunsRouter);
v1.route("/webhooks", webhooksRouter);
v1.route("/media", mediaRouter);
v1.route("/keys", keysRouter);
v1.route("/billing", billingRouter);
v1.route("/export", exportRouter);
v1.route("/", openapiRouter);

app.route("/api/v1", v1);

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`AintOnlyAI API listening on http://localhost:${info.port}`);
});

export default app;
