<script lang="ts">
  import type { PageData } from "./$types";
  import { entityUrl } from "$lib/api";

  export let data: PageData;

  let selected: string[] = [];

  function toggleSelect(slug: string) {
    selected = selected.includes(slug)
      ? selected.filter((s) => s !== slug)
      : [...selected, slug].slice(0, 4);
  }

  function compareParams(): string {
    const keys = ["a", "b", "c", "d"];
    const params = new URLSearchParams();
    selected.slice(0, 4).forEach((s, i) => params.set(keys[i], s));
    return params.toString();
  }

  let sortKey: "adjacency" | "criticality" | "dependents" = "adjacency";
  $: sorted = [...data.rows].sort(
    (a: any, b: any) => (b[sortKey] ?? -1) - (a[sortKey] ?? -1),
  );

  function toCSV(): string {
    const head = "name,ticker,type,adjacency,criticality,dependents,customers,url";
    const lines = data.rows.map((r: any) =>
      [r.name, r.ticker, r.type, r.adjacency ?? "", r.criticality ?? "", r.dependents, r.customers, `https://aintonlyai.world${entityUrl({ type: r.type, slug: r.slug })}`]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(","),
    );
    return [head, ...lines].join("\n");
  }

  function download() {
    const blob = new Blob([toCSV()], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "aintonlyai-screener.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function goCategory(e: Event) {
    const v = (e.target as HTMLSelectElement).value;
    const params = new URLSearchParams(window.location.search);
    if (v) params.set("category", v);
    else params.delete("category");
    window.location.search = params.toString();
  }
</script>

<section class="section">
  <div class="container">
    <h2>Sector Screener</h2>
    <p class="sub">Ticker × adjacency × criticality × dependents — investor-style screen over the graph.</p>
    <div style="display:flex; gap:10px; margin:12px 0 20px; flex-wrap:wrap; align-items:center;">
      <select on:change={goCategory} style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:10px 12px; border-radius:10px;">
        <option value="">All categories</option>
        {#each data.categories as c}
          <option value={c.category} selected={c.category === data.category}>{c.category.replace(/_/g, " ")} ({c.count})</option>
        {/each}
      </select>
      <label class="meta" style="display:flex; align-items:center; gap:6px;">
        Sort
        <select bind:value={sortKey} style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:10px 12px; border-radius:10px;">
          <option value="adjacency">adjacency</option>
          <option value="criticality">criticality</option>
          <option value="dependents">dependents</option>
        </select>
      </label>
      <button class="btn" on:click={download}>Download CSV</button>
    </div>
    {#if selected.length >= 2}
      <div style="margin:0 0 12px;">
        <a class="btn" href={`/compare?${compareParams()}`}>Compare {selected.length} selected ⇄</a>
      </div>
    {/if}
    <div class="entity-list">
      {#each sorted as r}
        <div class="entity-row" style="display:flex; align-items:center; gap:10px;">
          <input
            type="checkbox"
            title="select to compare"
            checked={selected.includes(r.slug)}
            on:change={() => toggleSelect(r.slug)}
          />
          <a href={entityUrl({ type: r.type, slug: r.slug })} style="flex:1; display:flex; color:inherit; text-decoration:none; align-items:center;">
            <div style="flex:1;">
              <div>{r.name}{r.ticker ? ` (${r.ticker})` : ""}</div>
              <div class="meta">{r.type.replace(/_/g, " ")} · {r.dependents} dependents · {r.customers} customers{#if r.criticality !== null} · criticality {r.criticality}{/if}</div>
            </div>
            {#if r.adjacency !== null}
              <div class="score">{r.adjacency}</div>
            {/if}
          </a>
        </div>
      {:else}
        <p style="color:var(--muted);">No entities in this view.</p>
      {/each}
    </div>
  </div>
</section>

<style>
  .btn {
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    padding: 10px 18px;
    border-radius: 10px;
    cursor: pointer;
    font-size: 14px;
    font-weight: 600;
  }
</style>
