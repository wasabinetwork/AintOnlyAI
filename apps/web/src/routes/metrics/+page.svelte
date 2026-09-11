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
      <h3>North Star: Verified AI Infrastructure Knowledge</h3>
      <div style="font-size:34px; font-weight:800; color:var(--accent);">
        {(m.north_star?.composite ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}
      </div>
      <div class="meta">
        {m.north_star?.entities ?? 0} entities × {m.north_star?.verified_claims ?? 0} verified
        claims × {m.north_star?.relationships ?? 0} relationships × {pct(
          m.north_star?.freshness_frac,
        )} fresh
      </div>
    </div>

    <div class="grid cat-grid">
      <div class="cat-card" title="Share of entities with a non-empty description">
        <div class="name">Coverage</div>
        <div class="count">{pct(m.coverage?.pct)} · {m.coverage?.researched ?? 0}/{m.coverage?.total ?? 0}</div>
      </div>
      <div class="cat-card" title="Relationships per entity">
        <div class="name">Connectivity</div>
        <div class="count">{(m.connectivity?.avg_relationships ?? 0).toFixed(2)} avg · {m.connectivity?.orphans ?? 0} orphans</div>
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
      <div class="cat-card" title="Relationships carry no verified flag yet — reported as n/a">
        <div class="name">Verified Rels</div>
        <div class="count">n/a — schema gap</div>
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
          <div style="height:100%; width:{(100 * d.count) / maxMonth}%; background:var(--accent); border-radius:6px;" />
        </div>
        <span class="meta">{d.count} entities</span>
      </div>
    {/each}
    <p class="sub" style="margin-top:16px;">
      Target period: last {m.period_days ?? 30} days · Generated {m.generated_at?.slice(0, 16).replace("T", " ") ?? ""} UTC
    </p>
  </div>
</section>
