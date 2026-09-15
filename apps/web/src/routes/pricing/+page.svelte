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
  let cycle: "monthly" | "annual" = "monthly";
  let busy: string | null = null;
  let message: string | null = null;
  let trialEmail = "";
  let trialUseCase = "";
  let trialMsg: string | null = null;

  // Wallet holder verification (Robinhood-only, signed proof).
  let walletAddress: string | null = null;
  let walletTier: TokenTier | null = null;
  let walletDiscountPct = 0;
  let walletBalance: number | null = null;
  let walletMessage: string | null = null;
  let walletSignature: string | null = null;
  let walletVerified = false;
  let walletBusy = false;
  let walletError: string | null = null;

  function shortAddr(a: string): string {
    return `${a.slice(0, 6)}…${a.slice(-4)}`;
  }

  function discounted(price: number, pct: number): number {
    return Math.round(price * (1 - pct / 100) * 100) / 100;
  }

  function shownPrice(p: Plan): string {
    const base = cycle === "annual" ? Math.round(p.priceUsd * 10 * 100) / 100 : p.priceUsd;
    return cycle === "annual" ? `$${base}/yr` : `$${base}/mo`;
  }

  function shownDiscountedPrice(p: Plan): string | null {
    if (!walletVerified || walletDiscountPct === 0) return null;
    const base = cycle === "annual" ? Math.round(p.priceUsd * 10 * 100) / 100 : p.priceUsd;
    const d = discounted(base, walletDiscountPct);
    return cycle === "annual" ? `$${d}/yr` : `$${d}/mo`;
  }

  async function connectWallet() {
    walletError = null;
    const eth = (window as unknown as { ethereum?: { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> } }).ethereum;
    if (!eth) {
      walletError = "No wallet detected — install MetaMask or another EVM wallet, then try again.";
      return;
    }
    walletBusy = true;
    try {
      const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      const addr = accounts?.[0];
      if (!addr || !/^0x[0-9a-fA-F]{40}$/.test(addr)) throw new Error("Wallet did not return a valid address.");
      // Ensure Robinhood Chain (4663 / 0x1237) — vercel error "unknown RPC" was viem hitting an unknown chain.
      const { defineChain } = await import("viem");
      const robinhood = defineChain({
        id: 4663,
        name: "Robinhood",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: {
          default: { http: ["https://robinhood-mainnet.g.alchemy.com/v2/alch_oTBCWtBP5QNHamSCmISCu", "https://rpc.mainnet.chain.robinhood.com"] },
        },
        blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
      });
      try {
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x1237" }] });
      } catch (switchErr: unknown) {
        const se = switchErr as { code?: number };
        if (se?.code === 4902) {
          await eth.request({
            method: "wallet_addEthereumChain",
            params: [
              {
                chainId: "0x1237",
                chainName: "Robinhood",
                nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
                rpcUrls: ["https://robinhood-mainnet.g.alchemy.com/v2/alch_oTBCWtBP5QNHamSCmISCu"],
                blockExplorerUrls: ["https://robinhoodchain.blockscout.com"],
              },
            ],
          });
        } else if (se?.code === 4001) throw new Error("Network switch rejected — Robinhood Chain (4663) is required for holder verification.");
      }
      // 1. Get nonce message to sign
      const nonceRes = await fetch(`${API_BASE}/api/v1/billing/nonce?address=${addr}`);
      const nonceData = await nonceRes.json().catch(() => ({}));
      if (!nonceRes.ok) throw new Error(nonceData.error ?? "Failed to get verification message");
      const message: string = nonceData.message;
      // 2. Sign (personal_sign via viem/wallet, bound to Robinhood chain)
      const { createWalletClient, custom } = await import("viem");
      const client = createWalletClient({ account: addr as `0x${string}`, chain: robinhood, transport: custom(eth as never) });
      const signature = await client.signMessage({ message });
      // 3. Verify + tier lookup
      const verifyRes = await fetch(`${API_BASE}/api/v1/billing/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: addr, message, signature }),
      });
      const v = await verifyRes.json().catch(() => ({}));
      if (!verifyRes.ok) throw new Error(v.error ?? v.detail ?? "Verification failed");
      walletAddress = addr.toLowerCase();
      walletMessage = message;
      walletSignature = signature;
      walletVerified = true;
      walletDiscountPct = v.discountPct ?? 0;
      walletBalance = v.balance ?? null;
      walletTier = v.tier ?? null;
      walletError = null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("User rejected") || msg.includes("user rejected") || msg.includes("4001")) walletError = "Signature rejected — connect again to apply your holder discount.";
      else if (msg.includes("unknown RPC") || msg.includes("Unknown RPC")) walletError = "Wallet RPC error — ensure your wallet is on Robinhood Chain (4663). Try switching networks and reconnecting.";
      else walletError = msg.slice(0, 300);
      walletVerified = false;
    }
    walletBusy = false;
  }

  function disconnectWallet() {
    walletAddress = null;
    walletTier = null;
    walletDiscountPct = 0;
    walletBalance = null;
    walletMessage = null;
    walletSignature = null;
    walletVerified = false;
    walletError = null;
  }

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

  async function checkout(plan: string, provider: "stripe" | "paypal") {
    busy = `${provider}:${plan}`;
    message = null;
    try {
      const r = await fetch(`${API_BASE}/api/v1/billing/checkout`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          plan,
          provider,
          cycle,
          email: email || undefined,
          token_address: walletVerified && walletAddress ? walletAddress : undefined,
          token_message: walletVerified && walletMessage ? walletMessage : undefined,
          token_signature: walletVerified && walletSignature ? walletSignature : undefined,
        }),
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
        style="flex:1; min-width:220px; background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:10px 14px; border-radius:10px;"
      />
    </div>
    {#if walletVerified && walletAddress}
      <div class="card" style="margin-top:0; border-color:var(--green); background:color-mix(in srgb, var(--green) 8%, var(--surface));">
        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          <span class="cat-dot" style="--cat:var(--green)"></span>
          <strong>Holder verified: {shortAddr(walletAddress)}</strong>
          {#if walletTier}
            <span class="cat-chip" style="--cat:var(--gold)">{walletTier.label} · {walletDiscountPct}% off</span>
            <span class="meta">{walletBalance?.toLocaleString()} held</span>
          {:else}
            <span class="meta">{walletBalance?.toLocaleString() ?? "0"} held — no tier yet (hold 1M+ for Bronze 10% off)</span>
          {/if}
          <span class="meta" style="margin-left:auto;">Prices below reflect your discount. Re-verified at renewal.</span>
          <button class="btn" style="padding:6px 10px; font-size:12px;" on:click={disconnectWallet}>Disconnect</button>
        </div>
      </div>
    {/if}
    {#if walletError}<p class="meta" style="margin-top:8px; color:var(--risk);">{walletError}</p>{/if}

    <div class="entity-list" style="margin-top:16px;">
      {#each plans as p}
        {@const disc = shownDiscountedPrice(p)}
        <div class="entity-row" style="display:block; {walletVerified && disc ? 'border-color:var(--green);' : ''}">
          <div style="display:flex; align-items:baseline; gap:10px; flex-wrap:wrap;">
            <strong style="font-size:18px;">{p.name}</strong>
            {#if disc}
              <span style="text-decoration:line-through; opacity:0.6;">{shownPrice(p)}</span>
              <span style="color:var(--green); font-weight:700;">{disc}</span>
              <span class="cat-chip" style="--cat:var(--green); font-size:11px;">−{walletDiscountPct}% holder</span>
            {:else}
              <span>{shownPrice(p)}</span>
            {/if}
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

    {#if tokenTiers.length}
      <div class="card" id="holder-perks" style="margin-top:16px;">
        <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
          <h3 style="margin:0;">AintOnlyAI token perks</h3>
          <span class="meta" style="margin-left:auto;">Robinhood chain only · re-verified at renewal</span>
        </div>
        {#if tokenContract}<p class="meta">Contract: <code>{tokenContract}</code> <span style="opacity:0.7;">· discounts apply at checkout after signing</span></p>{/if}
        {#each tokenTiers as t}
          <div class="rel" style="{walletTier?.label === t.label ? 'border-color:var(--green); background:color-mix(in srgb, var(--green) 6%, transparent);' : ''}">
            <span><strong>{t.label}</strong> · hold {t.minHold.toLocaleString()}+</span>
            <span class="meta" style="margin-left:auto;">{t.discountPct}% off · {t.perks.join(" · ")}</span>
            {#if walletTier?.label === t.label}<span class="cat-chip" style="--cat:var(--green); margin-left:8px;">Your tier</span>{/if}
          </div>
        {/each}
        {#if !walletVerified}
          <div style="margin-top:14px; display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
            <button class="btn approve" style="background:var(--photon-gradient); color:#fff; border:none;" disabled={walletBusy} on:click={connectWallet}>
              {walletBusy ? "…" : "Connect wallet to verify holder discount"}
            </button>
            <span class="meta">Sign a message to prove wallet ownership — no gas. Discount applies automatically at checkout.</span>
          </div>
          {#if walletError}<p class="meta" style="margin-top:8px; color:var(--risk);">{walletError}</p>{/if}
        {:else}
          <p class="meta" style="margin-top:12px; color:var(--green);">✓ Verified holder discount will apply at checkout ({walletDiscountPct}% off). Annual renewals re-verify holder status before charging.</p>
        {/if}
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
