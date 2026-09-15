<script lang="ts">
  import type { PageData, ActionData } from "./$types";
  import { ENTITY_TYPES, canonicalPredicate } from "@aintonlyai/shared";
  export let data: PageData;
  export let form: ActionData;

  const isKnownType = (t: unknown): boolean =>
    typeof t === "string" && (ENTITY_TYPES as readonly string[]).includes(t);
  // Aliases accepted (DEVELOPED → DEVELOPS); truly unknown predicates are
  // rejected at materialize with an itemized reason — never coerced.
  const isKnownPred = (p: unknown): boolean => canonicalPredicate(p) !== undefined;
  // Heuristic near-duplicate match: substring (min length 4) or token-level
  // edit distance ≤ 2. Deliberately conservative to avoid false alarms.
  function normTok(s: string): string {
    return (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }
  function lev(a: string, b: string): number {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }
  function similar(a: string, b: string): boolean {
    const A = normTok(a), B = normTok(b);
    if (!A || !B) return false;
    if (A.length >= 4 && B.length >= 4 && (A.includes(B) || B.includes(A))) return true;
    const ta = A.split(" ").filter((t) => t.length >= 4);
    const tb = B.split(" ").filter((t) => t.length >= 4);
    return ta.some((x) => tb.some((y) => x === y || lev(x, y) <= 2));
  }

  $: p = data.proposal;
  $: payload = p?.payload ?? {};
  $: entities = payload.entities ?? [];
  $: relationships = payload.relationships ?? [];
  $: claims = payload.claims ?? [];
  $: sources = payload.sources ?? [];
  // Merge-first actions: parse "slugA ~ slugB" pairs out of the
  // near_dupe_warning check detail into prefilled /admin merge links.
  // Approving below without merging publishes the fork (reviewer judgment).
  $: dupePairs = (() => {
    const chk = (payload.verification?.checks ?? []).find((c: any) => c.name === "near_dupe_warning");
    const out: [string, string][] = [];
    const re = /(\S+) ~ (\S+)/g;
    let m;
    const detail = String(chk?.detail ?? "");
    while ((m = re.exec(detail)) !== null) out.push([m[1], m[2]]);
    return out.slice(0, 8);
  })();

  function slugOf(e: any): string {
    return e.slug ?? (e.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  }
  function toggleIn(arr: boolean[], i: number) {
    const next = arr.slice();
    next[i] = !next[i];
    return next;
  }

  // Selection state (all checked by default). Checkboxes are associated with
  // the single selForm below via the `form` attribute, so only checked
  // indexes are submitted.
  let selE: boolean[] = [];
  let selR: boolean[] = [];
  let selC: boolean[] = [];
  $: if (selE.length !== entities.length) selE = entities.map(() => true);
  $: if (selR.length !== relationships.length) selR = relationships.map(() => true);
  $: if (selC.length !== claims.length) selC = claims.map(() => true);

  $: selESlugs = new Set(
    entities.filter((_: any, i: number) => selE[i]).map(slugOf),
  );
  // A checked rel/claim is KEPT only if every endpoint is selected or already
  // in the DB — mirroring the server closure rule. Checked-but-uncovered rows
  // would be dropped on submit and are shown dimmed.
  $: relKept = relationships.map((r: any, i: number) => {
    const ok = (s: string | undefined) =>
      !s || selESlugs.has(s) || data.existingSlugs.has(s);
    return !!(selR[i] && ok(r.subject_slug) && ok(r.object_slug));
  });
  $: claimKept = claims.map((c: any, i: number) => {
    const ok = (s: string | undefined) =>
      !s || selESlugs.has(s) || data.existingSlugs.has(s);
    return !!(selC[i] && ok(c.subject_slug) && ok(c.object_slug));
  });
  $: kept = {
    e: selE.filter(Boolean).length,
    r: relKept.filter(Boolean).length,
    c: claimKept.filter(Boolean).length,
  };
  $: droppedR = selR.filter(Boolean).length - kept.r;
  $: droppedC = selC.filter(Boolean).length - kept.c;

  // Stub risk recomputed from the KEPT selection: referenced by kept
  // rels/claims, but neither selected as an entity nor already in the DB.
  // Unchecking the referencing rows removes the warning in real time.
  $: referencedSlugs = (() => {
    const s = new Set<string>();
    relationships.forEach((r: any, i: number) => {
      if (!relKept[i]) return;
      if (r.subject_slug) s.add(r.subject_slug);
      if (r.object_slug) s.add(r.object_slug);
    });
    claims.forEach((c: any, i: number) => {
      if (!claimKept[i]) return;
      if (c.subject_slug) s.add(c.subject_slug);
      if (c.object_slug) s.add(c.object_slug);
    });
    return s;
  })();
  $: stubRisk = [...referencedSlugs].filter(
    (s) => !selESlugs.has(s) && !data.existingSlugs.has(s),
  );
  // Tier 1 (red): referenced-unlisted PLUS selected entities with an invalid
  // type that kept rels/claims point at (server rejects them, then re-creates
  // them as empty company stubs).
  $: invalidReferenced = entities
    .filter(
      (e: any, i: number) =>
        selE[i] && !isKnownType(e.type) && referencedSlugs.has(slugOf(e)),
    )
    .map(slugOf);
  $: emptyStubs = [...new Set([...stubRisk, ...invalidReferenced])];
  // Tier 2 (amber): selected, valid type, but no description AND no
  // categories — lands as a thin low-quality row (not an empty stub).
  $: thinRows = entities
    .filter(
      (e: any, i: number) =>
        selE[i] &&
        isKnownType(e.type) &&
        !e.description &&
        ((e.categories ?? []).length === 0),
    )
    .map(slugOf);
  // Tier 3 (gray): stub-risk slugs that look like entities already in the DB
  // under another slug/name (e.g. hyperscale-data-centers ≈ hyperscalers).
  $: fuzzyHints = stubRisk
    .map((s) => {
      const hit = (data.existingNames ?? []).find(
        (e: any) => e.slug !== s && (similar(s, e.slug) || similar(s, e.name)),
      );
      return hit ? { slug: s, match: hit } : null;
    })
    .filter((f): f is { slug: string; match: any } => f !== null);
  $: nameOf = (slug: string) => {
    const e = entities.find((x: any) => slugOf(x) === slug);
    return e ? e.name : slug.replace(/-/g, " ");
  };
  $: done = !!form?.selectionResult;
  $: sel = form?.selectionResult as any;
  // Auto-published rows can be reverted (data stays; row stops counting).
  // Everything else closed is read-only review.
  $: revertible =
    !!p &&
    p.status === "published" &&
    !!p.payload?.auto_publish &&
    !p.payload.auto_publish.reverted_at;
  $: locked = !!p && p.status !== "pending" && !revertible;
</script>

<section class="section">
  <div class="container">
    <div class="breadcrumb"><a href="/admin">Admin</a> / proposal</div>

    {#if data.apiError || !p}
      <div class="card" style="border-color:var(--risk);">
        <strong>Could not load proposal:</strong> {data.apiError ?? "not found"}
        <div class="meta">base: {data.apiBase}</div>
      </div>
    {:else}
      <h2>{payload.entity_hint ?? "Proposal"}</h2>
      <p class="sub">
        tier {p.reviewTier ?? p.review_tier ?? "C"} · status {p.status} ·
        confidence {p.confidence ?? "—"} · {p.created_at?.slice(0, 10) ?? ""}
      </p>

      {#if payload.verification}
        {@const v = payload.verification}
        <div
          class="card"
          style={v.verdict === "verified"
            ? "border-color:var(--green);"
            : v.verdict === "rejected"
              ? "border-color:var(--risk);"
              : "border-color:var(--gold);"}
        >
          <h3>Verification: {v.verdict} (tier {v.tier ?? "?"})</h3>
          <p class="meta">Advisory only — publishing still requires your approval.</p>
          {#each v.checks ?? [] as chk}
            <div class="rel">
              <span>{chk.pass ? "✓" : "✗"} {chk.name}</span>
              <span class="meta">{chk.detail}</span>
            </div>
          {/each}
          {#if (v.contradicts ?? []).length > 0}
            <div class="rel" style="border-color:var(--risk);">
              <span>⚠ {(v.contradicts ?? []).length} contradiction(s) — Tier-A auto-publish blocked</span>
            </div>
            {#each v.contradicts ?? [] as x}
              <div class="meta">claim #{x.i} ↔ claim #{x.j}: {x.reason}</div>
            {/each}
          {/if}
          {#if dupePairs.length > 0}
            <div class="rel" style="border-color:var(--gold);">
              <span>⚠ {dupePairs.length} possible duplicate(s) — merge first, or approve below if distinct</span>
            </div>
            {#each dupePairs as [a, b]}
              <div class="meta">
                <code>{a}</code> ≈ <code>{b}</code>
                <a style="color:var(--accent);" href={`/admin?merge_loser=${encodeURIComponent(a)}&merge_winner=${encodeURIComponent(b)}`}>merge →</a>
              </div>
            {/each}
          {/if}
        </div>
      {:else if p.status === "pending"}
        <div class="card"><p class="meta">Verification running… refresh shortly.</p></div>
      {:else}
        <div class="card"><p class="meta">Not verified (legacy proposal, predates the verification stage).</p></div>
      {/if}

      {#if done}
        <div class="card" style="border-color:var(--green);">
          <h3>Published selection</h3>
          <p class="meta">
            Landed {sel.included.entities} entities · {sel.included.relationships} rels ·
            {sel.included.claims} claims. Dropped {sel.dropped.relationships} rels ·
            {sel.dropped.claims} claims (endpoints not selected). Remainder discarded.
          </p>
          <a style="color:var(--accent);" href="/admin">← Back to queue</a>
        </div>
      {:else if locked}
        <div class="card">
          <strong>
            {p.status === "rejected" ? "Rejected" : "Published"}
            {p.reviewed_at ? `on ${p.reviewed_at.slice(0, 10)}` : ""} — read-only review.
          </strong>
          {#if p.payload?.auto_publish}
            <div class="meta">
              Auto-published {p.payload.auto_publish.at?.slice(0, 16).replace("T", " ") ?? ""}:
              {p.payload.auto_publish.reason ?? ""}
              {p.payload.auto_publish.reverted_at ? "(reverted)" : ""}
            </div>
          {:else}
            <div class="meta">This proposal is closed; no further actions available.</div>
          {/if}
        </div>
      {:else if revertible}
        <div class="card" style="border-color:var(--gold);">
          <strong>Auto-published {p.payload.auto_publish.at?.slice(0, 16).replace("T", " ") ?? ""}</strong>
          <div class="meta">{p.payload.auto_publish.reason ?? ""}</div>
          <form method="POST" action="?/revert" style="margin-top:10px;">
            <button class="btn reject">Revert auto-publish</button>
          </form>
          <div class="meta">Reverting marks the row rejected; graph data stays in place.</div>
        </div>
      {:else}
        {#if form?.error}
          <div class="card" style="border-color:var(--risk);">
            <strong>Action failed:</strong> {form.error}
          </div>
        {/if}
        <div style="display:flex; gap:8px; margin:12px 0 20px; flex-wrap:wrap;">
          <form method="POST" action="?/approve">
            <button class="btn approve">Approve all</button>
          </form>
          <form method="POST" action="?/approveMonitored" title="Tier-B: publish with 14-day monitoring watch">
            <button class="btn approve">Approve monitored</button>
          </form>
          <form method="POST" action="?/reject">
            <button class="btn reject">Reject</button>
          </form>
          <form id="selForm" method="POST" action="?/approveSelected">
            <button
              class="btn approve"
              disabled={kept.e + kept.r + kept.c === 0}
              title="Approve only the checked rows"
            >
              Approve selected ({kept.e}e · {kept.r}r · {kept.c}c)
            </button>
          </form>
        </div>
      {/if}

      {#if emptyStubs.length > 0}
        <div class="card" style="border-color:var(--risk);">
          <h3>⛔ Will auto-create {emptyStubs.length} empty stub{emptyStubs.length === 1 ? "" : "s"} with current selection</h3>
          <p class="meta">
            Referenced by kept relationships/claims but listed nowhere (or listed with an
            invalid type) — these land as empty company rows. Uncheck the referencing
            rows to avoid them:
          </p>
          <div style="display:flex; flex-wrap:wrap; gap:8px;">
            {#each emptyStubs as s}
              <span class="pred">{s}</span>
            {/each}
          </div>
          {#if fuzzyHints.length > 0}
            <div class="meta" style="margin-top:10px;">Possible duplicates already in the graph:</div>
            {#each fuzzyHints as f}
              <div class="meta"><code>{f.slug}</code> ≈ <strong>{f.match.name}</strong> ({f.match.slug})</div>
            {/each}
          {/if}
        </div>
      {/if}
      {#if thinRows.length > 0}
        <div class="card" style="border-color:var(--gold);">
          <h3>⚠ {thinRows.length} thin {thinRows.length === 1 ? "row" : "rows"} (no description/categories)</h3>
          <p class="meta">
            Valid type, but no content — these land as low-quality rows, not empty stubs.
            Uncheck to exclude, or approve and enrich later:
          </p>
          <div style="display:flex; flex-wrap:wrap; gap:8px;">
            {#each thinRows as s}
              <span class="pred">{s}</span>
            {/each}
          </div>
        </div>
      {/if}

      <div class="card">
        <h3>Entities ({entities.length})</h3>
        {#each entities as e, idx}
          <div class="rel" style="align-items:flex-start;">
            <input
              type="checkbox"
              form="selForm"
              name="entities"
              value={idx}
              checked={selE[idx]}
              on:change={() => (selE = toggleIn(selE, idx))}
              disabled={done || p.status !== "pending"}
              title="include in selection"
            />
            <div style="flex:1;">
              <div>
                <strong>{e.name}</strong>
                <span class="meta"> · {e.type ?? "?"}</span>
                {#if data.existingSlugs.has(slugOf(e))}
                  <span class="pred">EXISTS</span>
                {:else}
                  <span class="pred" style="color:var(--accent);">NEW</span>
                {/if}
              </div>
              {#if e.description}
                <div class="meta">{e.description.slice(0, 220)}</div>
              {:else}
                <div class="meta" style="color:var(--gold);">no description</div>
              {/if}
              <div class="meta">
                {(e.categories ?? []).join(", ") || "no categories"} ·
                conf {e.confidence ?? "—"}
              </div>
            </div>
          </div>
        {:else}
          <p style="color:var(--muted);">No entities in payload.</p>
        {/each}
      </div>

      <div class="card">
        <h3>Relationships ({relationships.length})</h3>
        {#each relationships as r, idx}
          <div class="rel" style={relKept[idx] ? "" : "opacity:0.45;"}>
            <input
              type="checkbox"
              form="selForm"
              name="relationships"
              value={idx}
              checked={selR[idx]}
              on:change={() => (selR = toggleIn(selR, idx))}
              disabled={done || p.status !== "pending"}
              title="include in selection"
            />
            <span>
              {nameOf(r.subject_slug)} <strong>{r.predicate}</strong> {nameOf(r.object_slug)}
              {#if !isKnownPred(r.predicate)}
                <span class="meta"> · invalid predicate, rejected on approve (not coerced)</span>
              {:else if selR[idx] && !relKept[idx]}
                <span class="meta"> · dropped: endpoint not selected</span>
              {/if}
              {#if (r.source_urls ?? r.source_ids ?? []).length > 0}
                <span class="meta"> · {(r.source_urls ?? r.source_ids ?? []).length} source(s) attached</span>
              {:else}
                <span class="meta"> · no sources attached</span>
              {/if}
            </span>
            <span class="pred">{r.confidence ?? "—"}</span>
          </div>
        {:else}
          <p style="color:var(--muted);">No relationships in payload.</p>
        {/each}
      </div>

      <div class="card">
        <h3>Claims ({claims.length})</h3>
        {#each claims as c, idx}
          <div class="rel" style={claimKept[idx] ? "align-items:flex-start;" : "align-items:flex-start; opacity:0.45;"}>
            <input
              type="checkbox"
              form="selForm"
              name="claims"
              value={idx}
              checked={selC[idx]}
              on:change={() => (selC = toggleIn(selC, idx))}
              disabled={done || p.status !== "pending"}
              title="include in selection"
              style="margin-top:4px;"
            />
            <div style="flex:1;">
              <div>
                {c.statement}
                {#if (payload.verification?.supportedClaims ?? []).includes(idx)}
                  <span class="verified">✓ supported</span>
                {/if}
              </div>
              {#if c.object_text}<div class="meta">→ literal: {c.object_text}</div>{/if}
              <div class="meta">
                {c.predicate ?? "ENABLES"} · conf {c.confidence ?? "—"}
                {#if c.predicate != null && !isKnownPred(c.predicate)}
                  · invalid predicate, rejected on approve (not coerced)
                {/if}
                {#if selC[idx] && !claimKept[idx]}
                  · dropped: endpoint not selected
                {/if}
                · {(c.source_urls ?? c.source_ids ?? []).length} source(s)
                {#if (c.source_urls ?? []).length > 0}
                  · <a style="color:var(--accent);" href={c.source_urls[0]} target="_blank" rel="noreferrer">source</a>
                {/if}
              </div>
            </div>
          </div>
        {:else}
          <p style="color:var(--muted);">No claims in payload.</p>
        {/each}
      </div>

      {#if sources.length > 0}
        <div class="card">
          <h3>Sources ({sources.length})</h3>
          {#each sources as s}
            <div class="rel">
              <span>{s.title || s.url}</span>
              <span class="meta">
                {#if s.type} · {String(s.type).replace(/_/g, " ")}{/if}
                {#if s.publisher} · {s.publisher}{/if}
                {#if s.reliability} · rel {Math.round(s.reliability * 100)}%{/if}
              </span>
              {#if s.url}
                <a class="meta" style="color:var(--accent);" href={s.url} target="_blank" rel="noreferrer">open</a>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</section>

<style>
  .btn {
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--text);
    padding: 8px 18px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 14px;
    font-weight: 600;
  }
  .btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .approve {
    border-color: var(--green);
    color: var(--green);
  }
  .reject {
    border-color: var(--risk);
    color: var(--risk);
  }
  .verified {
    color: var(--green);
    font-size: 12px;
  }
</style>
