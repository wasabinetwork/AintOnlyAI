<script lang="ts">
  import type { PageData } from "./$types";
  import { API_BASE } from "$lib/api";

  export let data: PageData;

  interface Plan {
    plan: string;
    name: string;
    priceUsd: number;
    budget: number;
    blurb: string;
    features: string[];
    guarantee?: string;
  }
  interface TokenTier {
    minHold: number;
    discountPct: number;
    label: string;
    perks: string[];
  }

  $: plans = (data.plans ?? []) as Plan[];
  $: tokenTiers = (data.tokenTiers ?? []) as TokenTier[];
  $: tokenContract = data.tokenContract as string | null;
  let email = "";
  let tokenAddress = "";
  let cycle: "monthly" | "annual" = "monthly";
  let busy: string | null = null;
  let message: string | null = null;
  let trialEmail = "";
  let trialUseCase = "";
  let trialMsg: string | null = null;

  async function requestTrial() {
    busy = "trial";
    trialMsg = null;
    try {
      const r = await fetch(`${API_BASE}/api/v1/keys/request`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: trialEmail, use_case: trialUseCase }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "request failed");
      trialMsg = "Trial requested — check your inbox once approved (7-day Developer key).";
      trialEmail = "";
      trialUseCase = "";
    } catch (e) {
      trialMsg = e instanceof Error ? e.message : "request failed";
    }
    busy = null;
  }

  function shownPrice(p: Plan): string {
    if (cycle === "annual") {
      const annual = Math.round(p.priceUsd * 10 * 100) / 100;
      return `$${annual}/yr`;
    }
    return `$${p.priceUsd}/mo`;
  }

  async function checkout(plan: string, provider: "stripe" | "paypal") {
    busy = `${provider}:${plan}`;
    message = null;
    try {
      const r = await fetch(`${API_BASE}/api/v1/billing/checkout`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan, provider, cycle, email: email || undefined, token_address: tokenAddress || undefined }),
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
  <meta name="description" content="AintOnlyAI plans: free public directory, keyed Developer access, research intelligence, agent volume, enterprise." />
  <link rel="canonical" href="https://aintonlyai.world/pricing" />
</svelte:head>

<section class="section">
  <div class="container">
    <div class="breadcrumb"><a href="/">Directory</a> / Pricing</div>
    <h1>Pricing</h1>
    <p class="sub">
      The public directory stays free forever (600 req/h per IP, no key).
      Intelligence — keyed API volume, reasoning, alerts, feeds, private
      environments — is paid. Annual billing gets 2 months free.
    </p>

    <div style="display:flex; gap:10px; flex-wrap:wrap; margin:16px 0 8px; align-items:center;">
      <div style="display:flex; border:1px solid var(--border); border-radius:10px; overflow:hidden;">
        <button class="btn cycle" class:active={cycle === "monthly"} on:click={() => (cycle = "monthly")}>Monthly</button>
        <button class="btn cycle" class:active={cycle === "annual"} on:click={() => (cycle = "annual")}>Annual · 2 mo free</button>
      </div>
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
            <span>{shownPrice(p)}</span>
            <span class="meta">{p.budget.toLocaleString()} req/h · {p.blurb}</span>
          </div>
          <div class="meta" style="margin:6px 0 10px;">{p.features.join(" · ")}</div>
          {#if p.guarantee}<div class="meta" style="margin:0 0 10px; color:var(--green);">✓ {p.guarantee}</div>{/if}
          {#if p.plan === "developer"}
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button class="btn approve" disabled={busy !== null} on:click={() => checkout(p.plan, "stripe")}>
                {busy === `stripe:${p.plan}` ? "…" : "Pay with card (Stripe)"}
              </button>
              <button class="btn approve" disabled={busy !== null} on:click={() => checkout(p.plan, "paypal")}>
                {busy === `paypal:${p.plan}` ? "…" : "Pay with PayPal"}
              </button>
              <a class="btn" href="#trial">Free 7-day trial ↓</a>
            </div>
          {:else}
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button class="btn approve" disabled={busy !== null} on:click={() => checkout(p.plan, "stripe")}>
                {busy === `stripe:${p.plan}` ? "…" : "Pay with card (Stripe)"}
              </button>
              <button class="btn approve" disabled={busy !== null} on:click={() => checkout(p.plan, "paypal")}>
                {busy === `paypal:${p.plan}` ? "…" : "Pay with PayPal"}
              </button>
              <a class="btn" href="#x402">Pay per call ↓</a>
            </div>
          {/if}
        </div>
      {/each}
    </div>
    {#if message}<p class="meta" style="margin-top:12px;">{message}</p>{/if}

    <div class="card" id="x402" style="margin-top:24px;">
      <h3>Pay per call (x402, no account needed)</h3>
      <p class="meta">
        Metered calls (<code>POST /agents/ask</code> $0.10 for reasoning,
        <code>/agents/forecast</code> $0.20 for documentary scenario outlooks)
        accept USDC on Base via the x402 protocol: call without a key, receive
        <code>402</code> with payment requirements, pay with any x402 wallet,
        retry with the payment header. Roughly 116 paid asks cost the same as
        one Research month — subscribe when you call daily. Outlooks describe
        what documented evidence implies; they are not predictions. Plan
        subscriptions stay on card/PayPal.
      </p>
    </div>

    <div class="card" id="trial" style="margin-top:16px;">
      <h3>Try Developer free for 7 days</h3>
      <p class="meta">Request a trial key — approved manually, full Developer budget, expires automatically. No card required.</p>
      <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:10px;">
        <input
          type="email"
          placeholder="you@example.com"
          bind:value={trialEmail}
          style="flex:1; min-width:200px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:10px 14px; border-radius:10px;"
        />
        <input
          type="text"
          placeholder="what will you build?"
          bind:value={trialUseCase}
          style="flex:2; min-width:220px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:10px 14px; border-radius:10px;"
        />
        <button class="btn approve" disabled={busy !== null || !trialEmail || !trialUseCase} on:click={requestTrial}>
          {busy === "trial" ? "…" : "Request trial"}
        </button>
      </div>
      {#if trialMsg}<p class="meta" style="margin-top:8px;">{trialMsg}</p>{/if}
    </div>

    {#if tokenTiers.length}      <div class="card" style="margin-top:16px;">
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
  .cycle {
    border: 0;
    border-radius: 0;
  }
  .cycle.active {
    background: var(--accent);
    color: #fff;
  }
  .btn:disabled {
    opacity: 0.4;
    cursor: wait;
  }
</style>
