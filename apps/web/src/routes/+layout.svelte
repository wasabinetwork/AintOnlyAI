<script lang="ts">
  import "../app.css";
</script>

<header class="site-header">
  <div class="container">
    <a class="brand" href="/">AintOnly<span>AI</span></a>
    <nav style="display:flex; gap:20px; font-size:14px; color:var(--muted);">
      <a href="/search">Explore</a>
      <a href="/company/nvidia">Directory</a>
      <a href="/admin">Admin</a>
      <a href="http://localhost:8787/api/v1" target="_blank" rel="noreferrer">API</a>
    </nav>
  </div>
</header>

<main>
  <slot />
</main>

<footer class="footer">
  <div class="container">
    The directory of everything that makes the AI era possible. Agent-native, evidence-first.
  </div>
</footer>
