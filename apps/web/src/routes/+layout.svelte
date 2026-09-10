<script lang="ts">
  import "../app.css";
  import { API_BASE } from "$lib/api";

  const year = new Date().getFullYear();
</script>

<header class="site-header">
  <div class="container">
    <a class="brand" href="/">AintOnly<span>AI</span></a>
    <nav style="display:flex; gap:20px; font-size:14px; color:var(--muted);">
      <a href="/search">Explore</a>
      <a href="/directory">Directory</a>
      <!-- /admin is intentionally unlisted: gated by Cloudflare Access -->
      <a href={`${API_BASE}/api/v1`} target="_blank" rel="noreferrer">API</a>
    </nav>
  </div>
</header>

<main>
  <slot />
</main>

<footer class="footer">
  <div class="container footer-grid">
    <div>
      <div class="footer-brand">AintOnly<span>AI</span></div>
      <p>
        The directory of everything that makes the AI era possible. Agent-native,
        evidence-first. Every entity page ships JSON + JSON-LD for agents.
      </p>
    </div>
    <div>
      <div class="footer-heading">Explore</div>
      <a href="/search">Explore</a>
      <a href="/directory">Directory</a>
      <a href={`${API_BASE}/api/v1`} target="_blank" rel="noreferrer">API</a>
    </div>
    <div>
      <div class="footer-heading">Connect</div>
      <a href="https://t.me/aintonlyai" target="_blank" rel="noreferrer">Telegram</a>
      <a href="https://x.com/AintOnlyAI" target="_blank" rel="noreferrer">X (Twitter)</a>
      <a href="https://www.instagram.com/aintonlyai" target="_blank" rel="noreferrer">Instagram</a>
    </div>
    <div>
      <div class="footer-heading">Project</div>
      <a href="https://git.gama.works/wasabi/AintOnlyAI" target="_blank" rel="noreferrer">Repository</a>
      <a
        href="https://git.gama.works/wasabi/AintOnlyAI/src/branch/main/CONTRIBUTING.md"
        target="_blank"
        rel="noreferrer">Contributing</a
      >
    </div>
  </div>
  <div class="container footer-bottom">
    <span>© {year} AintOnlyAI</span>
    <span>Built by <a href="https://gama.works/" target="_blank" rel="noreferrer">GAMA Works</a></span>
  </div>
</footer>

<style>
  .footer {
    text-align: left;
  }
  .footer-grid {
    display: grid;
    grid-template-columns: 2fr 1fr 1fr 1fr;
    gap: 28px;
  }
  .footer-grid p {
    margin: 8px 0 0;
    line-height: 1.6;
  }
  .footer-brand {
    font-weight: 700;
    font-size: 16px;
    color: var(--text);
  }
  .footer-brand span {
    color: var(--accent);
  }
  .footer-heading {
    font-weight: 600;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    margin-bottom: 10px;
  }
  .footer-grid a {
    display: block;
    margin-bottom: 8px;
  }
  .footer-bottom {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 26px;
    padding-top: 18px;
    border-top: 1px solid var(--border);
  }
  @media (max-width: 720px) {
    .footer-grid {
      grid-template-columns: 1fr 1fr;
    }
  }
</style>
