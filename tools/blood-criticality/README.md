# Blood criticality pilot

A bounded pilot for using [Blood](https://github.com/anomalyco/blood) in AintOnlyAI:
a native CLI that ports **Criticality Score v1** (plus removal impact simulation,
the refresh write path, and the research-freshness cadence) to Blood and reads the
same PostgreSQL schema as `apps/api/src/lib/criticality.ts`.

This is a comparison tool, not a production replacement. The web app, API routes,
auth, billing, and deployment are unchanged.

## What is ported

| Blood command | TypeScript reference |
|---|---|
| `compute <id>` | `computeCriticality(entityId)` |
| `impact <id>` | `impactSimulation(entityId)` |
| `refresh [--cap N] <id>...` | `refreshCriticality(ids, cap)` |
| `dump [--rounds N]` | all entities, NDJSON `{id, criticality}` lines |
| `freshness [--type T] [--ticker T] [--status S] [--score N]` | `researchTier(input)` |

## Layout

- `main.blood` — pure scoring/freshness functions, PostgreSQL queries, CLI.
- `main_tests.blood` — pure unit tests (formula, freshness, dedupe, category decode).
- `package.blood`, `package.lock` — Blood package manifest and pinned dependencies.
- `apps/api/scripts/criticality-bench.ts` — TypeScript parity/benchmark harness.

Dependencies pin Blood's `pg`, `tls`, and `tls.io` packages at Blood commit
`4f1a6381e3b9a38d00200d597767291fcd2cf30e` (the `dev` snapshot this pilot was built
against; it uses `std.url.View`). A compiler release with the same std API can
build this package.

## Build and test

```sh
cd tools/blood-criticality
blood pkg lock          # fetches pinned pg/tls/tls.io sources (first run)
blood test              # 6 pure unit tests
blood build -o .blood/criticality
```

`blood build` assumes the Blood compiler is on `PATH` (and Clang 16+).

## Usage

Set `DATABASE_URL` to the seeded AintOnlyAI Postgres database, for example:

```sh
export DATABASE_URL=postgresql://aintonlyai:aintonlyai@localhost:5432/aintonlyai?sslmode=disable
```

```sh
./.blood/criticality compute amazon | jq
./.blood/criticality impact nvidia | jq
./.blood/criticality dump > /tmp/blood.ndjson
./.blood/criticality freshness --type data_center --score 70
./.blood/criticality refresh amazon amd anthropic
```

`compute` and `impact` print `null` for an unknown entity id. `refresh` dedupes ids,
preserves first-seen order, caps at 25 by default, updates only changed scores, and
records a `change_events` row (`field = 'criticality_score'`) like the TypeScript
implementation.

## Parity harness

Run the TypeScript side from `apps/api`:

```sh
cd apps/api
node_modules/.bin/tsx scripts/criticality-bench.ts dump > /tmp/ts.ndjson
node_modules/.bin/tsx scripts/criticality-bench.ts refresh amazon amd anthropic
node_modules/.bin/tsx scripts/criticality-bench.ts freshness --type data_center --score 70
```

Compare JSON semantically (Blood emits integral `f64` values like `0.0`/`1.0` where
JavaScript emits `0`/`1`; parsed JSON is equal):

```python
import json
ts = [json.loads(l) for l in open("/tmp/ts.ndjson")]
blood = [json.loads(l) for l in open("/tmp/blood.ndjson")]
assert ts == blood
```

## Results (seeded local DB, 77 entities, 72 relationships, 8 claims)

- **Criticality breakdown parity:** 77/77 entities match semantically.
- **Impact simulation parity:** `nvidia` and `openai` (recursive paths, depth/limit/order) match.
- **Missing entity:** both print `null`.
- **Refresh parity:** fresh scores, inserted `change_events` rows, entity scores, and a
  second no-op refresh (`[]`) match.
- **Freshness parity:** 9 flag combinations (low/static/infra/lab/project/public-company/null)
  match.

## Performance

Measured locally on the seeded dev database (77 entities, 72 relationships, 8 claims),
same Postgres instance for both sides, warm database, one process per run:

- Machine: Intel iMac (4-core Core i5-4570R, 16 GB RAM), macOS 15.8.3.
- Postgres 16 in Docker (`pgvector/pgvector:pg16`, 2 CPUs / 4 GB VM), `sslmode=disable`.
- TypeScript: Node 26.5.0 via `tsx` from `apps/api`.
- Blood: local 0.0.19 dev-snapshot native build, release binary, `blood build`.

| Workload | Blood | TypeScript | Ratio |
|---|---:|---:|---:|
| `dump --rounds 20` (1,540 entity computations, wall) | **4.93 s** (median of 3) | **7.81 s** (median of 3; 6.38 s internal `computeCriticality` loop) | 1.6× faster wall; 1.3× faster compute |
| Single `compute amazon` cold start (wall) | **86 ms** (median of 5) | **1.43 s** (median of 5) | ~17× faster |
| Peak RSS (`dump --rounds 20`) | **2.8 MB** | **186 MB** | ~66× smaller |

Per-entity compute loop: Blood ~3.2 ms vs TypeScript ~4.1 ms (both include the six
PostgreSQL round trips per entity; Blood uses one connection and sequential queries,
TypeScript uses `Promise.all` over a pool).

Raw runs: Blood wall 5.09 / 4.77 / 4.93 s; TypeScript wall 7.97 / 7.80 / 7.81 s
(internal compute 6.55 / 6.34 / 6.38 s). Single compute: Blood 87 / 87 / 84 / 84 / 86 ms;
TypeScript 1427 / 1412 / 1431 / 1437 / 1462 ms.

## Caveats

- The Blood client uses one connection and sequential queries per entity; the
  TypeScript code uses `Promise.all` over a `pg` pool. Pipelining Blood's queries is a
  natural next optimization, not part of this first parity pass.
- Blood's `std.crypto` (SCRAM auth) and `pkg/tls` are unaudited pre-alpha code; for
  local plain-TCP Postgres with `sslmode=disable` only SCRAM uses `std.crypto`. Do not
  use this against production credentials.
- `v0.0.19` syntax/APIs are pre-1.0 and change without backward compatibility.
- `refresh` writes the same rows as the TypeScript path; run it only against test
  data or a database you intend to mutate.
