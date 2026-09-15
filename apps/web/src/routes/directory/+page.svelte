<script lang="ts">
  import type { PageData } from "./$types";
  import { entityUrl } from "$lib/api";

  export let data: PageData;
</script>

<section class="section">
  <div class="container">
    <h2>Directory</h2>
    <p class="sub">Every entity in the AI-era knowledge graph, by category.</p>

    <div class="grid cat-grid">
      {#each data.categories as c}
        <a class="cat-card" style="border-left:3px solid {c.color ?? 'var(--border)'}" href={`/search?category=${encodeURIComponent(c.category)}`}>
          <div class="name"><span class="cat-dot" style="--cat:{c.color ?? 'var(--muted)'}"></span> {c.label ?? c.category.replace(/_/g, " ")}</div>
          <div class="count">{c.count} entities</div>
        </a>
      {/each}
    </div>
  </div>
</section>

<section class="section" style="padding-top:0;">
  <div class="container">
    <h2>All entities</h2>
    <p class="sub">{data.entities.length} entities · most recently updated first</p>
    <div class="entity-list">
      {#each data.entities as e}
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
        <p style="color:var(--muted);">No entities yet.</p>
      {/each}
    </div>
  </div>
</section>

<section class="section" style="padding-top:0;">
  <div class="container">
    <h2>White space</h2>
    <p class="sub">
      {data.gaps.orphans.count} orphaned entities · {data.gaps.unverified_claims.count} unverified claims —
      under-mapped corners of the graph where research pays off most.
    </p>
    <div class="entity-list">
      {#each data.gaps.orphans.sample as o}
        <a class="entity-row" href={entityUrl({ type: o.type, slug: o.slug })}>
          <div>
            <div>{o.name}</div>
            <div class="meta">orphan · needs relationships</div>
          </div>
        </a>
      {/each}
    </div>
  </div>
</section>
