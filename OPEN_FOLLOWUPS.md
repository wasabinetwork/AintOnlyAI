# Open follow-ups

Tracked follow-up work from the Blood / Artery experiments. Check items off as they land.

## Artery edge Worker (Cloudflare Workers in Blood)

- [ ] **Self-hosted Cloudflare deploy path.** The edge app under `edge/` is tested
  natively with `artery test`; deploying needs our own Cloudflare account + `cf`/`wrangler`
  config (Worker name, compatibility date, real `API_BASE` var). Do not depend on the
  hosted blood.supply deploy workflow for production.
- [ ] **blood.supply hosted sandbox is too small for AintOnlyAI.** Limits: KV 1 MiB per
  value / 16 MiB per store; D1-compatible SQLite 16 MiB per database; R2 private prefix
  100 objects / 8 MiB per object / 32 MiB total; no outbound fetch; custom Durable Objects
  unavailable; previews share preview storage; rollback leaves storage unchanged. Useful
  for agent preview-only demos only, not for real data or API-backed pages.
- [ ] **Decide the data path for edge pages.** Current pilot fetches the public API via
  `artery.Fetch` (needs outbound fetch on Workers; unavailable in hosted blood.supply).
  Alternatives: D1 mirror of public entities (needs export/sync from Postgres), KV cache
  for rendered HTML/JSON, or keep SvelteKit for pages that need private/auth data.
- [ ] **Parity and SEO checks against SvelteKit.** Compare entity HTML, JSON/JSON-LD,
  canonical redirects, sitemap/robots/llms.txt, cache headers, and metadata against
  `apps/web`; add redirect map if edge routes become canonical.
- [ ] **Move beyond read-only public pages.** Only after the read-only pilot proves stable:
  search/directory, rate limits, observability, redirects, 404s, and abuse controls.
  Keep auth, billing, x402 wallets, admin, and writes in the TypeScript API for now
  (Blood crypto/TLS are unaudited).
- [ ] **Artery/Blood tooling prerequisites in CI.** `artery test` needs a Blood compiler
  on `PATH`, the `matthewp/artery` CLI/framework checkout, and pinned framework version.
  `artery build` needs a Clang with the WebAssembly backend (LLVM 19+/20+, e.g.
  `llvm-20.1.8`) and matching `wasm-ld`; local Xcode Clang 17 has no wasm target, and
  Rust/NDK wasm-ld (LLVM 18/21) failed against this compiler's IR. Add a pin/update process
  for Artery and document the `edge/` commands in CI.
- [ ] **Track Artery pre-alpha gaps** (from its DESIGN.md): no cron triggers, queues,
  streaming bodies, sessions; D1 fake has no SQL engine natively; template limits
  (Option blocks, partial attributes); single failure type per route; framework
  distribution via file/Git copy.

## Blood criticality/freshness pilot (`tools/blood-criticality`)

- [ ] **Run on the official Linux x86_64 Blood release compiler** in CI (current local
  build is an Intel macOS dev-snapshot workaround; dependencies pin Blood
  `dev@4f1a638` for `std.url.View`).
- [ ] **Expose criticality as an optional API route or job** only after benchmarking against
  production-sized data; current pilot uses one sequential connection while TS uses a
  `pg` pool with `Promise.all` — evaluate `pg.Pipeline` and batching.
- [ ] **Audit crypto/TLS boundary.** `pkg/pg` SCRAM uses `std.crypto`; keep local plain
  TCP / test credentials only until upstream audits land.
- [ ] **Decide long-term ownership** of the Blood port vs TypeScript source of truth
  (shared fixtures/golden tests to prevent formula drift; document schema versioning).

## Local development notes

- [ ] **Local Postgres with pgvector by default.** `docker-compose.yml` uses
  `postgres:16-alpine` without pgvector; full schema needs `pgvector/pgvector:pg16` (used as
  local `aintonlyai-pgvector` container). Switch the compose image and add an extension
  bootstrap note so `db:push` and semantic search work out of the box.
