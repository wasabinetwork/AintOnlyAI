<script lang="ts">
  import type { PageData, ActionData } from "./$types";
  export let data: PageData;
  export let form: ActionData;

  $: grouped = {
    pending: data.all.filter((p) => p.status === "pending"),
    approved: data.all.filter((p) => p.status === "approved" || p.status === "published"),
    rejected: data.all.filter((p) => p.status === "rejected"),
  };
</script>

<section class="section">
  <div class="container">
    <h2>Admin / Research Console</h2>
    {#if data.apiError}
      <div class="card" style="border-color:#e74c3c;">
        <strong>API unreachable:</strong> {data.apiError}
        <div class="meta">base: {data.apiBase} — check the Pages env vars.</div>
      </div>
    {/if}
    <p class="sub">
      LLM: {data.status.llm_configured ? "configured" : "not configured"} · Search:
      {data.status.search_provider} · Base: {data.status.base_url}
    </p>

    <div class="card">
      <h3>Run Agent Research</h3>
      <form method="POST" action="?/research" style="display:flex; gap:10px;">
        <input
          name="name"
          placeholder="Company or entity name (e.g. Coherent)"
          style="flex:1; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:12px 14px; border-radius:10px;"
        />
        <button style="background:var(--accent); color:#fff; border:none; padding:0 22px; border-radius:10px; font-weight:600; cursor:pointer;">Research</button>
      </form>
      {#if form?.result}
        <pre style="margin-top:14px; background:#000; padding:12px; border-radius:8px; overflow:auto; font-size:12px;">{JSON.stringify(form.result, null, 2)}</pre>
      {/if}
    </div>

    <div class="card">
      <h3>Agent Runs ({data.runs.length})</h3>
      {#each data.runs.slice(0, 20) as r}
        <div class="rel">
          <span><strong>{r.agent_id ?? r.id}</strong> · {r.type}</span>
          <span class="pred">{r.status}</span>
          {#if r.metrics?.proposal_id}
            <a class="meta" style="color:var(--accent);" href={`/admin/proposals/${r.metrics.proposal_id}`}>proposal →</a>
          {/if}
          <span style="margin-left:auto; color:var(--muted); font-size:12px;">{r.metrics ? JSON.stringify(r.metrics) : ""}</span>
        </div>
      {:else}
        <p style="color:var(--muted);">No agent runs yet.</p>
      {/each}
    </div>

    <div class="card">
      <h3>Pending Proposals ({grouped.pending.length})</h3>
      {#each grouped.pending as p}
        <div class="rel" style="align-items:flex-start;">
          <div style="flex:1;">
            <div>
              <a style="color:var(--text);" href={`/admin/proposals/${p.id}`}>
                <strong>{p.payload?.entity_hint ?? "(no hint)"}</strong>
              </a>
            </div>
            <div class="meta">
              tier {p.reviewTier ?? p.review_tier ?? "C"} · {p.payload?.entities?.length ?? 0} entities ·
              {p.payload?.relationships?.length ?? 0} rels ·
              {p.payload?.claims?.length ?? 0} claims
            </div>
          </div>
          <div style="display:flex; gap:8px;">
            <form method="POST" action="?/approve"><input type="hidden" name="id" value={p.id} /><button class="btn approve">Approve</button></form>
            <form method="POST" action="?/reject"><input type="hidden" name="id" value={p.id} /><button class="btn reject">Reject</button></form>
          </div>
        </div>
      {:else}
        <p style="color:var(--muted);">Queue is clear.</p>
      {/each}
    </div>

    <div class="card">
      <h3>Published ({grouped.approved.length})</h3>
      <div class="entity-list">
        {#each grouped.approved as p}
          <div class="rel">
            <a style="color:var(--text);" href={`/admin/proposals/${p.id}`}>
              <span>{p.payload?.entity_hint ?? p.id}</span>
            </a>
            <span class="pred">{p.status}</span>
          </div>
        {/each}
      </div>
    </div>
  </div>
</section>

<style>
  .btn {
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    padding: 6px 14px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 13px;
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
