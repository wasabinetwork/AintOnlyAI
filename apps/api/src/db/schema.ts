import {
  pgTable,
  text,
  integer,
  bigint,
  numeric,
  jsonb,
  timestamp,
  uuid,
  boolean,
  index,
  customType,
} from "drizzle-orm/pg-core";

// pgvector embedding (semantic search §32). Stored as float array text;
// queried via raw cosine-distance SQL (see graph-search.ts).
const vector1536 = customType<{ data: number[] }>({
  dataType() {
    return "vector(1536)";
  },
});
import {
  ENTITY_TYPES,
  PREDICATES,
  SOURCE_TYPES,
  EVENT_TYPES,
  PROPOSAL_STATUSES,
} from "@aintonlyai/shared";

// NOTE: columns use `text` rather than native Postgres ENUMs. The allowed
// values are enforced in the application layer via the const unions exported
// from @aintonlyai/shared, which keeps migrations simple and portable.
export const ENTITY_TYPE_VALUES = ENTITY_TYPES;
export const PREDICATE_VALUES = PREDICATES;
export const SOURCE_TYPE_VALUES = SOURCE_TYPES;
export const EVENT_TYPE_VALUES = EVENT_TYPES;
export const PROPOSAL_STATUS_VALUES = PROPOSAL_STATUSES;

export const entities = pgTable(
  "entities",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
    description: text("description").notNull().default(""),
    website: text("website").notNull().default(""),
    country: text("country").notNull().default(""),
    founded: integer("founded"),
    status: text("status").notNull().default("active"),
    categories: jsonb("categories").$type<string[]>().notNull().default([]),
    subcategories: jsonb("subcategories").$type<string[]>().notNull().default([]),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull().default({}),
    confidence: numeric("confidence", { precision: 3, scale: 2 }).notNull().default("0"),
    aiAdjacencyScore: integer("ai_adjacency_score"),
    criticalityScore: integer("criticality_score"),
    visibility: text("visibility").notNull().default("public"),
    orgId: text("org_id").references(() => organizations.id),
    embedding: vector1536("embedding"),
    ticker: text("ticker"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    lastResearchedAt: timestamp("last_researched_at", { withTimezone: true }),
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    nextResearchAt: timestamp("next_research_at", { withTimezone: true }),
  },
  (t) => [
    index("entities_type_idx").on(t.type),
    index("entities_name_idx").on(t.name),
  ],
);

export const sources = pgTable("sources", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  title: text("title").notNull().default(""),
  url: text("url").notNull().default(""),
  publisher: text("publisher").notNull().default(""),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  retrievedAt: timestamp("retrieved_at", { withTimezone: true }).notNull().defaultNow(),
  contentHash: text("content_hash").notNull().default(""),
  reliability: numeric("reliability", { precision: 3, scale: 2 }).notNull().default("0"),
});

export const claims = pgTable(
  "claims",
  {
    id: text("id").primaryKey(),
    subjectEntityId: text("subject_entity_id").references(() => entities.id),
    predicate: text("predicate"),
    objectEntityId: text("object_entity_id").references(() => entities.id),
    objectText: text("object_text"),
    statement: text("statement").notNull(),
    confidence: numeric("confidence", { precision: 3, scale: 2 }).notNull().default("0"),
    verified: boolean("verified").notNull().default(false),
    agentId: text("agent_id"),
    sourceIds: jsonb("source_ids").$type<string[]>().notNull().default([]),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validTo: timestamp("valid_to", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("claims_subject_idx").on(t.subjectEntityId)],
);

export const relationships = pgTable(
  "relationships",
  {
    id: text("id").primaryKey(),
    subjectId: text("subject_id").references(() => entities.id),
    predicate: text("predicate").notNull(),
    objectId: text("object_id").references(() => entities.id),
    agentId: text("agent_id"),
    verified: boolean("verified").notNull().default(false),
    confidence: numeric("confidence", { precision: 3, scale: 2 }).notNull().default("0"),
    sourceIds: jsonb("source_ids").$type<string[]>().notNull().default([]),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validTo: timestamp("valid_to", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("rel_subject_idx").on(t.subjectId),
    index("rel_object_idx").on(t.objectId),
  ],
);

export const events = pgTable(
  "events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    type: text("type").notNull(),
    entityId: text("entity_id").references(() => entities.id),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("events_type_idx").on(t.type), index("events_entity_idx").on(t.entityId)],
);

export const metricSnapshots = pgTable("metric_snapshots", {
  id: uuid("id").defaultRandom().primaryKey(),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
  periodDays: integer("period_days").notNull().default(30),
  entities: integer("entities").notNull(),
  researched: integer("researched").notNull(),
  verifiedClaims: integer("verified_claims").notNull(),
  totalClaims: integer("total_claims").notNull(),
  relationships: integer("relationships").notNull(),
  orphans: integer("orphans").notNull(),
  freshCount: integer("fresh_count").notNull(),
  slaMeeting: integer("sla_meeting").notNull(),
  compositeV1: numeric("composite_v1", { precision: 20, scale: 4 }).notNull(),
  compositeV2: numeric("composite_v2", { precision: 20, scale: 6 }).notNull(),
});

export const changeEvents = pgTable("change_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  entityId: text("entity_id").references(() => entities.id),
  field: text("field").notNull(),
  oldValue: jsonb("old_value"),
  newValue: jsonb("new_value"),
  sourceIds: jsonb("source_ids").$type<string[]>().notNull().default([]),
  confidence: numeric("confidence", { precision: 3, scale: 2 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const agentRuns = pgTable("agent_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  agentId: text("agent_id").notNull(),
  type: text("type").notNull(),
  status: text("status").notNull().default("running"),
  metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull().default({}),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

// Durable work queue (§30): cron posts jobs, the worker path claims + runs
// them with retry/backoff/DLQ. Survives crashes and overlapping ticks —
// direct-call endpoints stay for compat and one-off runs.
export const agentJobs = pgTable("agent_jobs", {
  id: uuid("id").defaultRandom().primaryKey(),
  type: text("type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  runId: text("run_id"),
  idempotency: text("idempotency").unique(),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

export const apiKeys = pgTable("api_keys", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  // Stable agent identity (§34): agents authenticate as this agent_id.
  agentId: text("agent_id").unique(),
  keyHash: text("key_hash").notNull().unique(),
  permissions: jsonb("permissions").$type<string[]>().notNull().default(["read"]),
  // NULL rate_limit = inherit the tier default (custom Enterprise override
  // when set). Legacy rows backfilled to NULL by migration/ensure.
  rateLimit: integer("rate_limit"),
  ownerContact: text("owner_contact"),
  orgId: text("org_id").references(() => organizations.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  // Product volume tier (§35), orthogonal to capability `permissions`.
  tier: text("tier").notNull().default("developer"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// PG-backed rate buckets (§35): restart-safe, multi-instance-safe.
// One row per (key, hour-window); atomic upsert on every authed request.
export const rateBuckets = pgTable("rate_buckets", {
  keyId: text("key_id").notNull(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  count: integer("count").notNull().default(0),
});

// Enterprise orgs (§35): private data integrations. Entities carry
// visibility + org scope; keys carry an org scope. Public reads see only
// `public` rows; a key with a matching org sees its org's private rows too.
export const organizations = pgTable("organizations", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Watchlists (§42 reuse + §41 alerts): named sets of entities/categories
// with an events view. Webhook delivery stays generic; this is the
// user-scoped query side.
export const watchlists = pgTable("watchlists", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  entityIds: jsonb("entity_ids").$type<string[]>().notNull().default([]),
  category: text("category"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Persistent query log (§42): every graph-search request (fire-and-forget).
// Zero-hit queries feed the discovery queue — usage closes the loop into
// research priorities.
export const queryLogs = pgTable("query_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  q: text("q").notNull(),
  filters: jsonb("filters").$type<Record<string, unknown>>().notNull().default({}),
  count: integer("count").notNull().default(0),
  ms: integer("ms").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Billing (§monetization): plans are code consts (TIER_PLANS); subscriptions
// and payments persist provider state. Token-holder discounts resolve via
// on-chain balance checks (stored tier + re-check timestamp).
export const subscriptions = pgTable("subscriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  keyId: text("key_id").references(() => apiKeys.id),
  orgId: text("org_id").references(() => organizations.id),
  provider: text("provider").notNull(),
  providerRef: text("provider_ref"),
  plan: text("plan").notNull(),
  status: text("status").notNull().default("active"),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const payments = pgTable("payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  provider: text("provider").notNull(),
  providerRef: text("provider_ref"),
  amountUsd: numeric("amount_usd", { precision: 12, scale: 2 }),
  currency: text("currency"),
  tokenDiscountPct: integer("token_discount_pct").notNull().default(0),
  keyId: text("key_id").references(() => apiKeys.id),
  plan: text("plan"),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Self-serve key requests (§35 onboarding): public request → owner approves
// (issues a Developer-tier key) or rejects. Plaintext key shown once.
export const keyRequests = pgTable("key_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull(),
  useCase: text("use_case").notNull().default(""),
  tierRequested: text("tier_requested").notNull().default("developer"),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
});

// Usage ledger (§35 metering): aggregate per key per endpoint per hour.
// Unique (key_id, endpoint, window_start) is enforced by an index in
// ensureSchemaColumns; writes upsert cost/requests (never one row per hit).
export const apiUsage = pgTable("api_usage", {
  id: uuid("id").defaultRandom().primaryKey(),
  keyId: text("key_id").notNull(),
  endpoint: text("endpoint").notNull(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull().defaultNow(),
  requests: integer("requests").notNull().default(0),
  costSum: integer("cost_sum").notNull().default(0),
});

// Per-completion LLM cost log (§sustainability). One row per LLM call that
// carried accounting context (keyed requests via AsyncLocalStorage, key_id
// NULL for platform schedules). usd_micros NULL = model price unknown
// (tokens still logged). Monthly sums per key_id drive spend caps.
export const llmCosts = pgTable("llm_costs", {
  id: uuid("id").defaultRandom().primaryKey(),
  keyId: text("key_id"),
  endpoint: text("endpoint").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  role: text("role").notNull().default("research"),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  usdMicros: bigint("usd_micros", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Vendor credit counters (§sustainability): one row per vendor per calendar
// month. Tavily burns credits per call type (search advanced=2, basic=1,
// extract≈1); the 70%-of-free-tier alert reads this table.
export const vendorUsage = pgTable("vendor_usage", {
  id: uuid("id").defaultRandom().primaryKey(),
  vendor: text("vendor").notNull(),
  windowMonth: text("window_month").notNull(),
  credits: integer("credits").notNull().default(0),
  calls: integer("calls").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const proposals = pgTable("proposals", {
  id: uuid("id").defaultRandom().primaryKey(),
  status: text("status").notNull().default("pending"),
  agentId: text("agent_id"),
  researchType: text("research_type"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  confidence: numeric("confidence", { precision: 3, scale: 2 }),
  reviewTier: text("review_tier").notNull().default("C"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
});

export const webhookSubscriptions = pgTable("webhook_subscriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  url: text("url").notNull(),
  eventTypes: jsonb("event_types").$type<string[]>().notNull().default([]),
  secret: text("secret").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Delivery log (§33 outbox tail): every webhook attempt persisted with
// outcome — the DLQ is `status=failed` rows, replay re-fires them.
export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: uuid("id").defaultRandom().primaryKey(),
  subscriptionId: text("subscription_id").references(() => webhookSubscriptions.id),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type EntityRow = typeof entities.$inferSelect;
export type SourceRow = typeof sources.$inferSelect;
export type ClaimRow = typeof claims.$inferSelect;
export type RelationshipRow = typeof relationships.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type ProposalRow = typeof proposals.$inferSelect;
export type MetricSnapshotRow = typeof metricSnapshots.$inferSelect;
export type AgentJobRow = typeof agentJobs.$inferSelect;
