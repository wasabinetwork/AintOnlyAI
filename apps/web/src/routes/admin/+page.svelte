<script lang="ts">
  import type { PageData, ActionData } from "./$types";
  import { page } from "$app/stores";
  export let data: PageData;
  export let form: ActionData;
  $: mergeLoser = $page.url.searchParams.get("merge_loser") ?? "";
  $: mergeWinner = $page.url.searchParams.get("merge_winner") ?? "";
  let traceId: string | null = null;
  // Inline trace: run → proposal (from the loaded list) → verification →
  // materialize report. No extra fetch; the API trace endpoint
  // (/agent-runs/:id/trace) serves the same join as JSON.
  $: traceProposal = (pid: string | undefined) =>
    pid ? data.all.find((p: any) => p.id === pid) : undefined;
  $: sourcesByType = (() => {
    const m: Record<string, number> = {};
    for (const s of data.sources ?? []) m[s.type ?? "unknown"] = (m[s.type ?? "unknown"] ?? 0) + 1;
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  })();
  $: weakSources = (data.sources ?? []).filter((s: any) => (s.reliability ?? 1) < 0.6).slice(0, 8);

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
      <div class="card" style="border-color:var(--risk);">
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

    {#if data.keyRequests.length}
      <div class="card" style="border-color:var(--accent);">
        <h3>Key Requests ({data.keyRequests.length})</h3>
        {#each data.keyRequests as r}
          <div class="rel" style="align-items:flex-start;">
            <div style="flex:1;">
              <div><strong>{r.email}</strong> <span class="meta">· wants {r.tier_requested}</span></div>
              <div class="meta">{r.use_case} · {String(r.created_at).slice(0, 10)}</div>
              {#if form?.approvedKey}<div class="meta" style="color:var(--green);">Issued — copy now: <code>{form.approvedKey.key}</code></div>{/if}
            </div>
            <div style="display:flex; gap:8px;">
              <form method="POST" action="?/approveKeyRequest"><input type="hidden" name="id" value={r.id} /><button class="btn approve">Approve</button></form>
              <form method="POST" action="?/rejectKeyRequest"><input type="hidden" name="id" value={r.id} /><button class="btn reject">Reject</button></form>
            </div>
          </div>
        {/each}
      </div>
    {/if}

    <div class="card">
      <h3>API Keys ({data.keys.length})</h3>
      <p class="meta">Tiered agent credentials (<code>ak_…</code>). Approve/reject stays admin-only; agents never need the master key.</p>
      {#if form?.newKey}
        <div class="card" style="border-color:var(--green); margin:0 0 12px;">
          <div><strong>{form.newKey.name}</strong> — copy now, it is never shown again:</div>
          <pre style="margin-top:8px; background:#000; padding:12px; border-radius:8px; overflow:auto; font-size:12px;">{form.newKey.key}</pre>
        </div>
      {/if}
      {#if form?.revoked}
        <p class="meta">Revoked key {form.revoked}.</p>
      {/if}
      {#each data.keys as k}
        <div class="rel">
          <span><strong>{k.name}</strong> · {(k.permissions ?? []).join(", ")} · {k.rateLimit}/h{#if k.agentId} · <code>{k.agentId}</code>{/if}</span>
          <span class="meta">{k.createdAt?.slice(0, 10) ?? ""}{#if k.lastUsedAt} · used {k.lastUsedAt.slice(0, 10)}{/if}{#if k.expiresAt} · exp {k.expiresAt.slice(0, 10)}{/if}</span>
          <form method="POST" action="?/revokeKey" on:submit={(e) => !confirm(`Revoke key "${k.name}"?`) && e.preventDefault()} style="margin-left:auto;">
            <input type="hidden" name="id" value={k.id} /><button class="btn reject">Revoke</button>
          </form>
        </div>
      {:else}
        <p style="color:var(--muted);">No agent keys issued yet.</p>
      {/each}
      <form method="POST" action="?/issueKey" style="display:flex; gap:10px; margin-top:12px; flex-wrap:wrap;">
        <input
          name="name"
          placeholder="Key name (e.g. research-bot)"
          required
          style="flex:2; min-width:160px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:12px 14px; border-radius:10px;"
        />
        <input
          name="rateLimit"
          type="number"
          value="1000"
          min="1"
          max="100000"
          title="Hourly request budget"
          style="flex:1; min-width:90px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:12px 14px; border-radius:10px;"
        />
        <label class="meta" style="display:flex; align-items:center; gap:4px;"><input type="checkbox" name="permissions" value="research" checked /> research</label>
        <label class="meta" style="display:flex; align-items:center; gap:4px;"><input type="checkbox" name="permissions" value="propose" /> propose</label>
        <label class="meta" style="display:flex; align-items:center; gap:4px;"><input type="checkbox" name="permissions" value="publish" /> publish</label>
        <button style="background:var(--accent); color:#fff; border:none; padding:0 22px; border-radius:10px; font-weight:600; cursor:pointer;">Issue key</button>
      </form>
    </div>

    <div class="card" style="border-color:var(--risk);">
      <h3>Danger zone: delete entity</h3>
      <p class="meta">FK-safe removal (relationships, claims, change-events go first). Nothing auto-deletes — every removal is your explicit call.</p>
      <form method="POST" action="?/lookupEntity" style="display:flex; gap:10px;">
        <input
          name="slug"
          placeholder="entity slug (e.g. netflix)"
          style="flex:1; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:12px 14px; border-radius:10px;"
        />
        <button style="background:var(--surface-2); color:var(--text); border:1px solid var(--border); padding:0 22px; border-radius:10px; font-weight:600; cursor:pointer;">Inspect</button>
      </form>
      {#if form?.lookup}
        <div class="rel" style="align-items:flex-start; margin-top:12px;">
          <div style="flex:1;">
            <div><strong>{form.lookup.name}</strong> <span class="meta">· {form.lookup.type}</span></div>
            <div class="meta">
              {(form.lookup.categories ?? []).join(", ") || "no categories"} ·
              conf {form.lookup.confidence ?? "—"} · {form.lookup.rels} rels · {form.lookup.claims} claims
            </div>
          </div>
        </div>
        <form method="POST" action="?/deleteEntity" style="display:flex; gap:10px; margin-top:10px;">
          <input type="hidden" name="slug" value={form.lookup.slug} />
          <input
            name="confirm"
            placeholder="type the slug to confirm deletion"
            style="flex:1; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:12px 14px; border-radius:10px;"
          />
          <button class="btn reject">Delete</button>
        </form>
      {/if}
      {#if form?.deleted}
        <p class="meta" style="margin-top:10px;">
          Deleted <strong>{form.deleted.slug}</strong> (+{form.deleted.relationships_removed} rels, +{form.deleted.claims_removed} claims).
        </p>
      {/if}
      {#if form?.merged}
        <p class="meta" style="margin-top:10px;">
          Merged <strong>{form.merged.loser}</strong> → <strong>{form.merged.winner}</strong>
          ({form.merged.relationships_repointed} rels, {form.merged.claims_repointed} claims repointed).
        </p>
      {/if}
      <form method="POST" action="?/mergeEntities" style="display:flex; gap:10px; margin-top:12px; flex-wrap:wrap;">
        <input
          name="loser"
          placeholder="loser slug (absorbed; history repointed to winner)"
          value={mergeLoser}
          style="flex:1; min-width:140px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:12px 14px; border-radius:10px;"
        />
        <input
          name="winner"
          placeholder="winner slug (kept)"
          value={mergeWinner}
          style="flex:1; min-width:140px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:12px 14px; border-radius:10px;"
        />
        <input
          name="confirm"
          placeholder="type loser>winner to confirm"
          style="flex:1; min-width:140px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:12px 14px; border-radius:10px;"
        />
        <button class="btn approve">Merge</button>
      </form>
    </div>

    <div class="card">
      <h3>Research Queues</h3>
      {#if data.queues && Object.keys(data.queues).length}
        {#each Object.entries(data.queues) as [qname, q]}
          <div class="rel" style="align-items:flex-start;">
            <div style="flex:1;">
              <div><strong>{qname.replace(/_/g, " ")}</strong> · {q.count}</div>
              {#if (q.sample ?? []).length}
                <div class="meta" style="margin-top:4px;">
                  {#each q.sample.slice(0, 5) as s}
                    <div style="margin-top:2px;">
                      {#if qname === "duplicates"}
                        <code>{s.a_slug}</code> ≈ <code>{s.b_slug}</code> [{s.signals}]
                        <a style="color:var(--accent);" href={`/admin?merge_loser=${encodeURIComponent(s.a_slug)}&merge_winner=${encodeURIComponent(s.b_slug)}`}>merge →</a>
                      {:else if s.slug}
                        {s.name ?? s.slug} <span class="meta">({s.slug})</span>
                      {:else if s.statement}
                        {(s.statement ?? "").slice(0, 90)}
                      {:else if s.title}
                        {(s.title ?? "").slice(0, 90)}
                      {:else}
                        <code>{s.id?.slice(0, 8) ?? "?"}</code> {s.research_type ?? s.type ?? ""}
                        {#if s.id && String(s.id).length > 20}<a style="color:var(--accent);" href={`/admin/proposals/${s.id}`}>proposal →</a>{/if}
                      {/if}
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          </div>
        {/each}
      {:else}
        <p style="color:var(--muted);">No queue data (API unreachable?).</p>
      {/if}
    </div>

    <div class="card" style="border-color:var(--risk);">
      <h3>Failed Runs ({data.failedRuns.length})</h3>
      {#each data.failedRuns.slice(0, 10) as r}
        <div class="rel">
          <span><strong>{r.agent_id ?? r.id}</strong> · {r.type}</span>
          <span class="meta">{r.metrics?.error ?? `${r.metrics?.failures ?? 0} item failures`}</span>
          {#if r.metrics?.proposal_id}
            <a class="meta" style="color:var(--accent);" href={`/admin/proposals/${r.metrics.proposal_id}`}>proposal →</a>
          {/if}
        </div>
      {:else}
        <p style="color:var(--muted);">No failures recorded.</p>
      {/each}
    </div>

    <div class="card">
      <h3>Source Review (sample of {data.sources.length})</h3>
      {#if data.sources.length}
        <p class="meta">By type: {sourcesByType.map(([t, n]) => `${t} ${n}`).join(" · ")}</p>
        {#if weakSources.length}
          <div class="meta" style="margin-top:6px;">Low reliability (&lt;60%):</div>
          {#each weakSources as s}
            <div class="meta" style="margin-top:2px;">
              {s.title || s.url} · {s.type} · rel {Math.round((s.reliability ?? 0) * 100)}%
            </div>
          {/each}
        {/if}
      {:else}
        <p style="color:var(--muted);">No source data.</p>
      {/if}
    </div>

    <div class="card">
      <h3>Change History (latest {data.changes.length})</h3>
      {#each data.changes.slice(0, 15) as h}
        <div class="rel">
          <span><strong>{h.field}</strong> changed</span>
          <span class="meta" style="margin-left:auto;">{String(h.created_at).slice(0, 10)}</span>
        </div>
      {:else}
        <p style="color:var(--muted);">No changes recorded.</p>
      {/each}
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
          {#if r.metrics?.search_discovered != null}
            <span class="meta" title="sources discovered vs accepted">{r.metrics.search_discovered}→{r.metrics.sources_accepted ?? "?"} src</span>
          {/if}
          {#if r.metrics?.rejected?.count}
            <span class="meta" title="rejected at materialize">{r.metrics.rejected.count} rejected</span>
          {/if}
          {#if r.metrics?.duration_ms != null}
            <span class="meta">{Math.round(r.metrics.duration_ms / 1000)}s</span>
          {/if}
          <span style="margin-left:auto; color:var(--muted); font-size:12px;">
            <button class="linklike" on:click={() => (traceId = traceId === r.id ? null : r.id)}>trace</button>
          </span>
        </div>
        {#if traceId === r.id}
          {@const tp = traceProposal(r.metrics?.proposal_id)}
          <div class="card" style="margin:0 0 8px 16px; border-color:var(--accent);">
            <div class="meta">run {r.id.slice(0, 8)} · {r.agent_id} · {r.type} · {r.status}</div>
            {#if tp}
              <div style="margin-top:4px;">
                → <a style="color:var(--accent);" href={`/admin/proposals/${tp.id}`}>proposal</a>
                <span class="meta">
                  · {tp.status} · verdict {tp.payload?.verification?.verdict ?? "?"} · conf {tp.confidence ?? "?"}
                  {#if tp.payload?.materialize_report} · materialized {tp.payload.materialize_report.entities ?? 0}e/{tp.payload.materialize_report.relationships ?? 0}r · dropped {(tp.payload.materialize_report.dropped ?? []).length}{/if}
                  {#if tp.payload?.auto_publish} · auto ({tp.status}){/if}
                </span>
              </div>
            {:else}
              <div class="meta" style="margin-top:4px;">no linked proposal (batch/maintenance run)</div>
            {/if}
          </div>
        {/if}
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
            {#if p.payload?.monitored?.until}
              <span class="meta" title="Tier-B monitored publish">👁 until {String(p.payload.monitored.until).slice(0, 10)}</span>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  </div>
</section>

<style>
  .linklike {
    background: none;
    border: none;
    color: var(--accent);
    cursor: pointer;
    font-size: 12px;
    padding: 0;
  }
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
    border-color: var(--risk);
    color: var(--risk);
  }
</style>
