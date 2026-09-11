<script lang="ts">
  import type { PageData } from "./$types";

  export let data: PageData;
  $: entity = data.entity;
  $: outgoing = data.relationships.filter((r) => r.subject_id === entity.id);
  $: incoming = data.relationships.filter((r) => r.object_id === entity.id);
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
            <a href={`/company/${r.object_id}`}>{r.object_id.replace("ent_", "")}</a>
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
            <a href={`/company/${r.subject_id}`}>{r.subject_id.replace("ent_", "")}</a>
            <span class="pred">{r.predicate}</span>
            <span style="margin-left:auto; color:var(--muted); font-size:12px;">{Math.round((r.confidence ?? 0) * 100)}%</span>
          </div>
        {/each}
      </div>
    {/if}
  </div>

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
      <a style="color:var(--accent);" href={`/company/${entity.slug}.json`}>{entity.slug}.json</a>
      ·
      <a style="color:var(--accent);" href={`/company/${entity.slug}/ld.json`}>{entity.slug}/ld.json</a>
    </p>
  </div>
</div>
