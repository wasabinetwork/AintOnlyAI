<script lang="ts">
  import { onMount } from "svelte";

  onMount(() => {
    const Redoc: any = (window as any).Redoc;
    Redoc?.init("/api/v1/openapi.json", {}, document.getElementById("redoc"));
  });
</script>

<svelte:head>
  <script src="https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js"></script>
</svelte:head>

<section class="section">
  <div class="container">
    <h2>API reference</h2>
    <p class="sub">Interactive docs for <code>/api/v1/openapi.json</code>. Human-readable companion: <a style="color:var(--accent);" href="https://git.gama.works/wasabi/AintOnlyAI/src/branch/main/docs/API.md" target="_blank" rel="noreferrer">docs/API.md</a>.</p>
    <div id="redoc"></div>
  </div>
</section>
