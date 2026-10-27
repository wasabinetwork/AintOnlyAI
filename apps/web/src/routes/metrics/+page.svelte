<script lang="ts">
  import type { PageData } from "./$types";

  export let data: PageData;

  $: m = data.metrics ?? {};
  $: pct = (n: number) => `${(100 * (n ?? 0)).toFixed(1)}%`;
  $: entMonths = (m.discovery?.entities_by_month ?? []) as any[];
  $: relMonths = (m.discovery?.relationships_by_month ?? []) as any[];
  $: maxMonth = Math.max(
    1,
    ...entMonths.map((d) => d.count),
    ...relMonths.map((d) => d.count),
  );
  $: discEnt = entMonths.reduce((a: number, d: any) => a + d.count, 0);
  $: discRel = relMonths.reduce((a: number, d: any) => a + d.count, 0);
</script>

<section class="section">
  <div class="container">
    <h2>Knowledge Metrics</h2>
    <p class="sub">Quality of the graph, not page views. Updated live.</p>

    <div class="card" style="border-color:var(--accent);">
      <h3>North Star: Verified AI Infrastructure Knowledge (v2)</h3>
      <div style="font-size:34px; font-weight:800; color:var(--accent);">
        {(m.north_star?.composite_v2 ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}
      </div>
      <div class="meta">
        {m.north_star?.researched ?? 0} researched × {((m.north_star?.verified_share ?? 0) * 100).toFixed(1)}%
        verified share × {(m.north_star?.connectivity_v2 ?? 0).toFixed(2)} connectivity × {pct(
          m.north_star?.sla_frac,
        )} SLA-fresh
      </div>
      <div class="meta" title="v1 is the literal PRD product; entities cancels out of it, so it rewards size over curation">
        v1 (raw size product): {(m.north_star?.composite ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}
      </div>
    </div>

    <div class="grid cat-grid">
      <div class="cat-card" title="Share of entities with a non-empty description">
        <div class="name">Coverage</div>
        <div class="count">{pct(m.coverage?.pct)} · {m.coverage?.researched ?? 0}/{m.coverage?.total ?? 0}</div>
      </div>
      <div class="cat-card" title="Entities with no categories and no description — enrich or delete from /admin">
        <div class="name">Stubs</div>
        <div class="count">{m.coverage?.stubs ?? 0} to curate</div>
      </div>
      <div class="cat-card" title="Relationships per entity">
        <div class="name">Connectivity</div>
        <div class="count">{(m.connectivity?.avg_relationships ?? 0).toFixed(2)} avg · {m.connectivity?.orphans ?? 0} orphans</div>
      </div>
      <div class="cat-card" title="Connection density + verified share — the compounding moat">
        <div class="name">Compounding</div>
        <div class="count">
          density {(m.connectivity?.density ?? 0).toFixed(2)} · verified {pct(m.connectivity?.verified_share)} ·
          {m.evidence?.history_transitions ?? 0} transitions / {m.evidence?.entities_with_history ?? 0} entities
        </div>
      </div>
      <div class="cat-card" title="Share researched within the target period">
        <div class="name">Freshness</div>
        <div class="count">{pct(m.freshness?.pct)} · {m.freshness?.in_target ?? 0} in target</div>
      </div>
      <div class="cat-card" title="Share of claims citing at least one source">
        <div class="name">Evidence</div>
        <div class="count">{pct(m.evidence?.claims_pct)} of claims · {pct(m.evidence?.relationships_pct)} of rels</div>
      </div>
      <div class="cat-card" title="Mean confidence scores">
        <div class="name">Confidence</div>
        <div class="count">{(m.confidence?.entities_avg ?? 0).toFixed(2)} ent · {(m.confidence?.claims_avg ?? 0).toFixed(2)} claims</div>
      </div>
      <div class="cat-card" title="Share of proposals human-reviewed (nothing auto-publishes)">
        <div class="name">Human Review</div>
        <div class="count">{pct(m.review?.pct_reviewed)} · {m.review?.pending ?? 0} pending</div>
      </div>
      <div class="cat-card" title="Estimated share of agent-added entities (no origin column yet)">
        <div class="name">Automation (est.)</div>
        <div class="count">{pct(m.estimates?.automation_pct)}</div>
      </div>
      <div class="cat-card" title="New entities and relationships per month">
        <div class="name">Discovery Rate</div>
        <div class="count">{discEnt} ent · {discRel} rels</div>
      </div>
      <div class="cat-card" title="Edges approved via verified proposal batches">
        <div class="name">Verified Rels</div>
        <div class="count">{m.estimates?.verified_relationships ?? 0} verified</div>
      </div>
    </div>
  </div>
</section>

<section class="section" style="padding-top:0;">
  <div class="container">
    <h2>Growth by month</h2>
    {#each entMonths as d}
      <div class="rel">
        <span style="width:90px;">{d.month}</span>
        <div style="flex:1; background:var(--surface-2); border-radius:6px; height:14px;">
          <div style="height:100%; width:{(100 * d.count) / maxMonth}%; background:var(--accent); border-radius:6px;"></div>
        </div>
        <span class="meta">{d.count} entities</span>
      </div>
    {/each}
    <p class="sub" style="margin-top:16px;">
      Target period: last {m.period_days ?? 30} days · Generated {m.generated_at?.slice(0, 16).replace("T", " ") ?? ""} UTC
    </p>
    <p class="sub">
      Methodology: researched = non-empty description · freshness = share meeting
      next_research_at SLA deadlines (7/30/90d tiers) · verified relationships n/a
      (schema gap, reported as null not estimated) · automation estimated (no origin
      column yet).
    </p>
  </div>
</section>

<section class="section" style="padding-top:0;">
  <div class="container">
    <h2>North Star trend (v2)</h2>
    <p class="sub">Nightly snapshots; v2 rewards curation, not volume.</p>
    {#if (data.history ?? []).length > 1}
      {@const pts = data.history}
      {@const maxV = Math.max(1, ...pts.map((p) => p.composite_v2))}
      {@const minV = Math.min(...pts.map((p) => p.composite_v2), 0)}
      {@const span = Math.max(maxV - minV, 1e-9)}
      <svg viewBox="0 0 600 160" style="width:100%; background:var(--surface-2); border-radius:10px;" role="img" aria-label="North Star v2 history">
        <polyline
          fill="none"
          stroke="var(--accent)"
          stroke-width="2.5"
          points={pts
            .map(
              (p, i) =>
                `${(i / Math.max(pts.length - 1, 1)) * 580 + 10},${150 - ((p.composite_v2 - minV) / span) * 130}`,
            )
            .join(" ")}
        />
        {#each pts as p, i}
          <circle
            cx={(i / Math.max(pts.length - 1, 1)) * 580 + 10}
            cy={150 - ((p.composite_v2 - minV) / span) * 130}
            r="3.5"
            fill="var(--accent)"
          >
            <title>{String(p.generated_at).slice(0, 10)}: {p.composite_v2}</title>
          </circle>
        {/each}
      </svg>
      <p class="meta">
        {pts.length} snapshots · v2 now {pts[pts.length - 1].composite_v2} (first {pts[0].composite_v2})
      </p>
    {:else}
      <p class="sub">Trend appears after a few nightly snapshots accumulate.</p>
    {/if}
  </div>
</section>
