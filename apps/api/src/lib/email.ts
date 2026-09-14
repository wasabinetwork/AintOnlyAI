// Transactional email via Maileroo (§notifications):
// POST https://smtp.maileroo.com/api/v2/emails with the sending key.
// From: notifications@mail.aintonlyai.world. Triggers: purchase receipts,
// key delivery, quota alerts, nightly review digest. All sends are
// best-effort (logged, never blocking) and tagged per purpose.

const API = "https://smtp.maileroo.com/api/v2/emails";
const FROM = () => process.env.MAIL_FROM ?? "notifications@mail.aintonlyai.world";
const KEY = () => process.env.MAILEROO_SENDING_KEY ?? "";

export function emailEnabled(): boolean {
  return Boolean(KEY());
}

export interface EmailArgs {
  to: string;
  subject: string;
  html: string;
  text?: string;
  tags?: Record<string, string>;
}

export async function sendEmail(args: EmailArgs): Promise<{ ok: boolean; reference_id?: string; error?: string }> {
  if (!emailEnabled()) return { ok: false, error: "maileroo unconfigured" };
  try {
    const res = await fetch(API, {
      method: "POST",
      headers: { "content-type": "application/json", "X-API-Key": KEY() },
      body: JSON.stringify({
        from: { address: FROM(), display_name: "AintOnlyAI" },
        to: [{ address: args.to }],
        subject: args.subject.slice(0, 255),
        html: args.html,
        plain: args.text ?? "",
        tags: { app: "aintonlyai", ...(args.tags ?? {}) },
      }),
    });
    if (!res.ok) return { ok: false, error: `maileroo ${res.status}` };
    const d: any = await res.json().catch(() => ({}));
    return { ok: true, reference_id: d?.data?.reference_id };
  } catch (err) {
    return { ok: false, error: String(err).slice(0, 160) };
  }
}

export function receiptHtml(opts: { plan: string; amount: string; currency: string; keyHint?: string }): string {
  return `<h2>AintOnlyAI receipt</h2><p>Plan: <strong>${opts.plan}</strong><br/>Charged: <strong>${opts.amount} ${opts.currency}</strong>${opts.keyHint ? `<br/>API key: <code>${opts.keyHint}</code> (store it — shown once)` : ""}</p><p>Manage usage at https://aintonlyai.world/api-docs</p>`;
}

export function keyDeliveryHtml(opts: { key: string; tier: string; agentId: string }): string {
  return `<h2>Your AintOnlyAI API key</h2><p>Tier: <strong>${opts.tier}</strong> · Agent: <code>${opts.agentId}</code></p><p>Key (shown once): <code>${opts.key}</code></p><p>Store it now — it is never shown again. Docs: https://aintonlyai.world/api-docs</p>`;
}

export function quotaHtml(opts: { kind: string; limit: number; remaining: number; plan: string }): string {
  return `<h2>AintOnlyAI quota ${opts.kind}</h2><p>Plan <strong>${opts.plan}</strong>: ${opts.remaining}/${opts.limit} remaining this hour.</p><p>Upgrade: https://aintonlyai.world/pricing</p>`;
}

export function spendHtml(opts: { spend: number; cap: number; plan: string }): string {
  return `<h2>AintOnlyAI spend warning</h2><p>Plan <strong>${opts.plan}</strong>: $${opts.spend.toFixed(2)} of $${opts.cap} monthly LLM budget used (80%+). Requests stop at the cap — upgrade or wait for the monthly reset.</p><p>Upgrade: https://aintonlyai.world/pricing</p>`;
}
