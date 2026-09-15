<script lang="ts">
  import type { PageData } from "./$types";
  import { entityUrl } from "$lib/api";
  import { categoryColor } from "@aintonlyai/shared";

  export let data: PageData;
</script>

<svelte:head>
  <title>How an AI data center gets built — AintOnlyAI Ecosystem</title>
  <meta
    name="description"
    content="Walk the AI data center supply chain step by step: clusters, GPUs, networking, optics, power, construction, financing — every node explorable."
  />
  <link rel="canonical" href="https://aintonlyai.world/ecosystem" />
</svelte:head>

<section class="section">
  <div class="container">
    <div class="breadcrumb"><a href="/">Directory</a> / Ecosystem</div>
    <h1 class="brand-gradient-text" style="display:inline-block;">How does an AI data center get built?</h1>
    <p class="sub">
      Follow the chain top to bottom. Every step links into the live directory —
      click any node to explore its entities, relationships, and evidence.
    </p>

    <ol style="list-style:none; padding:0; margin:28px 0 0;">
      {#each data.steps as s, i}
        <li>
          <div class="card" style="margin-bottom:0;">
            <div style="display:flex; gap:12px; align-items:baseline; flex-wrap:wrap;">
              <span class="meta">{String(i + 1).padStart(2, "0")}</span>
              <span class="cat-dot" style="--cat:{categoryColor(s.cats[0])}; align-self:center;"></span>
              <h3 style="margin:0;">{s.label}</h3>
              <span class="meta" style="margin-left:auto;">{s.count} entities</span>
            </div>
            <p class="meta" style="margin:6px 0 10px;">{s.blurb}</p>
            {#if s.exemplars.length}
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                {#each s.exemplars as e}
                  <a class="pill" href={entityUrl(e)}>{e.name}{e.ai_adjacency_score ? ` · ${e.ai_adjacency_score}` : ""}</a>
                {/each}
                <a class="pill" href={`/search?category=${encodeURIComponent(s.cats[0])}`}>all →</a>
              </div>
            {:else}
              <p class="meta">No curated entities yet — <a style="color:var(--accent);" href={`/search?category=${encodeURIComponent(s.cats[0])}`}>browse the layer</a>.</p>
            {/if}
          </div>
          {#if i < data.steps.length - 1}
            <div style="display:flex; align-items:center; gap:8px; padding:6px 0 6px 18px; color:var(--muted); font-size:13px;" aria-hidden="true">
              <span>↓</span>
              {#if s.flowNext}<span>{s.flowNext} recorded {s.flowNext === 1 ? "edge" : "edges"} into {data.steps[i + 1].label}</span>{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ol>
  </div>
</section>
