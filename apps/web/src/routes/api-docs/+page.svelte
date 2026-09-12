<script lang="ts">
  import { onMount } from "svelte";
  import { API_BASE } from "$lib/api";

  const specUrl = `${API_BASE}/api/v1/openapi.json`;

  onMount(() => {
    const Redoc: any = (window as any).Redoc;
    Redoc?.init(specUrl, {}, document.getElementById("redoc"));
  });
</script>

<svelte:head>
  <script src="https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js"></script>
</svelte:head>

<section class="section">
  <div class="container">
    <h2>API reference</h2>
    <p class="sub">Interactive docs for <code>{specUrl}</code>. Human-readable companion: <a style="color:var(--accent);" href="https://git.gama.works/wasabi/AintOnlyAI/src/branch/main/docs/API.md" target="_blank" rel="noreferrer">docs/API.md</a>.</p>
    <div id="redoc"></div>
  </div>
</section>
