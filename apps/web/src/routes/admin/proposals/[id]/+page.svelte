<script lang="ts">
  import type { PageData } from "./$types";
  export let data: PageData;

  $: p = data.proposal;
  $: payload = p?.payload ?? {};
  $: entities = payload.entities ?? [];
  $: relationships = payload.relationships ?? [];
  $: claims = payload.claims ?? [];
  $: sources = payload.sources ?? [];

  function slugOf(e: any): string {
    return e.slug ?? (e.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  }

  // Targets referenced by rels/claims that are neither listed as entities nor
  // already in the DB: approving will auto-create these as empty stubs.
  $: listedSlugs = new Set(entities.map(slugOf));
  $: referencedSlugs = new Set<string>();
  $: {
    referencedSlugs = new Set<string>();
    for (const r of relationships) {
      for (const s of [r.subject_slug, r.object_slug]) if (s) referencedSlugs.add(s);
    }
    for (const c of claims) {
      for (const s of [c.subject_slug, c.object_slug]) if (s) referencedSlugs.add(s);
    }
  }
  $: stubRisk = [...referencedSlugs].filter(
    (s) => !listedSlugs.has(s) && !data.existingSlugs.has(s),
  );
  $: nameOf = (slug: string) => {
    const e = entities.find((x: any) => slugOf(x) === slug);
    return e ? e.name : slug.replace(/-/g, " ");
  };
</script>

<section class="section">
  <div class="container">
    <div class="breadcrumb"><a href="/admin">Admin</a> / proposal</div>

    {#if data.apiError || !p}
      <div class="card" style="border-color:#e74c3c;">
        <strong>Could not load proposal:</strong> {data.apiError ?? "not found"}
        <div class="meta">base: {data.apiBase}</div>
      </div>
    {:else}
      <h2>{payload.entity_hint ?? "Proposal"}</h2>
      <p class="sub">
        tier {p.review_tier ?? "C"} · status {p.status} ·
        confidence {p.confidence ?? "—"} · {p.created_at?.slice(0, 10) ?? ""}
      </p>

      <div style="display:flex; gap:8px; margin:12px 0 20px;">
        <form method="POST" action="?/approve">
          <button class="btn approve">Approve &amp; publish</button>
        </form>
        <form method="POST" action="?/reject">
          <button class="btn reject">Reject</button>
        </form>
      </div>

      {#if stubRisk.length > 0}
        <div class="card" style="border-color:#e0a800;">
          <h3>⚠ Will auto-create {stubRisk.length} stub{stubRisk.length === 1 ? "" : "s"} on approve</h3>
          <p class="meta">
            Referenced by relationships/claims but listed nowhere — these land in
            the graph as empty, uncategorized rows:
          </p>
          <div class="rel" style="display:flex; flex-wrap:wrap; gap:8px;">
            {#each stubRisk as s}
              <span class="pred">{s}</span>
            {/each}
          </div>
        </div>
      {/if}

      <div class="card">
        <h3>Entities ({entities.length})</h3>
        {#each entities as e}
          <div class="rel" style="align-items:flex-start;">
            <div style="flex:1;">
              <div>
                <strong>{e.name}</strong>
                <span class="meta"> · {e.type ?? "?"}</span>
                {#if data.existingSlugs.has(slugOf(e))}
                  <span class="pred">EXISTS</span>
                {:else}
                  <span class="pred" style="color:var(--accent);">NEW</span>
                {/if}
              </div>
              {#if e.description}
                <div class="meta">{e.description.slice(0, 220)}</div>
              {:else}
                <div class="meta" style="color:#e0a800;">no description</div>
              {/if}
              <div class="meta">
                {(e.categories ?? []).join(", ") || "no categories"} ·
                conf {e.confidence ?? "—"}
              </div>
            </div>
          </div>
        {:else}
          <p style="color:var(--muted);">No entities in payload.</p>
        {/each}
      </div>

      <div class="card">
        <h3>Relationships ({relationships.length})</h3>
        {#each relationships as r}
          <div class="rel">
            <span>{nameOf(r.subject_slug)} <strong>{r.predicate}</strong> {nameOf(r.object_slug)}</span>
            <span class="pred">{r.confidence ?? "—"}</span>
          </div>
        {:else}
          <p style="color:var(--muted);">No relationships in payload.</p>
        {/each}
      </div>

      <div class="card">
        <h3>Claims ({claims.length})</h3>
        {#each claims as c}
          <div class="rel" style="align-items:flex-start;">
            <div style="flex:1;">
              <div>{c.statement}</div>
              <div class="meta">
                {c.predicate ?? "ENABLES"} · conf {c.confidence ?? "—"}
                {#if (c.source_urls ?? []).length > 0}
                  · <a style="color:var(--accent);" href={c.source_urls[0]} target="_blank" rel="noreferrer">source</a>
                {/if}
              </div>
            </div>
          </div>
        {:else}
          <p style="color:var(--muted);">No claims in payload.</p>
        {/each}
      </div>

      {#if sources.length > 0}
        <div class="card">
          <h3>Sources ({sources.length})</h3>
          {#each sources as s}
            <div class="rel">
              <span>{s.title || s.url}</span>
              {#if s.url}
                <a class="meta" style="color:var(--accent);" href={s.url} target="_blank" rel="noreferrer">open</a>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</section>

<style>
  .btn {
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    padding: 8px 18px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 14px;
    font-weight: 600;
  }
  .approve {
    border-color: var(--green);
    color: var(--green);
  }
  .reject {
    border-color: #e74c3c;
    color: #e74c3c;
  }
</style>
