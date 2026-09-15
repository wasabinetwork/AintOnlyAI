<script lang="ts">
  import type { PageData } from "./$types";
  import { API_BASE, entityUrl } from "$lib/api";
  import { PREDICATES, categoryColor } from "@aintonlyai/shared";

  export let data: PageData;
  $: entity = data.entity;
  let verifiedOnly = false;
  // Relationship rows carry only endpoint IDs: resolve types through the
  // loaded graph nodes, falling back to /company/ (which 301s to canonical).
  $: nodeType = (id: string) =>
    (data.graph?.nodes ?? []).find((n) => n.id === id)?.type ?? "company";
  $: relUrl = (id: string) => `/${nodeType(id)}/${id}`;
  $: outgoing = data.relationships.filter((r) => r.subject_id === entity.id);
  $: incoming = data.relationships.filter((r) => r.object_id === entity.id);
  // §17 derived sections (all conditional — render only when data exists).
  $: allRels = [...outgoing, ...incoming];
  $: competitors = allRels.filter((r) => r.predicate === "COMPETES_WITH");
  $: customers = [
    ...incoming.filter((r) => r.predicate === "USED_BY"),
    ...outgoing.filter((r) => r.predicate === "SUPPLIES"),
  ];
  $: partners = allRels.filter((r) => r.predicate === "PARTNERS_WITH");
  $: manufactured = outgoing.filter((r) => r.predicate === "MANUFACTURES" || r.predicate === "DEVELOPS");
  $: products = [...((entity.metrics?.products ?? []) as string[])];
  $: operated = outgoing.filter((r) => r.predicate === "OPERATES");
  $: facilityNodes = (data.graph?.nodes ?? []).filter((n) =>
    ["facility", "data_center", "energy_project"].includes(n.type),
  );
  $: researchNodes = (data.graph?.nodes ?? []).filter((n) =>
    ["paper", "dataset", "standard", "github_repository", "research_lab", "university"].includes(n.type),
  );
  $: paperSources = (data.claims ?? []).flatMap((c) => c.sources ?? []).filter((s) =>
    ["academic_paper", "dataset"].includes(s.type ?? ""),
  );
  $: allSources = (() => {
    const seen = new Map();
    for (const c of data.claims ?? []) for (const s of c.sources ?? []) if (s?.url && !seen.has(s.url)) seen.set(s.url, s);
    return [...seen.values()];
  })();
  $: verifiedShare = data.claims.length
    ? data.claims.filter((c) => c.verified).length / data.claims.length
    : null;
  $: avgRel = allSources.length
    ? allSources.reduce((a, s) => a + (s.reliability ?? 0.55), 0) / allSources.length
    : null;
  $: fmtDate = (v: unknown) => (v ? String(v).slice(0, 10) : null);
  // Ecosystem map (PRD §18): neighborhood grouped into category bands with
  // predicate-labeled edges and a depth selector (default 2, server-rendered).
  let graph = data.graph;
  let mapDepth = 2;
  let mapLoading = false;
  let asOfDate = "";
  let asOfLoading = false;
  let asOfResult: any = null;
  let adjOpen = false;
  let adjLoading = false;
  let adjData: any = null;
  $: adjRows = (adjData?.computed
    ? (Object.entries(adjData.computed.components) as [string, any][])
    : []) as [string, { value?: unknown; normalized?: number | null }][];
  $: adjPts = (k: string, v: { value?: unknown; normalized?: number | null }) => {
    const w = adjData?.computed?.weights?.[k] ?? 0;
    const base = typeof v.normalized === "number" ? v.normalized : typeof v.value === "number" ? v.value : 0;
    return Math.round(base * w * 100);
  };
  async function loadAdj() {
    adjOpen = !adjOpen;
    if (!adjOpen || adjData) return;
    adjLoading = true;
    try {
      const r = await fetch(`${API_BASE}/api/v1/entities/${entity.id}?explain=1`);
      if (r.ok) adjData = (await r.json()).adjacency_explanation;
    } catch {
      // leave empty
    }
    adjLoading = false;
  }
  async function loadAsOf() {
    if (!asOfDate) return;
    asOfLoading = true;
    try {
      const r = await fetch(
        `${API_BASE}/api/v1/entities/${entity.id}/history?at=${encodeURIComponent(new Date(asOfDate).toISOString())}`,
      );
      if (r.ok) asOfResult = await r.json();
    } catch {
      // keep previous result
    }
    asOfLoading = false;
  }
  let mapDir: "outgoing" | "incoming" | "both" = "both";
  let mapPred = "";
  let mapZoom = 1;
  async function reloadMap() {
    mapLoading = true;
    try {
      const r = await fetch(
        `${API_BASE}/api/v1/graph/${entity.id}?depth=${mapDepth}&dir=${mapDir}${mapPred ? `&predicate=${mapPred}` : ""}`,
      );
      if (r.ok) graph = await r.json();
    } catch {
      // keep previous graph on failure
    }
    mapLoading = false;
  }
  async function setDepth(d: number) {
    mapDepth = d;
    await reloadMap();
  }
  $: mapViewBox = (() => {
    const w = 300 / mapZoom;
    const h = 360 / mapZoom;
    return `${150 - w / 2} ${180 - h / 2} ${w} ${h}`;
  })();
  $: mapNodes = (graph?.nodes ?? []).filter((n) => n.id !== entity.id).slice(0, 18);
  $: mapBands = (() => {
    const m = new Map<string, typeof mapNodes>();
    for (const n of mapNodes) {
      const cat = ((n as any).categories?.[0] ?? "other").replace(/_/g, " ");
      if (!m.has(cat)) m.set(cat, []);
      m.get(cat)!.push(n);
    }
    return [...m.entries()].slice(0, 5);
  })();
  $: mapPosById = (() => {
    const pos = new Map<string, { x: number; y: number }>([[entity.id, { x: 150, y: 34 }]]);
    mapBands.forEach(([_, nodes], bi) => {
      const y = 104 + bi * 52;
      nodes.forEach((n, j) => {
        const x = nodes.length === 1 ? 150 : 28 + j * (244 / (nodes.length - 1));
        pos.set(n.id, { x, y });
      });
    });
    return pos;
  })();
  $: shortName = (s: string) => (s.length > 16 ? s.slice(0, 15) + "…" : s);
  // Machine-readable head: canonical + alternates + embedded JSON-LD so
  // crawlers and agents get the structured record without a second fetch.
  const SCHEMA_TYPE: Record<string, string> = {
    company: "Organization",
    organization: "Organization",
    research_lab: "Organization",
    university: "CollegeOrUniversity",
    fund: "InvestmentFund",
    investment: "InvestmentFund",
    product: "Product",
    technology: "Product",
    semiconductor: "Product",
    hardware_component: "Product",
    dataset: "Dataset",
    paper: "ScholarlyArticle",
    facility: "Place",
    data_center: "Place",
    energy_project: "Place",
    project: "Project",
    event: "Event",
    person: "Person",
    government_program: "GovernmentService",
    standard: "DefinedTerm",
    github_repository: "SoftwareSourceCode",
  };
  $: canon = `https://aintonlyai.world${entityUrl(entity)}`;
  $: headLd = {
    "@context": "https://schema.org",
    "@type": SCHEMA_TYPE[entity.type] ?? "Thing",
    identifier: entity.id,
    name: entity.name,
    description: entity.description,
    url: entity.website || undefined,
    sameAs: entity.website || undefined,
    foundingDate: entity.founded ? String(entity.founded) : undefined,
    areaServed: entity.country || undefined,
    keywords: (entity.categories ?? []).join(", "),
    ...(entity.ticker ? { tickerSymbol: entity.ticker } : {}),
    ...(entity.ai_adjacency_score != null
      ? {
          additionalProperty: {
            "@type": "PropertyValue",
            name: "ai_adjacency_score",
            value: entity.ai_adjacency_score,
          },
        }
      : {}),
  };
  $: headDesc = (entity.description || `${entity.name} — AI infrastructure directory entry.`).slice(0, 160);
</script>

<svelte:head>
  <title>{entity.name} — AintOnlyAI</title>
  <meta name="description" content={headDesc} />
  <link rel="canonical" href={canon} />
  <link rel="alternate" type="application/json" href={`${canon}.json`} />
  <link rel="alternate" type="application/ld+json" href={`${canon}/ld.json`} />
  {@html `<script type="application/ld+json">${JSON.stringify(headLd).replace(/</g, "\\u003c")}</script>`}
</svelte:head>

<section class="entity-head">
  <div class="container">
    <div class="breadcrumb"><a href="/">Directory</a> / {entity.type.replace(/_/g, " ")}</div>
    <h1>{entity.name}{entity.ticker ? ` (${entity.ticker})` : ""}</h1>
    <p class="desc">{entity.description}</p>
    <div style="margin-top:14px;">
      {#each entity.categories as c}
        <a class="cat-chip" style="--cat:{categoryColor(c)}" href={`/search?category=${encodeURIComponent(c)}`}>{c.replace(/_/g, " ")}</a>
      {/each}
      {#if entity.website}
        <a class="pill" href={entity.website} target="_blank" rel="noreferrer">website ↗</a>
      {/if}
      {#if entity.ai_adjacency_score}
        <span class="pill" style="border-color:var(--green); color:var(--green);">AI Adjacency {entity.ai_adjacency_score}/100</span>
      {/if}
      {#if entity.confidence}
        <span class="pill">Confidence {Math.round(entity.confidence * 100)}%</span>
      {/if}
    </div>
    <p class="meta" style="margin-top:10px;">
      {[entity.country, entity.founded ? `founded ${entity.founded}` : null, entity.ticker ? `ticker ${entity.ticker}` : null]
        .filter(Boolean)
        .join(" · ")}
      {#if entity.updated_at}<br />Updated {fmtDate(entity.updated_at)}{#if entity.last_researched_at} · researched {fmtDate(entity.last_researched_at)}{/if}{#if entity.last_verified_at} · verified {fmtDate(entity.last_verified_at)}{/if}{#if entity.next_research_at} · next review {fmtDate(entity.next_research_at)}{/if}{#if entity.created_at} · listed {fmtDate(entity.created_at)}{/if}
      {/if}
      {#if entity.overdue}<br /><span style="color:var(--gold);">⚠ research overdue — re-review queued</span>{/if}
    </p>
  </div>
</section>

<div class="container">
  {#if entity.metrics?.what_they_do}
    <div class="card">
      <h3>What They Do</h3>
      <p style="color:var(--muted); line-height:1.6;">{entity.metrics.what_they_do}</p>
    </div>
  {/if}
  {#if entity.metrics?.ai_revenue_exposure}
    <div class="card">
      <h3>AI Revenue Exposure</h3>
      <p style="color:var(--muted); line-height:1.6;">{entity.metrics.ai_revenue_exposure}</p>
    </div>
  {/if}
  {#if entity.description}
    <div class="card">
      <h3>Why it matters to AI</h3>
      {#if entity.metrics?.why_matters}
        <p style="color:var(--muted); line-height:1.6;">{entity.metrics.why_matters}</p>
      {:else}
        <p style="color:var(--muted); line-height:1.6;">
          {entity.name} operates within the AI industrial ecosystem across
          {entity.categories.map((c) => c.replace(/_/g, " ")).join(", ")}. Its role sits
          {incoming.length > 0 ? ` downstream of ${incoming.length} entities that depend on it` : ""}
          {outgoing.length > 0 ? ` and upstream of ${outgoing.length} dependencies` : ""}.
        </p>
      {/if}
    </div>
  {/if}

  <div class="cols">
    {#if outgoing.length}
      <div class="card">
        <h3>AI Dependency Map</h3>
        {#each outgoing as r}
          <div class="rel">
            <span class="pred">{r.predicate}</span>
            <a href={relUrl(r.object_id)}>{r.object_id.replace("ent_", "")}</a>
            {#if r.verified}<span class="verified">✓</span>{/if}
            <span style="margin-left:auto; color:var(--muted); font-size:12px;" title="sources · validity · agent">{(r.source_ids ?? []).length} src{#if r.valid_from || r.valid_to} · {String(r.valid_from ?? "?").slice(0, 10)}→{String(r.valid_to ?? "…").slice(0, 10)}{/if}{#if r.agent_id} · {r.agent_id}{/if} · {Math.round((r.confidence ?? 0) * 100)}%</span>
          </div>
        {/each}
      </div>
    {/if}

    {#if incoming.length}
      <div class="card">
        <h3>AI Impact Map</h3>
        {#each incoming as r}
          <div class="rel">
            <a href={relUrl(r.subject_id)}>{r.subject_id.replace("ent_", "")}</a>
            <span class="pred">{r.predicate}</span>
            {#if r.verified}<span class="verified">✓</span>{/if}
            <span style="margin-left:auto; color:var(--muted); font-size:12px;" title="sources · validity · agent">{(r.source_ids ?? []).length} src{#if r.valid_from || r.valid_to} · {String(r.valid_from ?? "?").slice(0, 10)}→{String(r.valid_to ?? "…").slice(0, 10)}{/if}{#if r.agent_id} · {r.agent_id}{/if} · {Math.round((r.confidence ?? 0) * 100)}%</span>
          </div>
        {/each}
      </div>
    {/if}
  </div>

  {#if products.length || manufactured.length}
    <div class="card">
      <h3>Products</h3>
      {#if products.length}
        <div style="margin-bottom:8px;">
          {#each products as p}<span class="pill">{p}</span>{/each}
        </div>
      {/if}
      {#each manufactured as r}
        <div class="rel">
          <span class="pred">{r.predicate}</span>
          <a href={relUrl(r.object_id)}>{r.object_id.replace("ent_", "")}</a>
          {#if r.verified}<span class="verified">✓</span>{/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if customers.length || partners.length}
    <div class="card">
      <h3>Customers &amp; Partners</h3>
      {#each customers as r}
        <div class="rel">
          <a href={relUrl(r.subject_id === entity.id ? r.object_id : r.subject_id)}>{(r.subject_id === entity.id ? r.object_id : r.subject_id).replace("ent_", "")}</a>
          <span class="pred">{r.predicate === "SUPPLIES" ? "customer" : "uses"}</span>
          {#if r.verified}<span class="verified">✓</span>{/if}
        </div>
      {/each}
      {#each partners as r}
        <div class="rel">
          <a href={relUrl(r.subject_id === entity.id ? r.object_id : r.subject_id)}>{(r.subject_id === entity.id ? r.object_id : r.subject_id).replace("ent_", "")}</a>
          <span class="pred">partner</span>
          {#if r.verified}<span class="verified">✓</span>{/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if competitors.length}
    <div class="card">
      <h3>Competitors</h3>
      {#each competitors as r}
        <div class="rel">
          <a href={relUrl(r.subject_id === entity.id ? r.object_id : r.subject_id)}>{(r.subject_id === entity.id ? r.object_id : r.subject_id).replace("ent_", "")}</a>
          {#if r.verified}<span class="verified">✓</span>{/if}
          <span style="margin-left:auto; color:var(--muted); font-size:12px;">{Math.round((r.confidence ?? 0) * 100)}%</span>
        </div>
      {/each}
    </div>
  {/if}

  {#if operated.length || facilityNodes.length}
    <div class="card">
      <h3>Facilities</h3>
      {#if entity.metrics?.capacity_mw}
        <p class="meta" style="margin-bottom:8px;">
          Capacity {entity.metrics.capacity_mw} MW{#if entity.metrics.capacity_status} · {entity.metrics.capacity_status}{/if}{#if entity.metrics.site} · {entity.metrics.site}{/if}{#if entity.metrics.city} · {entity.metrics.city}{/if}
        </p>
      {/if}
      {#each operated as r}
        <div class="rel">
          <span class="pred">operates</span>
          <a href={relUrl(r.object_id)}>{r.object_id.replace("ent_", "")}</a>
          {#if r.verified}<span class="verified">✓</span>{/if}
        </div>
      {/each}
      {#each facilityNodes.filter((n) => n.id !== entity.id).slice(0, 8) as n}
        <div class="rel">
          <a href={entityUrl(n)}>{n.name}</a>
          <span class="meta">{n.type.replace(/_/g, " ")}</span>
        </div>
      {/each}
    </div>
  {/if}

  {#if researchNodes.filter((n) => n.id !== entity.id).length || paperSources.length}
    <div class="card">
      <h3>Research</h3>
      {#each researchNodes.filter((n) => n.id !== entity.id).slice(0, 8) as n}
        <div class="rel">
          <a href={entityUrl(n)}>{n.name}</a>
          <span class="meta">{n.type.replace(/_/g, " ")}</span>
        </div>
      {/each}
      {#each paperSources.slice(0, 6) as s}
        <div class="meta" style="margin-top:2px;">
          {#if s.url}<a style="color:var(--accent);" href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a>{:else}{s.title}{/if}
          {#if s.publisher} · {s.publisher}{/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if mapNodes.length}
    <div class="card">
      <h3>Ecosystem Map</h3>
      <p class="sub">
        Neighborhood grouped by layer — click any node to explore.
        Depth:
        {#each [1, 2, 3] as d}
          <button
            class="depth-btn"
            class:active={mapDepth === d}
            disabled={mapLoading}
            on:click={() => setDepth(d)}
          >{d}</button>
        {/each}
        <select
          bind:value={mapDir}
          on:change={reloadMap}
          disabled={mapLoading}
          aria-label="Direction"
          style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:2px 6px; border-radius:8px; font-size:12px;"
        >
          <option value="both">both</option>
          <option value="outgoing">depends on</option>
          <option value="incoming">depended on by</option>
        </select>
        <select
          bind:value={mapPred}
          on:change={reloadMap}
          disabled={mapLoading}
          aria-label="Predicate"
          style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:2px 6px; border-radius:8px; font-size:12px; max-width:130px;"
        >
          <option value="">all relations</option>
          {#each PREDICATES as p}<option value={p}>{p.replace(/_/g, " ").toLowerCase()}</option>{/each}
        </select>
        <button class="depth-btn" disabled={mapLoading || mapZoom >= 3} on:click={() => (mapZoom = Math.min(3, mapZoom + 0.5))} title="Zoom in">+</button>
        <button class="depth-btn" disabled={mapLoading || mapZoom <= 1} on:click={() => (mapZoom = Math.max(1, mapZoom - 0.5))} title="Zoom out">−</button>
        {#if mapLoading}<span class="meta"> loading…</span>{/if}
      </p>
      <svg viewBox={mapViewBox} style="width:100%; max-width:560px; display:block; margin:0 auto;" role="img" aria-label="Ecosystem graph">
        {#each (graph?.edges ?? []) as e}
          {@const a = mapPosById.get(e.subject_id)}
          {@const b = mapPosById.get(e.object_id)}
          {#if a && b}
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--border)" stroke-width="1.5" />
            <text
              x={(a.x + b.x) / 2}
              y={(a.y + b.y) / 2 - 3}
              text-anchor="middle"
              font-size="6.5"
              fill="var(--muted)"
              class="edge-label"
            >{e.predicate.replace(/_/g, " ").toLowerCase()}</text>
          {/if}
        {/each}
        <a href={entityUrl(entity)}>
          <circle cx="150" cy="34" r="17" fill="var(--accent)" />
          <text x="150" y="38" text-anchor="middle" font-size="9" fill="#fff">{shortName(entity.name)}</text>
        </a>
        {#each mapBands as [cat, nodes], bi}
          <text x="10" y={86 + bi * 52} font-size="9" fill="var(--muted)">{cat}</text>
          {#each nodes as n}
            {@const p = mapPosById.get(n.id)}
            {#if p}
              <a href={entityUrl(n)}>
                <circle cx={p.x} cy={p.y} r="12" fill="var(--surface-2)" stroke="var(--accent)" stroke-width="1.5" />
                <text x={p.x} y={p.y + 3} text-anchor="middle" font-size="7.5" fill="var(--text)">{shortName(n.name)}</text>
                <title>{n.name} ({n.type})</title>
              </a>
            {/if}
          {/each}
        {/each}
      </svg>
    </div>
  {/if}

  {#if data.claims.length}
    <div class="card">
      <h3>
        Claims &amp; Evidence
        <label class="meta" style="font-weight:normal; margin-left:10px;">
          <input type="checkbox" bind:checked={verifiedOnly} /> verified only
        </label>
      </h3>
      {#each data.claims.filter((c) => !verifiedOnly || c.verified) as c (c.id)}
        <div class="claim">
          <div>{c.statement}</div>
          {#if c.object_text}<div class="meta" style="margin-top:2px;">→ literal: {c.object_text}</div>{/if}
          <div style="margin-top:4px; font-size:12px; color:var(--muted);">
            {#if c.verified}<span class="verified">✓ verified</span>{/if}
            <span class="conf">{Math.round((c.confidence ?? 0) * 100)}% confidence</span>
            {#if c.agent_id} · by <span class="meta">{c.agent_id}</span>{/if}
            · {c.source_ids.length} source(s)
            {#if c.valid_from || c.valid_to} · valid {String(c.valid_from ?? "?").slice(0, 10)}→{String(c.valid_to ?? "…").slice(0, 10)}{/if}
          </div>
          {#if (c.sources ?? []).length}
            <div style="margin-top:6px; font-size:12px;">
              {#each (c.sources ?? []) as s}
                <div class="meta" style="margin-top:2px;">
                  {#if s.url}
                    <a style="color:var(--accent);" href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a>
                  {:else}
                    {s.title}
                  {/if}
                  {#if s.type && s.type !== "web"} · {s.type.replace(/_/g, " ")}{/if}
                  {#if s.publisher} · {s.publisher}{/if}
                  {#if s.published_at} · {String(s.published_at).slice(0, 10)}{/if}
                  {#if s.reliability} · rel {Math.round(s.reliability * 100)}%{/if}
                  {#if s.content_hash} · <span title={s.content_hash}>hash {String(s.content_hash).slice(0, 8)}</span>{/if}
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <p class="sub">No verified claims yet — uncheck to see all.</p>
      {/each}
    </div>
  {/if}

  {#if verifiedShare !== null || allSources.length}
    <div class="card">
      <h3>Data Confidence</h3>
      <p class="meta">
        {#if entity.confidence}Overall {Math.round(entity.confidence * 100)}%{/if}
        {#if verifiedShare !== null} · {Math.round(verifiedShare * 100)}% of {data.claims.length} claims verified{/if}
        {#if allSources.length} · {allSources.length} source(s){/if}
        {#if avgRel !== null} · mean reliability {Math.round(avgRel * 100)}%{/if}
        {#if entity.ai_adjacency_score} · AI Adjacency {entity.ai_adjacency_score}/100
          <button class="depth-btn" on:click={loadAdj}>{adjOpen ? "hide" : "why?"}</button>{/if}
        {#if entity.criticality_score !== null && entity.criticality_score !== undefined} · Criticality {entity.criticality_score}/100{/if}
        · <a style="color:var(--accent);" href={`${API_BASE}/api/v1/entities/${entity.id}/evidence`} target="_blank" rel="noreferrer">evidence breakdown →</a>
      </p>
      {#if adjOpen}
        <div class="card" style="margin:8px 0 0; border-color:var(--green);">
          {#if adjLoading}<span class="meta">computing…</span>
          {:else if adjData?.computed}
            <div class="meta">Calculated {adjData.computed.version} — recomputed on every materialize + nightly reconcile. Seed baselines are superseded.</div>
            {#each adjRows as [k, v]}
              <div class="rel">
                <span>{k.replace(/_/g, " ")} <span class="meta">(×{Math.round((adjData.computed.weights[k] ?? 0) * 100)}%)</span></span>
                <span class="meta" style="margin-left:auto;">{typeof v.value === "object" ? JSON.stringify(v.value)?.slice(0, 60) : String(v.value ?? "—")} → +{adjPts(k, v)} pts</span>
              </div>
            {/each}
          {:else}<span class="meta">No breakdown available.</span>{/if}
        </div>
      {/if}
    </div>
  {/if}

  {#if entity.criticality_score !== null && entity.criticality_score !== undefined}
    <div class="card" style="border-color:var(--gold);">
      <h3>If {entity.name} disappeared</h3>
      <p class="meta">
        Criticality {entity.criticality_score}/100 (calculated v1 — downstream reach,
        substitutes, concentration, geography, uniqueness).
        <a style="color:var(--accent);" href={`${API_BASE}/api/v1/graph/${entity.id}/impact`} target="_blank" rel="noreferrer">Impact analysis →</a>
      </p>
    </div>
  {/if}

  {#if allSources.length}
    <div class="card">
      <h3>Sources ({allSources.length})</h3>
      {#each allSources.slice(0, 20) as s}
        <div class="meta" style="margin-top:2px;">
          {#if s.url}<a style="color:var(--accent);" href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a>{:else}{s.title}{/if}
          {#if s.type && s.type !== "web"} · {s.type.replace(/_/g, " ")}{/if}
          {#if s.publisher} · {s.publisher}{/if}
          {#if s.reliability} · rel {Math.round(s.reliability * 100)}%{/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if (data.history ?? []).length}
    <div class="card">
      <h3>Timeline</h3>
      <div style="display:flex; gap:8px; align-items:center; margin-bottom:10px;">
        <span class="meta">View as of:</span>
        <input type="date" bind:value={asOfDate} style="background:var(--surface-2); border:1px solid var(--border); color:var(--text); padding:6px 10px; border-radius:8px;" />
        <button class="depth-btn" on:click={loadAsOf} disabled={!asOfDate || asOfLoading}>Show</button>
        {#if asOfLoading}<span class="meta">loading…</span>{/if}
      </div>
      {#if asOfResult}
        <div class="card" style="margin:0 0 12px; border-color:var(--accent);">
          <div><strong>As of {asOfResult.at.slice(0, 10)}</strong> <span class="meta">({asOfResult.applied_events} later events rewound)</span></div>
          <div class="meta" style="margin-top:4px;">{(asOfResult.entity.description || "(no description)").slice(0, 220)}</div>
          <div class="meta">Gaps: {(asOfResult.gaps ?? []).join(" · ").slice(0, 220)}</div>
          <button class="depth-btn" style="margin-top:8px;" on:click={() => (asOfResult = null)}>Clear</button>
        </div>
      {/if}
      {#each data.history as h}
        <div class="rel">
          <span><strong>{h.field}</strong> changed</span>
          <span class="meta" style="margin-left:auto;">{String(h.created_at).slice(0, 10)}</span>
        </div>
        <div class="meta" style="margin:2px 0 8px;">
          {JSON.stringify(h.old_value)?.slice(0, 140)} → {JSON.stringify(h.new_value)?.slice(0, 140)}
        </div>
      {/each}
    </div>
  {/if}

  <div class="card">
    <h3>Machine-readable</h3>
    <p style="color:var(--muted); font-size:14px;">
          <a style="color:var(--accent);" href={`${entityUrl(entity)}.json`}>{entity.slug}.json</a>
      ·
          <a style="color:var(--accent);" href={`${entityUrl(entity)}.json?include=relationships,claims,sources,graph`}>full</a>
      ·
          <a style="color:var(--accent);" href={`${entityUrl(entity)}/ld.json`}>{entity.slug}/ld.json</a>
    </p>
  </div>
</div>

<style>
  .rel {
    flex-wrap: wrap;
    overflow-wrap: anywhere;
  }
  @media (max-width: 480px) {
    .edge-label {
      display: none;
    }
  }
  .depth-btn {
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    border-radius: 8px;
    margin-left: 6px;
    padding: 2px 10px;
    font-size: 12px;
    cursor: pointer;
  }
  .depth-btn.active {
    border-color: var(--accent);
    color: var(--accent);
  }
  .depth-btn:disabled {
    opacity: 0.5;
    cursor: wait;
  }
</style>
