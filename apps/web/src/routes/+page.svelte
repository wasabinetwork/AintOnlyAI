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
    <p class="sub">Start from the layers that make AI possible.</p>
    <div class="grid cat-grid">
      {#each data.categories as c}
        <a class="cat-card" href={`/search?category=${encodeURIComponent(c.category)}`}>
          <div class="name">{c.category.replace(/_/g, " ")}</div>
          <div class="count">{c.count} entities</div>
        </a>
      {/each}
    </div>
  </div>
</section>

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
      <p class="sub">Newly added and recently updated entities.</p>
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
