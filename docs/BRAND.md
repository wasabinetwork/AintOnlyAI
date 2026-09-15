# Brand system

Visual identity for AintOnlyAI: a serious technology-intelligence platform.
Neon colors are **signals, not decoration**.

## The rule: 70 / 15 / 10 / 5

- 70% dark infrastructure (`--bg #06142F`, `--surface #0B1F3A`, `--surface-2 #10294A`)
- 15% light text (`--text #F4F8FF`, `--muted #8FA3BF`)
- 10% cyan/blue (`--accent-2 #00D9FF`, `--accent #247BFF`)
- 5% everything else (green, violet, magenta, gold, risk)

Default to neutrals. Reach for a signal color only when the color *means*
something. Never ship a hardcoded hex in components — use the vars below.

## Tokens (`apps/web/src/app.css :root`)

| Token | Hex | Use |
|-------|-----|-----|
| `--bg` / `--surface` / `--surface-2` | `#06142F` `#0B1F3A` `#10294A` | backgrounds, cards, elevated |
| `--border` | `#243653` | dividers |
| `--text` / `--muted` / `--muted-2` | `#F4F8FF` `#8FA3BF` `#6F849F` | text tiers |
| `--accent` / `--accent-hover` | `#247BFF` `#42E5FF` | links, buttons, active |
| `--accent-2` | `#00D9FF` | primary brand accent |
| `--green` | `#39FF88` | growth, positive, verified |
| `--violet` | `#8B5CF6` | research, intelligence |
| `--magenta` | `#E84DFF` | experimental, emerging |
| `--gold` | `#FFC857` | highlights, warnings, discoveries |
| `--risk` | `#FF4D67` | conflicts, decline, failed checks |

## Signature gradients

- `--photon-gradient`: `#00D9FF → #247BFF → #8B5CF6 → #E84DFF` — hero, wordmark, ecosystem header, loading states.
- `--infra-gradient`: `#39FF88 → #00D9FF → #247BFF` — infrastructure-flavored moments.
- Buttons stay solid blue. Body surfaces stay dark. (`.brand-gradient-text` helper exists.)

## Category colors (`packages/shared/src/brand.ts`)

`CATEGORY_COLORS` maps every taxonomy slug to a hex; `categoryColor(slug)`
falls back to Data Gray. The API (`GET /browse/categories`) returns `color`
+ `label` per category so agents can render graphs without hardcoding.

Web rendering: set `--cat` inline to the hex and use `.cat-chip` (pill) or
`.cat-dot` (graph/legend dot). Surfaces using it: directory cards, entity
chips, ecosystem layer markers.

## Semantic mapping

- Verification: verified → green, rejected → risk, needs-review → gold.
- Trends: growth → green, decline → risk, breakout → gold.
- Freshness: in-SLA → muted/green accents, overdue → gold, stale → risk.
- Research contexts → violet; emerging-tech contexts → magenta.
