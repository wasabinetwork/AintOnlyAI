<script lang="ts">
  import type { PageData } from "./$types";
  export let data: PageData;
  $: ok = data.health?.status === "ok";
</script>

<section class="section">
  <div class="container">
    <h2>System status</h2>
    <p class="sub">Live platform health for humans and agents.</p>
    <div class="card">
      <div class="rel">
        <span><strong>API</strong></span>
        <span class="pred" style={ok ? "color:var(--green);" : "color:var(--risk);"}>{ok ? "operational" : "down"}</span>
      </div>
      <div class="rel">
        <span>Search provider</span>
        <span class="meta">{data.status?.search_provider ?? "unknown"}</span>
      </div>
      <div class="rel">
        <span>LLM configured</span>
        <span class="meta">{data.status?.llm_configured ? "yes" : "no"}</span>
      </div>
      <div class="rel">
        <span>Research backlog</span>
        <span class="meta">
          stale {data.queues?.stale?.count ?? 0} · orphans {data.queues?.orphans?.count ?? 0} · unverified {data.queues?.unverified_claims?.count ?? 0}
        </span>
      </div>
    </div>
  </div>
</section>
