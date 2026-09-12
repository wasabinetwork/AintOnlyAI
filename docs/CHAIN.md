# Chain trace — the AI stack, hop by hop (PRD §3)

The core thesis: AI is a multi-layer industrial ecosystem, and this product's
differentiator is the **relationship graph between layers**, not the directory.
This document certifies the canonical chain live, hop by hop, and records how
to re-run the trace.

## Canonical chain (PRD §3 example)

```
AI model company → cloud provider → chip vendor → foundry → semi equipment
→ specialized manufacturers → electricity → generation + transmission + grid
→ capital → government policy
```

## Live status

| # | Hop | Status | Evidence |
|---|-----|--------|----------|
| 1 | model company → cloud | ✅ PRESENT | `openai PARTNERS_WITH microsoft`; `amazon INVESTS_IN anthropic` |
| 2 | cloud → chip vendor | ✅ PRESENT | `microsoft USES nvidia` + mirror `nvidia SUPPLIES microsoft` |
| 3 | chip vendor → foundry | ✅ PRESENT | `nvidia DEPENDS_ON tsmc` + mirror |
| 4 | foundry → semi equipment | ✅ PRESENT | `tsmc DEPENDS_ON asml`, `tsmc USES applied-materials` |
| 5 | equipment → specialized manufacturers | ⚠️ PARTIAL | Materials category live (`linde`); gases/optics upstream thin |
| 6 | manufacturers → electricity | ⚠️ PARTIAL | `microsoft DEPENDS_ON constellation-energy`; `CONSUMES` predicate exists, first edges pending |
| 7 | electricity → generation + transmission + grid | ⚠️ PARTIAL | `cameco SUPPLIES constellation-energy`; transmission search hits; grid depth thin |
| 8 | generation/grid → capital | ✅ PRESENT | `fund` entities + `INVESTS_IN`/`FUNDED_BY` edges into energy/data-centers |
| 9 | capital → policy | ⚠️ PARTIAL | Policy entities exist as `organization` (no `government_program` rows yet); `FUNDED_BY`/`ENABLES` carry the links |

Unbroken run: hops 1–4 solid; tail (5–9) present-but-thin and thickening with
each curated batch. Re-trace after every chain batch lands.

## How to re-run the trace

```bash
B=https://api.aintonlyai.world/api/v1
# hops 1-4: forward chain from openai
curl "$B/graph/openai?dir=outgoing&depth=4" | python3 -c "…"
# tail: capital, policy, grid, materials coverage
curl "$B/browse/relationships?predicate=OWNS"        # hop 8-9 edges
curl "$B/browse/relationships?predicate=CONSUMES"    # hop 6 edges
curl "$B/entities?type=government_program&limit=5"   # hop 9 nodes
curl "$B/entities?type=fund&limit=50"                # hop 8 nodes
curl "$B/browse/search?q=transmission"               # hop 7 nodes
curl "$B/browse/categories"                          # layer coverage (15 keys)
```

Layer-constrained traversal (`GET /graph/:id?dir=&predicate=&category=`) answers
"which energy nodes sit upstream of hyperscaler X" without new data — see
[API reference](API.md#entities-public-reads).
