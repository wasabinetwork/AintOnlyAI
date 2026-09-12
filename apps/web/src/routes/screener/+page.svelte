<script lang="ts">
  import type { PageData } from "./$types";
  import { entityUrl } from "$lib/api";

  export let data: PageData;

  function toCSV(): string {
    const head = "name,ticker,type,adjacency,dependents,customers,url";
    const lines = data.rows.map((r: any) =>
      [r.name, r.ticker, r.type, r.adjacency ?? "", r.dependents, r.customers, `https://aintonlyai.world${entityUrl({ type: r.type, slug: r.slug })}`]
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
    <p class="sub">Ticker × adjacency × dependents — investor-style screen over the graph.</p>
    <div style="display:flex; gap:10px; margin:12px 0 20px;">
      <select on:change={goCategory} style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:10px 12px; border-radius:10px;">
        <option value="">All categories</option>
        {#each data.categories as c}
          <option value={c.category} selected={c.category === data.category}>{c.category.replace(/_/g, " ")} ({c.count})</option>
        {/each}
      </select>
      <button class="btn" on:click={download}>Download CSV</button>
    </div>
    <div class="entity-list">
      {#each data.rows as r}
        <a class="entity-row" href={entityUrl({ type: r.type, slug: r.slug })}>
          <div>
            <div>{r.name}{r.ticker ? ` (${r.ticker})` : ""}</div>
            <div class="meta">{r.type.replace(/_/g, " ")} · {r.dependents} dependents · {r.customers} customers</div>
          </div>
          {#if r.adjacency !== null}
            <div class="score">{r.adjacency}</div>
          {/if}
        </a>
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
