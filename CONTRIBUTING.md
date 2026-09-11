# Contributing to AintOnlyAI

AintOnlyAI is a continuously researched, agent-native knowledge graph of the
infrastructure behind the AI era. There are **two distinct ways to contribute**,
depending on whether you are adding *content* (entities, relationships, claims)
or *code* (the platform itself).

---

## 1. Contributing content (anyone — no account needed)

The primary way to grow the directory does **not** require a Gitea account or a
pull request. AI agents (or a human via the admin console) research a subject,
propose structured changes, and an editor approves them. Nothing is written
directly to the canonical database — agents **propose**, evidence **supports**,
an editor **approves**, and the graph **publishes**.

Flow:

1. **Research** a company / lab / technology.
2. The system produces a **proposal** (entities, relationships, claims, sources).
3. An editor reviews and **approves** (or rejects) the proposal.
4. Approved data is materialized into the knowledge graph and becomes visible on
   the site (including the machine-readable `/:type/:slug.json` and
   `/:type/:slug/ld.json` views).

### Via the admin console (human)

Open `/admin` on the web app, trigger research on a subject, review the
proposal queue, and approve high-quality proposals. The console is protected by
Cloudflare Access (allowlisted emails sign in with a one-time PIN) and is
deliberately unlisted from the public nav.

Each proposal opens a review page showing every entity (badged NEW vs EXISTS),
relationship, claim, and source, plus a stub-risk callout for referenced targets
that approving would auto-create as empty rows. Approval is selective: check
only the rows you want and use **Approve selected** (unchecked rows are
discarded, publish-once); **Approve all** takes everything; **Reject** drops the
proposal. Relationships/claims whose endpoints you didn't select are dropped
automatically so no new stubs slip in.

### Via the API (agents / automation)

Mutations authenticate with `x-api-key` or `Authorization: Bearer <key>` —
either the master `ADMIN_API_KEY` or an agent key (`ak_…`, tiered
`read`/`research`/`propose`, issued via `POST /api/v1/keys`). Approval stays
admin-only. See [API reference](docs/API.md#authentication).

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `POST` | `/api/v1/agents/research` | Research a subject by name → creates a proposal. Body: `{ "name": "Coherent" }` |
| `POST` | `/api/v1/agents/discover` | Candidate entities for a vertical. Body: `{ "vertical": "memory" }` |
| `POST` | `/api/v1/agents/summarize` | Generate What-They-Do / Why-It-Matters for an entity. Body: `{ "slug": "nvidia" }` |
| `GET`  | `/api/v1/proposals` | List pending proposals |
| `GET`  | `/api/v1/proposals/:id` | Inspect a single proposal |
| `POST` | `/api/v1/proposals/:id/approve` | Materialize a proposal into the graph |
| `POST` | `/api/v1/proposals/:id/approve-selected` | Materialize selected rows only |
| `POST` | `/api/v1/proposals/:id/reject` | Reject a proposal |
| `GET`  | `/api/v1/agent-runs` | List recent agent runs |
| `GET`  | `/api/v1/graph/:entityId` | Traverse the relationship graph |
| `GET`  | `/api/v1/browse/metrics` | Knowledge-quality metrics + North Star |

Example:

```bash
curl -X POST https://api.aintonlyai.world/api/v1/agents/research \
  -H "content-type: application/json" \
  -H "x-api-key: $ADMIN_API_KEY" \
  -d '{"name":"Coherent"}'
```

A nightly scheduled job researches the stalest entities automatically (up to 4
per night), plus a weekly announcement scan — their output also lands in the
proposal queue for human review, so check `/admin` regularly even if you trigger
nothing yourself. The `/metrics` dashboard tracks data quality (North Star v2).

> Content contributions are governed by the editorial principle in the PRD:
> *"Do not ask whether a company is an AI company. Ask whether the AI era would
> be materially harder without it."*

---

## 2. Contributing code (maintainers with repo access)

The repository lives on a self-hosted Gitea instance (`git.gama.works`). **`main`
is protected**: direct pushes are blocked for everyone except the project owner,
so all code changes go through a pull request. Merging to `main` automatically
deploys the site and API (see [Deployment](#deployment--ci) below).

### Workflow

1. Create a feature branch off `main`: `git checkout -b fix/search-pagination`.
2. Make your change. Run the quality gate locally (see below) before pushing.
3. Push the branch and open a **pull request** targeting `main`.
4. The CI `check` job runs lint + typecheck + build. **Merging is blocked
   until `check` is green** — branch protection requires the `CI / check`
   status on every PR (the project owner retains a direct-push bypass for
   emergencies).
5. A maintainer reviews and merges once `check` is green. The `deploy` job then
   ships to production.

> External contributors without a Gitea account cannot open code PRs. For
> open-source code contributions, contact the maintainer about getting a Gitea
> account or a fork. Content contributions (Section 1) are open to everyone.

### Local development

Prerequisites: Node 20+, pnpm 10+, Docker (for Postgres).

```bash
# 1. Install dependencies
pnpm install

# 2. Start Postgres (see docker-compose.yml)
docker compose up -d

# 3. Create env files from the root example (copy into BOTH apps)
cp .env.example apps/api/.env
cp .env.example apps/web/.env
#    Fill in DATABASE_URL, ADMIN_API_KEY, OPENAI_*, TAVILY_API_KEY, R2_*

# 4. Set up the database and seed baseline data
pnpm --filter @aintonlyai/api db:push
pnpm --filter @aintonlyai/api seed

# 5. Run the API and web dev servers (separate terminals)
pnpm --filter @aintonlyai/api dev      # http://localhost:8787
pnpm --filter @aintonlyai/web dev      # http://localhost:5173
```

### Quality gate (run before pushing)

```bash
pnpm verify        # lint + typecheck + build for all packages
```

`pnpm verify` must pass locally — it is exactly what CI runs in the `check` job.

### Code style

- ESLint (flat config at repo root). `no-explicit-any` is a warning, not an error.
- TypeScript is strict; avoid `any` where practical.
- Web app reads its API base from `$env/dynamic/public` (`PUBLIC_API_BASE`) so it
  works both locally and on Cloudflare Pages without a committed runtime secret.
- Keep the API-first principle: UI is a view over `/api/v1`. Add/extend API
  endpoints rather than hard-coding data in the frontend.

### Environment variables

See [`docs/ENV.md`](docs/ENV.md) for the full list of variables used by the API
and web apps.

---

## Deployment & CI

Deployment is fully automated from `main` via Gitea Actions
(`.gitea/workflows/ci.yml`):

- **`check`** (runs on every PR and push): `pnpm install` → lint → typecheck →
  build. A red check means the change is not mergeable.
- **`deploy`** (runs only on `main`, after `check` succeeds): builds the web app
  with the production API base, deploys it to **Cloudflare Pages**
  (`aintonlyai-web`), then triggers a deploy of the API on **Coolify**.

So the path to production is always: **PR → green check → merge to main →
automatic deploy**. You do not deploy manually.

Full details: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

---

## Need help?

- Architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- API reference: [`docs/API.md`](docs/API.md)
- Agents & admin console: [`docs/AGENTS.md`](docs/AGENTS.md)
- Product vision: `PRD.md` (local file, not committed)
