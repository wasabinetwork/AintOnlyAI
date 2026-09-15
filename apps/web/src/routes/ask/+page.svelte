<script lang="ts">
  import { API_BASE, entityUrl } from "$lib/api";

  let question = "";
  let apiKey = "";
  let loading = false;
  let error: string | null = null;
  let result: any = null;

  if (typeof localStorage !== "undefined") apiKey = localStorage.getItem("aio-key") ?? "";

  async function ask(e: Event) {
    e.preventDefault();
    if (!question.trim()) return;
    loading = true;
    error = null;
    result = null;
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem("aio-key", apiKey);
      const r = await fetch(`${API_BASE}/api/v1/agents/ask`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(apiKey ? { "x-api-key": apiKey } : {}) },
        body: JSON.stringify({ question: question.trim() }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "ask failed");
      result = d;
    } catch (err) {
      error = err instanceof Error ? err.message : "ask failed";
    }
    loading = false;
  }
</script>

<svelte:head>
  <title>Ask the graph — AintOnlyAI</title>
  <meta name="description" content="Natural-language reasoning over the AI infrastructure knowledge graph." />
  <link rel="canonical" href="https://aintonlyai.world/ask" />
</svelte:head>

<section class="section">
  <div class="container">
    <div class="breadcrumb"><a href="/">Directory</a> / Ask</div>
    <h1>Ask the graph</h1>
    <p class="sub">
      Questions become structured graph queries with cited evidence. Try
      “Which publicly traded companies are 2–4 layers upstream from
      hyperscaler AI capex?”
    </p>
    <form class="search-bar" on:submit={ask} style="max-width:100%;">
      <input type="text" placeholder="Ask about the AI supply chain…" bind:value={question} />
      <button type="submit" disabled={loading}>{loading ? "…" : "Ask"}</button>
    </form>
    <div style="margin-top:10px;">
      <input
        type="password"
        placeholder="API key (research tier) — saved locally"
        bind:value={apiKey}
        style="width:100%; max-width:420px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:8px 12px; border-radius:8px;"
      />
      <p class="meta" style="margin-top:6px;">
        Needs a research-tier key (<a style="color:var(--accent);" href="/pricing">pricing</a>).
        Without one you'll get a 401 — the directory itself stays free.
      </p>
    </div>

    {#if error}
      <div class="card" style="border-color:var(--risk); margin-top:16px;"><strong>Error:</strong> {error}</div>
    {/if}
    {#if result}
      <div class="card" style="margin-top:16px;">
        <h3>{result.interpretation}</h3>
        <p class="meta">operator: {result.op}</p>
        {#if result.answer?.nodes}
          <div class="entity-list" style="margin-top:10px;">
            {#each result.answer.nodes.slice(0, 12) as n}
              <a class="entity-row" href={entityUrl(n.node)}>
                <div>
                  <div>{n.node.name}{n.node.ticker ? ` (${n.node.ticker})` : ""}</div>
                  <div class="meta">
                    {#if n.distance != null}hop {n.distance} · {/if}{n.node.type.replace(/_/g, " ")}
                    {#if n.benefit != null} · benefit {Math.round(n.benefit)}{/if}
                  </div>
                </div>
                {#if n.node.ai_adjacency_score}<div class="score">{n.node.ai_adjacency_score}</div>{/if}
              </a>
            {/each}
          </div>
          {#if result.answer?.evidence?.claims?.length}
            <h3 style="margin-top:16px;">Supporting evidence</h3>
            {#each result.answer.evidence.claims.slice(0, 5) as c}
              <div class="meta" style="margin-top:4px;">“{String(c.statement).slice(0, 160)}”{c.verified ? " ✓" : ""}</div>
            {/each}
          {/if}
        {:else if result.answer?.results}
          <p class="meta">{result.answer.count} results (see search for groups)</p>
        {:else}
          <pre class="meta" style="white-space:pre-wrap;">{JSON.stringify(result.answer, null, 2).slice(0, 2000)}</pre>
        {/if}
      </div>
    {/if}
  </div>
</section>
