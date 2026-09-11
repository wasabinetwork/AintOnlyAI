# Environment variables

All secrets live in **Coolify** (API app) and **Cloudflare Pages** (web) — never in the
repo. `.env` files are gitignored; `.env.example` documents every key.

## API (`apps/api`, set in Coolify)

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Postgres connection string (internal Coolify URL). |
| `ADMIN_API_KEY` | Master key: approve/reject, key management, `/metrics/snapshot`. Also stored as a Gitea repo secret so the nightly/weekly schedules can authenticate. |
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
| `EXA_API_KEY` | Web search (Exa) — used if `TAVILY_API_KEY` is absent. |

The LLM client is **fully provider-agnostic**: point `OPENAI_BASE_URL` at OpenAI,
OpenRouter, a local vLLM, etc. and set the model name(s) you want.

## Web (`apps/web`, set in Cloudflare Pages)

| Variable | Purpose |
|----------|---------|
| `PUBLIC_API_BASE` | API base URL the browser/server calls. |
| `ADMIN_API_KEY` | Server-side key used by the `/admin` console to call protected API routes. |

## Local development

`apps/api/.env` and `apps/web/.env` mirror the above. `docker-compose.yml` provides a
local Postgres so `DATABASE_URL=postgres://postgres:postgres@localhost:5432/aintonlyai`
works out of the box.
