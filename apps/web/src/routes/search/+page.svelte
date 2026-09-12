<script lang="ts">
  import type { PageData } from "./$types";
  import { entityUrl } from "$lib/api";

  export let data: PageData;

  let query = data.q;

  function submitSearch(e: Event) {
    e.preventDefault();
    if (query.trim()) {
      window.location.href = `/search?q=${encodeURIComponent(query.trim())}`;
    }
  }

  function toggleVerified(e: Event) {
    const params = new URLSearchParams(window.location.search);
    const box = e.target as HTMLInputElement | null;
    if (box && box.checked) params.set("verified", "1");
    else params.delete("verified");
    window.location.search = params.toString();
  }
</script>

<section class="section">
  <div class="container">
    <form class="search-bar" on:submit={submitSearch} style="max-width:100%;">
      <input type="text" placeholder="Search the directory..." bind:value={query} />
      <button type="submit">Search</button>
    </form>
    <label class="meta" style="display:flex; align-items:center; gap:6px; margin-top:10px;">
      <input type="checkbox" checked={data.verified} on:change={toggleVerified} />
      Verified only
    </label>

    <h2 style="margin-top:28px;">
      {data.q ? `Results for "${data.q}"` : data.category ? `Category: ${data.category.replace(/_/g, " ")}` : "Browse all entities"}
    </h2>
    <p class="sub">{data.results.length} entities</p>

    <div class="entity-list">
      {#each data.results as e}
        <a class="entity-row" href={entityUrl(e)}>
          <div>
            <div>{e.name}{e.ticker ? ` (${e.ticker})` : ""}</div>
            <div class="meta">{e.type.replace(/_/g, " ")} · {e.country}</div>
          </div>
          {#if e.ai_adjacency_score}
            <div class="score">{e.ai_adjacency_score}</div>
          {/if}
        </a>
      {:else}
        <p style="color:var(--muted);">No results yet. Try another query.</p>
      {/each}
    </div>

    <p style="margin-top:24px; color:var(--muted); font-size:13px;">
      Machine-readable:
      <a style="color:var(--accent);" href={`/search?q=${encodeURIComponent(data.q)}`}>.json</a>
      available per entity.
    </p>
  </div>
</section>
