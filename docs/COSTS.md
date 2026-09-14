# Unit economics (sustainability)

This is the break-even sheet behind `/pricing`. Update it whenever prices,
models, or vendors change — price edits in `TIER_PLANS` should reference
these numbers in the commit message.

## Fixed base (~$20/mo, 2026-09)

| Item | Cost | Notes |
|------|------|-------|
| VPS 8GB/2vCPU (Coolify: API + Postgres + Gitea runner targets) | ~$12–20/mo | estimate; confirm on invoice |
| Cloudflare (Pages, DNS, R2, Zero Trust ≤2 users) | $0 | free tiers; DB is 14MB, dumps are KBs |
| Domain `aintonlyai.world` | ~$1–2/mo amortized | — |
| Maileroo (receipts, key delivery, quota, 1 digest address) | $0 | ≪ 3k free emails/mo |
| Gitea Actions (ubuntu runners) | $0 marginal | self-hosted infra |

**Break-even: ~2–3 Developer subs ($9) cover the entire fixed base.**

## Variable cost per dollar of revenue

| Rail | Fee | Net on each plan |
|------|-----|------------------|
| Stripe | 2.9% + $0.30 | Dev $8.44 · Res $27.86 · Agent $47.28 · Ent $192.93 |
| PayPal | ~3.49% + $0.49 | Dev $8.20 · Res $27.50 · Agent $46.80 · Ent $191.56 |
| x402 facilitator (CDP) | $0 ≤1k tx/mo, then $0.001/tx | ~1% of a $0.10 call above the free tier |

## LLM: the only material variable cost

Every LLM completion is logged to `llm_costs` (tokens × `MODEL_PRICES`
in `packages/shared/src/costs.ts`, attributed per key via
AsyncLocalStorage; schedules log under `key_id NULL` as platform burn).
Monthly spend caps per tier (`TIER_SPEND_CAPS_USD`: Dev $2 · Res $8 ·
Agent $15 · Ent $60 ≈ 25–30% of plan price) are enforced in `agentAuth`:
80% → owner warning email (once/day), 100% → `429 spend_cap_exceeded`
with upgrade URL. Platform keys (admin/publish) are exempt — schedule
burn is budgeted below, not capped.

`MODEL_PRICES` are operator estimates — re-check against provider pricing
quarterly. Unknown models log tokens with NULL cost (visible gap, not a
wrong number); add the price when a new model enters the chain.

## Platform (schedule) burn budget

Unattended jobs (`job:*` endpoints in `llm_costs`) + Tavily should stay
under **$35/mo** combined — roughly one Agent sub. If platform burn
crosses that, trim in this order: announcement scan depth
advanced→basic, nightly monitor limit, enrichment backlog width.

## x402 floor rule

Pay-per-call rides `X402_MODEL` (the operator's cheap model) and must hold
**price ≥ measured unit cost × 3** (`X402_COST_MULTIPLE`). Query it:

```sql
SELECT endpoint, COUNT(*) AS calls,
       SUM(usd_micros)/1e6/COUNT(*) AS avg_usd
FROM llm_costs WHERE endpoint LIKE '%:x402' AND created_at > NOW() - INTERVAL '30 days'
GROUP BY 1;
```

If avg ask cost × 3 > $0.10, raise the 402 price or switch `X402_MODEL` —
never subsidize per-call traffic with subscription revenue silently.

## Tavily guardrail

Free tier: 1,000 credits/mo. Accounting per call type (advanced search 2,
basic 1, extract ~1/5 URLs, research reported-or-10, map 1) accumulates in
`vendor_usage`; at 70% an operator alert fires once/month
(`NOTIFICATIONS_TO` + `cost-guard/vendor_alert` audit row). Paid starts at
$30/mo (4k credits) — that purchase needs roughly 4 extra Developer subs
to stay neutral, so prefer trimming scheduled depth first.
