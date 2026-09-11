<script lang="ts">
  import type { PageData } from "./$types";
  import { entityUrl } from "$lib/api";

  export let data: PageData;
  $: entity = data.entity;
  // Relationship rows carry only endpoint IDs: resolve types through the
  // loaded graph nodes, falling back to /company/ (which 301s to canonical).
  $: nodeType = (id: string) =>
    (data.graph?.nodes ?? []).find((n) => n.id === id)?.type ?? "company";
  $: relUrl = (id: string) => `/${nodeType(id)}/${id}`;
  $: outgoing = data.relationships.filter((r) => r.subject_id === entity.id);
  $: incoming = data.relationships.filter((r) => r.object_id === entity.id);
  // Ecosystem map (PRD §18): 2-hop neighborhood on a radial layout.
  $: mapNodes = (data.graph?.nodes ?? []).filter((n) => n.id !== entity.id).slice(0, 14);
  $: mapName = (id: string) =>
    (data.graph?.nodes ?? []).find((n) => n.id === id)?.name ?? id;
  $: mapPos = (i: number, n: number) => {
    const a = (i / Math.max(n, 1)) * Math.PI * 2 - Math.PI / 2;
    return { x: 140 + 105 * Math.cos(a), y: 140 + 105 * Math.sin(a) };
  };
  $: shortName = (s: string) => (s.length > 16 ? s.slice(0, 15) + "…" : s);
</script>

<section class="entity-head">
  <div class="container">
    <div class="breadcrumb"><a href="/">Directory</a> / {entity.type.replace(/_/g, " ")}</div>
    <h1>{entity.name}{entity.ticker ? ` (${entity.ticker})` : ""}</h1>
    <p class="desc">{entity.description}</p>
    <div style="margin-top:14px;">
      {#each entity.categories as c}
        <a class="pill" href={`/search?category=${encodeURIComponent(c)}`}>{c.replace(/_/g, " ")}</a>
      {/each}
      {#if entity.website}
        <a class="pill" href={entity.website} target="_blank" rel="noreferrer">website ↗</a>
      {/if}
      {#if entity.ai_adjacency_score}
        <span class="pill" style="border-color:var(--green); color:var(--green);">AI Adjacency {entity.ai_adjacency_score}/100</span>
      {/if}
      {#if entity.confidence}
        <span class="pill">Confidence {Math.round(entity.confidence * 100)}%</span>
      {/if}
    </div>
  </div>
</section>

<div class="container">
  {#if entity.metrics?.what_they_do}
    <div class="card">
      <h3>What They Do</h3>
      <p style="color:var(--muted); line-height:1.6;">{entity.metrics.what_they_do}</p>
    </div>
  {/if}
  {#if entity.description}
    <div class="card">
      <h3>Why it matters to AI</h3>
      {#if entity.metrics?.why_matters}
        <p style="color:var(--muted); line-height:1.6;">{entity.metrics.why_matters}</p>
      {:else}
        <p style="color:var(--muted); line-height:1.6;">
          {entity.name} operates within the AI industrial ecosystem across
          {entity.categories.map((c) => c.replace(/_/g, " ")).join(", ")}. Its role sits
          {incoming.length > 0 ? ` downstream of ${incoming.length} entities that depend on it` : ""}
          {outgoing.length > 0 ? ` and upstream of ${outgoing.length} dependencies` : ""}.
        </p>
      {/if}
    </div>
  {/if}

  <div class="cols">
    {#if outgoing.length}
      <div class="card">
        <h3>AI Dependency Map</h3>
        {#each outgoing as r}
          <div class="rel">
            <span class="pred">{r.predicate}</span>
            <a href={relUrl(r.object_id)}>{r.object_id.replace("ent_", "")}</a>
            <span style="margin-left:auto; color:var(--muted); font-size:12px;">{Math.round((r.confidence ?? 0) * 100)}%</span>
          </div>
        {/each}
      </div>
    {/if}

    {#if incoming.length}
      <div class="card">
        <h3>AI Impact Map</h3>
        {#each incoming as r}
          <div class="rel">
            <a href={relUrl(r.subject_id)}>{r.subject_id.replace("ent_", "")}</a>
            <span class="pred">{r.predicate}</span>
            <span style="margin-left:auto; color:var(--muted); font-size:12px;">{Math.round((r.confidence ?? 0) * 100)}%</span>
          </div>
        {/each}
      </div>
    {/if}
  </div>

  {#if mapNodes.length}
    <div class="card">
      <h3>Ecosystem Map</h3>
      <p class="sub">Two-hop neighborhood — click any node to explore.</p>
      <svg viewBox="0 0 280 280" style="width:100%; max-width:520px; display:block; margin:0 auto;" role="img" aria-label="Ecosystem graph">
        {#each (data.graph?.edges ?? []) as e}
          {@const a = mapNodes.findIndex((n) => n.id === (e.subject_id === entity.id ? e.object_id : e.subject_id))}
          {#if a >= 0}
            {@const p = mapPos(a, mapNodes.length)}
            <line x1="140" y1="140" x2={p.x} y2={p.y} stroke="var(--border)" stroke-width="1.5">
              <title>{e.predicate}</title>
            </line>
          {/if}
        {/each}
        <a href={entityUrl(entity)}>
          <circle cx="140" cy="140" r="17" fill="var(--accent)" />
          <text x="140" y="144" text-anchor="middle" font-size="9" fill="#fff">{shortName(entity.name)}</text>
        </a>
        {#each mapNodes as n, i}
          {@const p = mapPos(i, mapNodes.length)}
          <a href={entityUrl(n)}>
            <circle cx={p.x} cy={p.y} r="12" fill="var(--surface-2)" stroke="var(--accent)" stroke-width="1.5" />
            <text x={p.x} y={p.y + 3} text-anchor="middle" font-size="7.5" fill="var(--text)">{shortName(n.name)}</text>
            <title>{n.name} ({n.type})</title>
          </a>
        {/each}
      </svg>
    </div>
  {/if}

  {#if data.claims.length}
    <div class="card">
      <h3>Claims &amp; Evidence</h3>
      {#each data.claims as c}
        <div class="claim">
          <div>{c.statement}</div>
          <div style="margin-top:4px; font-size:12px; color:var(--muted);">
            {#if c.verified}<span class="verified">✓ verified</span>{/if}
            <span class="conf">{Math.round((c.confidence ?? 0) * 100)}% confidence</span>
            · {c.source_ids.length} source(s)
          </div>
        </div>
      {/each}
    </div>
  {/if}

  <div class="card">
    <h3>Machine-readable</h3>
    <p style="color:var(--muted); font-size:14px;">
          <a style="color:var(--accent);" href={`${entityUrl(entity)}.json`}>{entity.slug}.json</a>
      ·
          <a style="color:var(--accent);" href={`${entityUrl(entity)}/ld.json`}>{entity.slug}/ld.json</a>
    </p>
  </div>
</div>
