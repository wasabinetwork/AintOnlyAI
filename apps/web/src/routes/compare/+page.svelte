<script lang="ts">
  import type { PageData } from "./$types";
  import { entityUrl } from "$lib/api";

  export let data: PageData;

  let a = "";
  let b = "";
  function submit(e: Event) {
    e.preventDefault();
    const params = new URLSearchParams();
    if (a.trim()) params.set("a", a.trim().toLowerCase());
    if (b.trim()) params.set("b", b.trim().toLowerCase());
    window.location.search = params.toString();
  }

  const rows: { label: string; get: (c: any) => string }[] = [
    { label: "Type", get: (c) => c.entity?.type.replace(/_/g, " ") ?? "—" },
    { label: "Description", get: (c) => (c.entity?.description || "—").slice(0, 160) },
    { label: "Ticker", get: (c) => c.entity?.ticker ?? "—" },
    { label: "Adjacency", get: (c) => String(c.entity?.ai_adjacency_score ?? "—") },
    { label: "Categories", get: (c) => (c.entity?.categories ?? []).join(", ") || "—" },
    { label: "Relationships", get: (c) => String(c.relationships) },
    { label: "Claims", get: (c) => `${c.claims} (${c.verified} verified)` },
    { label: "Country", get: (c) => c.entity?.country || "—" },
  ];
</script>

<section class="section">
  <div class="container">
    <h2>Compare entities</h2>
    <p class="sub">Side-by-side: description, score, ticker, categories, degree, evidence.</p>
    <form class="search-bar" on:submit={submit} style="max-width:100%;">
      <input type="text" placeholder="first slug (e.g. nvidia)" bind:value={a} />
      <input type="text" placeholder="second slug (e.g. amd)" bind:value={b} />
      <button type="submit">Compare</button>
    </form>
    {#if data.cols.length}
      <div style="overflow-x:auto; margin-top:20px;">
        <table style="width:100%; border-collapse:collapse; font-size:14px;">
          <thead>
            <tr>
              <th style="text-align:left; padding:8px; color:var(--muted);"></th>
              {#each data.cols as c}
                <th style="text-align:left; padding:8px;">
                  {#if c.entity}
                    <a style="color:var(--accent);" href={entityUrl(c.entity)}>{c.entity.name}</a>
                  {:else}
                    {c.slug} (not found)
                  {/if}
                </th>
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each rows as r}
              <tr style="border-top:1px solid var(--border);">
                <td style="padding:8px; color:var(--muted); white-space:nowrap;">{r.label}</td>
                {#each data.cols as c}
                  <td style="padding:8px; vertical-align:top;">{c.entity ? r.get(c) : "—"}</td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}
      <p class="sub" style="margin-top:16px;">Enter two entity slugs above (e.g. <code>nvidia</code> vs <code>amd</code>).</p>
    {/if}
  </div>
</section>
