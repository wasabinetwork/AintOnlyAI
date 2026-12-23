# AintOnlyAI edge Worker (Artery pilot)

A read-only Cloudflare Worker written in Blood with
[Artery](https://github.com/matthewp/artery), serving the public AintOnlyAI
directory from the existing API.

## Routes

| Route | Output |
|---|---|
| `GET /` | Home page with the 12 most connected public entries |
| `GET /health` | `{"ok":true,"service":"aintonly-edge","runtime":"blood-artery"}` |
| `GET /directory?q=&type=&limit=` | HTML directory (forwards to `/api/v1/entities`) |
| `GET /{type}/{slug}` | Server-rendered entity page (canonical path redirects to `/{kind}/{slug}`) |
| `GET /id/{slug}` | 301 to canonical `/{type}/{slug}` |
| `GET /json/{slug}` | Public entity JSON (from upstream API) |

The Worker reads `API_BASE` from its variables (default `https://api.aintonlyai.world`).
It only makes outbound GETs to that API base via `artery.Fetch`; auth, billing, admin,
and writes stay in the TypeScript API.

## Test natively

`artery test` compiles templates, derives routes, and runs the Worker layer in memory
with `artery.Fetch.Fake` and `artery.Vars.Memory`.

Prerequisites: Blood (0.0.19 dev snapshot used by this repo's tooling) on `PATH`,
Clang 16+, and the Artery CLI/framework checkout:

```sh
# from edge/ (the CLI syncs framework copies into .artery/ and runs blood test)
node /path/to/artery/bin/artery.mjs test
```

Or install the dev dependencies (git `artery`, `cf`, `wrangler`) and use
`npm test`. The `artery` package on npm is unrelated; the dependency is the GitHub repo.

## Build / dev / deploy

```sh
node /path/to/artery/bin/artery.mjs build   # needs wasm-ld (Clang wasm32 target)
node /path/to/artery/bin/artery.mjs dev     # needs cf dev + wrangler in node_modules
node /path/to/artery/bin/artery.mjs deploy  # needs Cloudflare credentials + real API_BASE
```

The Worker is not deployed from this pilot. Deploying it should use our own Cloudflare
account, not the hosted blood.supply sandbox (its limits are tracked in
`../OPEN_FOLLOWUPS.md`).

## Files

- `app/app.blood` — JSON models, Artery templates, routes, layer, helpers.
- `app/app_tests.blood` — native tests with fake API responses.
- `cloudflare.config.ts` — Worker config (name, compatibility date, `API_BASE`).
- `workspace.blood`, `app/package.blood` — Blood workspace/package wiring.
