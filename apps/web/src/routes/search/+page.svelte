<script lang="ts">
  import type { PageData } from "./$types";
  import { API_BASE, entityUrl } from "$lib/api";

  export let data: PageData;

  let query = data.q;
  let suggestItems: { name: string; slug: string; type: string }[] = [];
  let suggestTimer: ReturnType<typeof setTimeout> | null = null;
  async function onType() {
    if (suggestTimer) clearTimeout(suggestTimer);
    const v = query.trim();
    if (v.length < 2) {
      suggestItems = [];
      return;
    }
    suggestTimer = setTimeout(async () => {
      try {
        const r = await fetch(`${API_BASE}/api/v1/browse/search/suggest?q=${encodeURIComponent(v)}`);
        if (r.ok) suggestItems = (await r.json()).results ?? [];
      } catch {
        suggestItems = [];
      }
    }, 220);
  }

  const TYPES = ["company", "technology", "product", "research_lab", "university", "facility", "data_center", "project", "fund", "organization"];

  function submitSearch(e: Event) {
    e.preventDefault();
    const params = new URLSearchParams(window.location.search);
    if (query.trim()) params.set("q", query.trim());
    else params.delete("q");
    window.location.search = params.toString();
  }

  function setParam(name: string, e: Event) {
    const params = new URLSearchParams(window.location.search);
    const el = e.target as HTMLSelectElement | HTMLInputElement | null;
    const v = el && "value" in el ? String(el.value) : "";
    const checked = el && "checked" in el ? Boolean((el as HTMLInputElement).checked) : true;
    if (el?.type === "checkbox") {
      if (checked) params.set(name, "1");
      else params.delete(name);
    } else if (v) params.set(name, v);
    else params.delete(name);
    window.location.search = params.toString();
  }

  const GROUP_LABELS: Record<string, string> = {
    companies: "Companies",
    technologies: "Technologies",
    labs: "Research Labs",
    products: "Products",
    facilities: "Facilities",
    projects: "Projects",
    other: "Other",
    relationships: "Relationships",
    research: "Research",
    recent_developments: "Recent Developments",
  };
  $: groupEntries = (data.groups
    ? (Object.entries(data.groups) as [string, any[]][]).filter(([, v]) => v.length > 0)
    : []) as [string, any[]][];
</script>

<section class="section">
  <div class="container">
    <form class="search-bar" on:submit={submitSearch} style="max-width:100%;">
      <input type="text" placeholder="e.g. optical AI infrastructure" bind:value={query} on:input={onType} autocomplete="off" />
      <button type="submit">Search</button>
    </form>
    {#if suggestItems.length}
      <div class="entity-list" style="margin-top:8px;">
        {#each suggestItems.slice(0, 6) as s}
          <a class="entity-row" href={`/${s.type}/${s.slug}`}>
            <div>
              <div>{s.name}</div>
              <div class="meta">{s.type.replace(/_/g, " ")}</div>
            </div>
          </a>
        {/each}
      </div>
    {/if}
    <div style="display:flex; gap:12px; flex-wrap:wrap; align-items:center; margin-top:10px;">
      <label class="meta" style="display:flex; align-items:center; gap:6px;">
        <input type="checkbox" checked={data.verified} on:change={(e) => setParam("verified", e)} />
        Verified only
      </label>
      <label class="meta" style="display:flex; align-items:center; gap:6px;">
        <input type="checkbox" checked={data.hasTicker} on:change={(e) => setParam("has_ticker", e)} />
        Has ticker
      </label>
      <label class="meta" style="display:flex; align-items:center; gap:6px;">
        <input type="checkbox" checked={data.hideStubs} on:change={(e) => setParam("hide_stubs", e)} />
        Hide stubs
      </label>
      <label class="meta" style="display:flex; align-items:center; gap:6px;">
        Sub-area
        <input
          type="text"
          placeholder="e.g. gpus"
          value={data.subcategory}
          on:change={(e) => setParam("subcategory", e)}
          style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:4px 8px; border-radius:6px; width:110px;"
        />
      </label>
      <label class="meta" style="display:flex; align-items:center; gap:6px;">
        Type
        <select value={data.type} on:change={(e) => setParam("type", e)} style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:4px 8px; border-radius:6px;">
          <option value="">all</option>
          {#each TYPES as t}<option value={t}>{t.replace(/_/g, " ")}</option>{/each}
        </select>
      </label>
      <label class="meta" style="display:flex; align-items:center; gap:6px;">
        Category
        <select value={data.category} on:change={(e) => setParam("category", e)} style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:4px 8px; border-radius:6px;">
          <option value="">all</option>
          {#each data.categories as c}<option value={c.category}>{c.category.replace(/_/g, " ")} ({c.count})</option>{/each}
        </select>
      </label>
      {#if data.q}
        <label class="meta" style="display:flex; align-items:center; gap:6px;">
          Sort
          <select value={data.sort || "relevance"} on:change={(e) => setParam("sort", e)} style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:4px 8px; border-radius:6px;">
            <option value="relevance">relevance</option>
            <option value="recent">recent</option>
            <option value="connections">connections</option>
          </select>
        </label>
      {/if}
    </div>

    <h2 style="margin-top:28px;">
      {data.q ? `Results for "${data.q}"` : data.category ? `Category: ${data.category.replace(/_/g, " ")}` : "Browse all entities"}
    </h2>
    <p class="sub">{data.results.length} entities{#if data.groups} · grouped below{/if}</p>

    {#if groupEntries.length}
      {#each groupEntries as [g, items]}
        <h3 id={g} style="margin-top:24px;">{GROUP_LABELS[g] ?? g} ({items.length})</h3>
        {#if g === "relationships"}
          <div class="entity-list">
            {#each items as r}
              <div class="entity-row">
                <div>
                  <div>{r.subject_id} <strong>{r.predicate}</strong> {r.object_id}</div>
                  <div class="meta">{r.verified ? "✓ verified" : "unverified"} · {(r.source_ids ?? []).length} source(s)</div>
                </div>
              </div>
            {/each}
          </div>
        {:else if g === "recent_developments"}
          <div class="entity-list">
            {#each items as c}
              <div class="entity-row">
                <div>
                  <div>{c.title ?? c.statement}</div>
                  <div class="meta">
                    {#if c.kind === "news_event"}{String(c.news_kind).replace(/_/g, " ")}{:else}{c.verified ? "✓ verified" : "unverified"}{/if}
                    · {String(c.created_at).slice(0, 10)}
                    {#if c.url} · <a style="color:var(--accent);" href={c.url} target="_blank" rel="noreferrer">source</a>{/if}
                  </div>
                </div>
              </div>
            {/each}
          </div>
        {:else}
          <div class="entity-list">
            {#each items as e}
              <a class="entity-row" href={entityUrl(e)}>
                <div>
                  <div>{e.name}{e.ticker ? ` (${e.ticker})` : ""}</div>
                  <div class="meta">{e.type.replace(/_/g, " ")} · {e.country}</div>
                </div>
                {#if e.ai_adjacency_score}
                  <div class="score">{e.ai_adjacency_score}</div>
                {/if}
              </a>
            {/each}
          </div>
        {/if}
      {/each}
    {:else}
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
    {/if}

    <p style="margin-top:24px; color:var(--muted); font-size:13px;">
      Machine-readable:
      <a style="color:var(--accent);" href={`/search?q=${encodeURIComponent(data.q)}`}>.json</a>
      available per entity.
    </p>
  </div>
</section>
