<script lang="ts">
  import { page } from "$app/stores";

  // Machine-readable paths get bare JSON errors (correct for agents);
  // human pages get the styled site error.
  $: isJson =
    $page.url.pathname.endsWith(".json") ||
    ($page.url.pathname.startsWith("/api/") ?? false);
</script>

{#if isJson}
  <pre style="padding:24px;">{JSON.stringify(
    { message: $page.error?.message ?? "Not found" },
    null,
    2,
  )}</pre>
{:else}
  <section class="section">
    <div class="container">
      <h1>{$page.status}</h1>
      <p class="sub">{$page.error?.message ?? "Something went wrong."}</p>
      <p><a style="color:var(--accent);" href="/">← Back to the directory</a></p>
    </div>
  </section>
{/if}
