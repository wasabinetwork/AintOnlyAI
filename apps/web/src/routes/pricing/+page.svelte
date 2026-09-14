<script lang="ts">
  import { API_BASE } from "$lib/api";

  interface Plan {
    plan: string;
    name: string;
    priceUsd: number;
    budget: number;
    blurb: string;
    features: string[];
  }
  interface TokenTier {
    minHold: number;
    discountPct: number;
    label: string;
    perks: string[];
  }

  let plans: Plan[] = [];
  let tokenTiers: TokenTier[] = [];
  let tokenContract: string | null = null;
  let email = "";
  let tokenAddress = "";
  let busy: string | null = null;
  let message: string | null = null;

  async function load() {
    try {
      const r = await fetch(`${API_BASE}/api/v1/billing/plans`);
      if (r.ok) {
        const d = await r.json();
        plans = d.plans ?? [];
        tokenTiers = d.token_tiers ?? [];
        tokenContract = d.token_contract ?? null;
      }
    } catch {
      // static fallback below
    }
  }
  load();

  async function checkout(plan: string, provider: "stripe" | "paypal") {
    busy = `${provider}:${plan}`;
    message = null;
    try {
      const r = await fetch(`${API_BASE}/api/v1/billing/checkout`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan, provider, email: email || undefined, token_address: tokenAddress || undefined }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "checkout failed");
      if (d.url) window.location.href = d.url;
      else message = `Order created (${d.order_id ?? d.session_id}). Approve it to complete.`;
    } catch (e) {
      message = e instanceof Error ? e.message : "checkout failed";
    }
    busy = null;
  }
</script>

<svelte:head>
  <title>Pricing — AintOnlyAI</title>
  <meta name="description" content="AintOnlyAI plans: free public directory, paid API, research intelligence, enterprise." />
  <link rel="canonical" href="https://aintonlyai.world/pricing" />
</svelte:head>

<section class="section">
  <div class="container">
    <div class="breadcrumb"><a href="/">Directory</a> / Pricing</div>
    <h1>Pricing</h1>
    <p class="sub">
      The public directory stays free forever. Intelligence — API volume,
      reasoning, alerts, feeds, private environments — is paid.
    </p>

    <div style="display:flex; gap:10px; flex-wrap:wrap; margin:16px 0 24px;">
      <input
        type="email"
        placeholder="email for receipt + key delivery"
        bind:value={email}
        style="flex:2; min-width:220px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:10px 14px; border-radius:10px;"
      />
      <input
        type="text"
        placeholder="token address for holder discount (0x…)"
        bind:value={tokenAddress}
        style="flex:2; min-width:220px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:10px 14px; border-radius:10px;"
      />
    </div>

    <div class="entity-list">
      {#each plans as p}
        <div class="entity-row" style="display:block;">
          <div style="display:flex; align-items:baseline; gap:10px; flex-wrap:wrap;">
            <strong style="font-size:18px;">{p.name}</strong>
            <span>{p.priceUsd === 0 ? "Free" : `$${p.priceUsd}/mo`}</span>
            <span class="meta">{p.budget.toLocaleString()} req/h · {p.blurb}</span>
          </div>
          <div class="meta" style="margin:6px 0 10px;">{p.features.join(" · ")}</div>
          {#if p.priceUsd > 0}
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button class="btn approve" disabled={busy !== null} on:click={() => checkout(p.plan, "stripe")}>
                {busy === `stripe:${p.plan}` ? "…" : "Pay with card (Stripe)"}
              </button>
              <button class="btn approve" disabled={busy !== null} on:click={() => checkout(p.plan, "paypal")}>
                {busy === `paypal:${p.plan}` ? "…" : "Pay with PayPal"}
              </button>
              <a class="btn" href="#crypto">Pay with USDC / USDT ↓</a>
            </div>
          {:else}
            <div class="meta">No key needed for public reads. <a style="color:var(--accent);" href="/llms.txt">Agent docs →</a></div>
          {/if}
        </div>
      {/each}
    </div>
    {#if message}<p class="meta" style="margin-top:12px;">{message}</p>{/if}

    <div class="card" id="crypto" style="margin-top:24px;">
      <h3>Pay with crypto (USDC / USDT on Ethereum + Base)</h3>
      <p class="meta">
        Request a quote below (or <code>POST /api/v1/billing/crypto/quote</code>),
        send the exact amount to the treasury address, then confirm with the tx hash.
        Token-holder discounts apply automatically when you attach your address.
      </p>
    </div>

    {#if tokenTiers.length}
      <div class="card" style="margin-top:16px;">
        <h3>AintOnlyAI token perks</h3>
        {#if tokenContract}<p class="meta">Contract: <code>{tokenContract}</code></p>{/if}
        {#each tokenTiers as t}
          <div class="rel">
            <span><strong>{t.label}</strong> · hold {t.minHold.toLocaleString()}+</span>
            <span class="meta" style="margin-left:auto;">{t.discountPct}% off · {t.perks.join(" · ")}</span>
          </div>
        {/each}
      </div>
    {/if}

    <div class="card" id="rate-limits" style="margin-top:16px;">
      <h3>Rate limits</h3>
      <p class="meta">
        Keyless public traffic: 600 req/h per IP. Keyed budgets by plan
        (Developer 1k · Research 10k · Agent 100k · Enterprise 1M+/h, custom
        overrides available). Endpoint costs: reads 1, verify/extract 2,
        ingestion 5, agent scans 10. Over-budget calls return <code>429</code>
        with <code>Retry-After</code> and fire quota webhook events.
      </p>
    </div>
  </div>
</section>

<style>
  .btn {
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    padding: 8px 16px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 13px;
    font-weight: 600;
    text-decoration: none;
  }
  .approve {
    border-color: var(--green);
    color: var(--green);
  }
  .btn:disabled {
    opacity: 0.4;
    cursor: wait;
  }
</style>
