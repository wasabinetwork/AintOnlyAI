<script lang="ts">
  import "../app.css";
  import { API_BASE } from "$lib/api";

  const year = new Date().getFullYear();

  const TOKEN_ADDRESS = "0x62F896c65bFF881D035c8fd6C039aEE5075f4BDf";
  const TOKEN_URL = `https://www.ponsfamily.com/launchpad/${TOKEN_ADDRESS}`;
  const TOKEN_SHORT = `${TOKEN_ADDRESS.slice(0, 6)}…${TOKEN_ADDRESS.slice(-6)}`;

  let copied = false;
  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(TOKEN_ADDRESS);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = TOKEN_ADDRESS;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }
</script>

<header class="site-header">
  <div class="container">
    <a class="brand" href="/">AintOnly<span>AI</span></a>
    <nav style="display:flex; gap:20px; font-size:14px; color:var(--muted);">
      <a href="/search">Explore</a>
      <a href="/directory">Directory</a>
      <a href="/screener">Screener</a>
      <a href="/metrics">Metrics</a>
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
      <a href="/ask">Ask</a>
      <a href="/ecosystem">Ecosystem chain</a>
      <a href="/screener">Screener</a>
      <a href="/compare">Compare</a>
      <a href="/metrics">Metrics</a>
      <a href="/pricing">Pricing</a>
      <a href="/status">Status</a>
    </div>
    <div>
      <div class="footer-heading">Build</div>
      <a href={`${API_BASE}/api/v1`} target="_blank" rel="noreferrer">API</a>
      <a href="/api-docs">API docs</a>
      <a href={`${API_BASE}/api/v1/export?format=jsonl`} target="_blank" rel="noreferrer">Dataset export</a>
      <a href={`${API_BASE}/api/v1/browse/events?format=rss`} target="_blank" rel="noreferrer">Event feed</a>
      <a href="/llms.txt" target="_blank" rel="noreferrer">llms.txt (agents)</a>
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
    <div>
      <div class="footer-heading">Token</div>
      <a href={TOKEN_URL} target="_blank" rel="noreferrer">AintOnlyAI Token</a>
      <span class="contract-row">
        <a
          class="contract"
          href={TOKEN_URL}
          target="_blank"
          rel="noreferrer"
          title={TOKEN_ADDRESS}>{TOKEN_SHORT}</a
        >
        <button class="copy-btn" on:click={copyAddress} title="Copy contract address">
          {copied ? "✓" : "⧉"}
        </button>
      </span>
      <span class="chain">RobinHood Chain</span>
    </div>
  </div>
  <div class="container footer-bottom">
    <span>© {year} AintOnlyAI</span>
    <span>Data: <a href="https://aintonlyai.world" target="_blank" rel="noreferrer">AintOnlyAI</a>, CC-BY-4.0</span>
    <span>Built by <a href="https://gama.works/" target="_blank" rel="noreferrer">GAMA Works</a></span>
  </div>
</footer>

<style>
  .footer {
    text-align: left;
  }
  .footer-grid {
    display: grid;
    grid-template-columns: 2fr 1fr 1fr 1fr 1fr 1fr;
    gap: 28px;
  }
  .contract-row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
  }
  .contract-row .contract {
    margin-bottom: 0;
  }
  .contract {
    font-family: ui-monospace, monospace;
    font-size: 13px;
  }
  .copy-btn {
    background: none;
    border: none;
    color: var(--muted);
    cursor: pointer;
    font-size: 14px;
    padding: 0 2px;
  }
  .copy-btn:hover {
    color: var(--accent);
  }
  .chain {
    display: block;
    margin-bottom: 8px;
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
