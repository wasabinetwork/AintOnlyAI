# Environment variables

All secrets live in **Coolify** (API app) and **Cloudflare Pages** (web) — never in the
repo. `.env` files are gitignored; `.env.example` documents every key.

## API (`apps/api`, set in Coolify)

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Postgres connection string (internal Coolify URL). |
| `ADMIN_API_KEY` | Master key: approve/reject, key management, `/metrics/snapshot`. Also stored as a Gitea repo secret so the nightly/weekly schedules can authenticate. |
| `ALLOW_OPEN_GATE` | Set `1` for local dev only. Without it (and without `ADMIN_API_KEY`) all admin/agent gates 401 — fail-closed. Never set in production. |
| `PUBLIC_API_BASE` | Public base URL the web app calls (`https://api.aintonlyai.world`). |
| `R2_ENDPOINT` | Cloudflare R2 endpoint. |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | R2 credentials. |
| `R2_BUCKET` | Bucket name (`aintonlyai-media`). |
| `R2_PUBLIC_URL` | Public R2 URL for served media. |
| `OPENAI_BASE_URL` | Any OpenAI-compatible endpoint (e.g. `https://openrouter.ai/api/v1`). |
| `OPENAI_API_KEY` | LLM API key. |
| `OPENAI_MODEL` | Default model. |
| `OPENAI_MODEL_DISCOVERY` | Model for the Discovery agent. |
| `OPENAI_MODEL_RESEARCH` | Model for the Research agent. |
| `OPENAI_MODEL_EXTRACT` | Model for the Extraction agent. |
| `OPENAI_MODEL_VERIFICATION` | Model for the Verification agent. |
| `TAVILY_API_KEY` | Web search (Tavily) — used if set. |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | Card rail. Use `sk_live_*` + a **live-mode** webhook endpoint secret in production (test secrets fail live signatures). |
| `PAYPAL_CLIENT_ID` / `PAYPAL_SECRET` / `PAYPAL_API` | PayPal rail (default live API; set `PAYPAL_API` to the sandbox URL only for testing). |
| `X402_NETWORK` / `X402_PAY_TO` / `X402_USDC_*` / `X402_FACILITATOR_URL` | x402 crypto rail (402 micropayments on Base; empty facilitator = key-only). |
| `X402_MODEL` | Cheap model for x402 pay-per-call ask/forecast (margin floor; see `docs/COSTS.md`). |
| `TOKEN_CONTRACT` | AintOnlyAI ERC-20 contract (discount tiers). |
| `RPC_ETHEREUM` / `RPC_BASE` / `RPC_URL` | EVM RPCs (balance checks, receipt verification). |
| `EMBEDDING_MODEL` | Embeddings model for semantic search (default `text-embedding-3-small`); served by `OPENAI_BASE_URL/embeddings`. |
| `AGENT_PUBLISH_KEY` | Scoped `publish`-tier key for schedules (preferred over `ADMIN_API_KEY`); same shape, fewer privileges. |
| `MAILEROO_SENDING_KEY` / `MAIL_FROM` / `NOTIFICATIONS_TO` | Transactional email (receipts, key delivery, quota alerts, nightly digest). |
| `EXA_API_KEY` | Web search (Exa) — used if `TAVILY_API_KEY` is absent. |
| `GITHUB_TOKEN` | Optional: raises GitHub connector quota (works keyless at low volume). |
| `GOVINFO_API_KEY` | Optional: GovInfo documents (free signup; connector skipped if unset). |
| `SAM_API_KEY` | Optional: SAM.gov procurement (free signup; connector skipped if unset). |

The LLM client is **fully provider-agnostic**: point `OPENAI_BASE_URL` at OpenAI,
OpenRouter, a local vLLM, etc. and set the model name(s) you want.

## Fallback providers (quota failover)

| Variable | Purpose |
|----------|---------|
| `ORCA_BASE_URL` / `ORCA_API_KEY` | Orca Router fallback (default models: `z-ai/glm-5.3-flash-free`, `deepseek/deepseek-v4-flash-free`, `tencent/hy3-free`). |
| `ORCA_MODEL` + `ORCA_MODEL_DISCOVERY/RESEARCH/EXTRACT/VERIFICATION` | Optional default / per-role overrides. |
| `BAI_BASE_URL` / `BAI_API_KEY` | b.ai fallback (default models: `deepseek-v4-flash`, `deepseek-v4-flash-vision-exp`, `hy3`, `mimo-v2.5`, `qwen3.8-flash`). |
| `BAI_MODEL` + `BAI_MODEL_DISCOVERY/RESEARCH/EXTRACT/VERIFICATION` | Optional default / per-role overrides. |

Failover triggers on 429/5xx/timeouts only (models tried in order, then next
provider); 400/401/404 fail fast. Failovers are logged (`[llm] served by
fallback …`). Set the keys in Coolify env (same as `OPENAI_API_KEY`).

## Web (`apps/web`, set in Cloudflare Pages)

| Variable | Purpose |
|----------|---------|
| `PUBLIC_API_BASE` | API base URL the browser/server calls. |
| `ADMIN_API_KEY` | Server-side key used by the `/admin` console to call protected API routes. |

## Local development

`apps/api/.env` and `apps/web/.env` mirror the above. `docker-compose.yml` provides a
local Postgres so `DATABASE_URL=postgres://postgres:postgres@localhost:5432/aintonlyai`
works out of the box.
