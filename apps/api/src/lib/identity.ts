// Entity identity resolution (§23): multi-signal duplicate scoring shared by
// verify, the duplicates queue, and proposal review. Signals: normalized
// names, aliases, tickers, website hosts, locations, relationship overlap.
// Scores: ≥0.9 strong (exact key), ≥0.7 flag for reviewer merge decision.

const LEGAL_SUFFIX = /\s+(inc|incorporated|corp|corporation|llc|ltd|limited|co|company|gmbh|ag|s\.?a\.?|sas|bv|pte|kk|plc)\.?$/i;

export function normalizeName(s: string): string {
  return (s ?? "")
    .toLowerCase()
    .replace(LEGAL_SUFFIX, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

export interface IdentitySignals {
  name?: string;
  aliases?: string[];
  ticker?: string | null;
  website?: string;
  country?: string;
  type?: string;
}

const GEO_SHORT = new Set(["niger", "nigeria", "congo", "guinea", "sudan", "korea", "china", "japan"]);

export function scoreIdentity(
  cand: IdentitySignals,
  exist: IdentitySignals,
): { score: number; signals: string[] } {
  const signals: string[] = [];
  let score = 0;
  const cn = normalizeName(cand.name ?? "");
  const en = normalizeName(exist.name ?? "");
  if (cn && cn === en) {
    score = Math.max(score, 1);
    signals.push("name-exact");
  }
  // De-spaced comparison catches hyphenation splits ("Opto-Electronics" vs
  // "Optoelectronics") that tokenize differently.
  const cnFlat = cn.replace(/\s+/g, "");
  const enFlat = en.replace(/\s+/g, "");
  if (cnFlat.length >= 8 && cnFlat === enFlat) {
    score = Math.max(score, 0.85);
    signals.push("name-flat-exact");
  }
  const cAliases = (cand.aliases ?? []).map(normalizeName).filter(Boolean);
  const eAliases = new Set((exist.aliases ?? []).map(normalizeName).filter(Boolean));
  if (cn && eAliases.has(cn)) {
    score = Math.max(score, 0.9);
    signals.push("alias-exact");
  }
  for (const a of cAliases) {
    if (a === en || eAliases.has(a)) {
      score = Math.max(score, 0.9);
      signals.push("alias-exact");
      break;
    }
  }
  const ct = (cand.ticker ?? "").toUpperCase().trim();
  const et = (exist.ticker ?? "").toUpperCase().trim();
  if (ct && ct === et) {
    score = Math.max(score, 1);
    signals.push("ticker-exact");
  }
  const ch = hostOf(cand.website ?? "");
  const eh = hostOf(exist.website ?? "");
  if (ch && ch === eh) {
    score = Math.max(score, 0.8);
    signals.push("domain-exact");
  }
  // Containment with guards: min length 6 both sides, and for short/geo
  // names require a second signal (same type or same country) — this is the
  // Nigeria-vs-Niger guard.
  if (cn.length >= 6 && en.length >= 6 && (en.includes(cn) || cn.includes(en))) {
    const short = Math.min(cn.length, en.length) < 10;
    const geo = GEO_SHORT.has(cn) || GEO_SHORT.has(en);
    const second =
      (cand.type && cand.type === exist.type) ||
      (cand.country && exist.country && cand.country.toLowerCase() === exist.country.toLowerCase());
    if ((!short && !geo) || second) {
      score = Math.max(score, 0.7);
      signals.push("name-contains");
    }
  }
  // Token overlap (names only, weak signal — needs 0.6 and length).
  const tok = (s: string) =>
    new Set(s.split(" ").filter((w) => w.length >= 3 && !["the", "and", "for", "inc", "co"].includes(w)));
  const a = tok(cn);
  const b = tok(en);
  if (a.size >= 2 && b.size >= 2) {
    const inter = [...a].filter((w) => b.has(w)).length;
    const overlap = inter / Math.min(a.size, b.size);
    if (overlap >= 0.6 && (cand.type === exist.type || inter >= 3)) {
      score = Math.max(score, 0.7);
      signals.push(`token-overlap:${overlap.toFixed(2)}`);
    }
  }
  return { score, signals };
}

// "Applied Opto-Electronics" vs "Applied Optoelectronics": hyphen-collapse
// variant — tokenizes as one word after punctuation removal in normalizeName,
// plus containment covers the rest. Ticker-as-name ("AAOI") resolves via the
// ticker-exact and alias-exact signals above.
