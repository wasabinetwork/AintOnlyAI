<script lang="ts">
  import type { PageData } from "./$types";
  import { entityUrl } from "$lib/api";

  export let data: PageData;

  let query = "";

  function submitSearch(e: Event) {
    e.preventDefault();
    if (query.trim()) {
      window.location.href = `/search?q=${encodeURIComponent(query.trim())}`;
    }
  }

  // Ordered stack layers (top = closest to applications). Every taxonomy
  // category appears in exactly one layer; legacy values roll into
  // Industrial Supply Chain via their successors.
  const layers: { label: string; cats: string[] }[] = [
    { label: "AI Software & Cloud", cats: ["ai_infrastructure_software", "open_source", "cloud"] },
    { label: "Data", cats: ["data"] },
    { label: "Training & Inference", cats: ["compute", "data_centers"] },
    { label: "Semiconductors", cats: ["semiconductors"] },
    { label: "Memory", cats: ["memory"] },
    { label: "Networking", cats: ["networking"] },
    { label: "Optical Infrastructure", cats: ["optics"] },
    { label: "Power & Energy", cats: ["energy"] },
    { label: "Industrial Supply Chain", cats: ["manufacturing", "construction", "logistics", "cooling", "materials"] },
    { label: "Capital & Policy", cats: ["capital", "policy_institutions"] },
    { label: "Research", cats: ["research"] },
    { label: "Robotics", cats: ["robotics"] },
    { label: "Emerging Technologies", cats: ["emerging_technologies"] },
  ];
  $: catCount = Object.fromEntries(data.categories.map((c) => [c.category, c.count]));
  $: layerSize = (cats: string[]) => cats.reduce((a, c) => a + (catCount[c] ?? 0), 0);
  $: layerFlow = (cats: string[]) =>
    data.flows
      .filter((f) => cats.includes(f.from) || cats.includes(f.to))
      .reduce((a, f) => a + f.count, 0);
</script>

<section class="hero">
  <div class="container">
    <h1>Everything that makes<br />the AI era possible.</h1>
    <p>
      A living map of the companies, infrastructure, research, energy, and capital behind modern
      artificial intelligence.
    </p>
    <form class="search-bar" on:submit={submitSearch}>
      <input
        type="text"
        placeholder="Search companies, technologies, infrastructure, research..."
        bind:value={query}
      />
      <button type="submit">Search</button>
    </form>
  </div>
</section>

<section class="section">
  <div class="container">
    <h2>Explore the AI Stack</h2>
    <p class="sub">
      Top to bottom: what has to exist for the AI economy to function. Numbers are live cross-layer links.
      <a style="color:var(--accent);" href="/ecosystem">Walk the build chain →</a>
    </p>
    <div class="stack">
      {#each layers as layer, i}
        {@const n = layerSize(layer.cats)}
        {@const flow = layerFlow(layer.cats)}
        {#if layer.cats.length === 0}
          <div class="stack-layer stack-empty">
            <div class="name">{layer.label}</div>
            <div class="count">taking shape</div>
          </div>
        {:else}
          <a
            class="stack-layer"
            href={`/search?category=${encodeURIComponent(layer.cats[0])}`}
          >
            <div class="name">{layer.label}</div>
            <div class="count">{n} entities · {flow} cross-links</div>
          </a>
        {/if}
        {#if i < layers.length - 1}<div class="stack-link" aria-hidden="true">↓</div>{/if}
      {/each}
    </div>
  </div>
</section>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: 0;
    max-width: 560px;
  }
  .stack-layer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border: 1px solid var(--border);
    background: var(--surface-2);
    border-radius: 10px;
    padding: 10px 16px;
  }
  a.stack-layer:hover {
    border-color: var(--accent);
  }
  div.stack-layer {
    cursor: default;
  }
  .stack-empty {
    opacity: 0.45;
  }
  .stack-layer .name {
    font-weight: 600;
  }
  .stack-layer .count {
    color: var(--muted);
    font-size: 13px;
  }
  .stack-link {
    text-align: center;
    color: var(--muted);
    line-height: 1.2;
    padding: 1px 0;
  }
</style>

<div class="container">
  <div class="cols">
    <section class="section" style="padding-top:0;">
      <h2>Most Connected Companies</h2>
      <p class="sub">Entities with the highest AI adjacency score.</p>
      <div class="entity-list">
        {#each data.connected as e}
          <a class="entity-row" href={entityUrl(e)}>
            <div>
              <div>{e.name}</div>
              <div class="meta">{e.type.replace(/_/g, " ")} · {e.categories
                  .slice(0, 2)
                  .join(", ")}</div>
            </div>
            {#if e.ai_adjacency_score}
              <div class="score">{e.ai_adjacency_score}</div>
            {/if}
          </a>
        {/each}
      </div>
    </section>

    <section class="section" style="padding-top:0;">
      <h2>Recent Developments</h2>
      <p class="sub">Dated news events first; recently updated entities below.</p>
      {#if data.news.length}
        <div class="entity-list" style="margin-bottom:14px;">
          {#each data.news as n}
            <div class="entity-row">
              <div>
                <div>{n.payload?.title ?? n.payload?.statement ?? n.type}</div>
                <div class="meta">{n.type.replace(/_/g, " ")} · {String(n.created_at).slice(0, 10)}</div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
      <div class="entity-list">
        {#each data.recent as e}
          <a class="entity-row" href={entityUrl(e)}>
            <div>
              <div>{e.name}</div>
              <div class="meta">{e.country}</div>
            </div>
            {#if e.ticker}
              <div class="score" style="background:rgba(109,94,252,0.12); color:var(--accent);">{e.ticker}</div>
            {/if}
          </a>
        {/each}
      </div>
    </section>
  </div>
</div>

<section class="section" style="padding-top:0;">
  <div class="container">
    <h2>Fastest Growing Categories</h2>
    <p class="sub">New entities per category in the last 30 days.</p>
    <div class="grid cat-grid">
      {#each data.growth as c}
        <a class="cat-card" href={`/search?category=${encodeURIComponent(c.category)}`}>
          <div class="name">{c.category.replace(/_/g, " ")}</div>
          <div class="count">+{c.count} new</div>
        </a>
      {:else}
        <p class="sub">No new entities in the last 30 days yet.</p>
      {/each}
    </div>
  </div>
</section>

<div class="container">
  <div class="cols">
    <section class="section" style="padding-top:0;">
      <h2>New Research</h2>
      <p class="sub">Recently indexed papers and research.</p>
      <div class="entity-list">
        {#each data.papers as e}
          <a class="entity-row" href={entityUrl(e)}>
            <div>
              <div>{e.name}</div>
              <div class="meta">{e.type.replace(/_/g, " ")}</div>
            </div>
          </a>
        {:else}
          <p class="sub">No research indexed yet — papers are being seeded.</p>
        {/each}
      </div>
    </section>

    <section class="section" style="padding-top:0;">
      <h2>Newly Discovered Entities</h2>
      <p class="sub">Fresh to the graph, most recent first.</p>
      <div class="entity-list">
        {#each data.discovered as e}
          <a class="entity-row" href={entityUrl(e)}>
            <div>
              <div>{e.name}</div>
              <div class="meta">{e.type.replace(/_/g, " ")} · {e.country}</div>
            </div>
            {#if e.ai_adjacency_score}
              <div class="score">{e.ai_adjacency_score}</div>
            {/if}
          </a>
        {/each}
      </div>
    </section>
  </div>
</div>
