import { createHmac } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { events, webhookSubscriptions, webhookDeliveries } from "../db/schema";
import type { EventType } from "@aintonlyai/shared";

// Fire-and-forget event emission. Persists an event row and dispatches to any
// matching webhook subscribers. Failures in webhook delivery are swallowed so
// they never block the main request.
export async function emitEvent(
  type: EventType,
  entityId: string | null,
  payload: Record<string, unknown> = {},
): Promise<void> {
  try {
    await db.insert(events).values({ type, entityId, payload });
  } catch (err) {
    console.error("emitEvent insert failed", err);
  }
  void dispatchWebhooks(type, payload);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function deliver(
  subId: string,
  url: string,
  type: EventType,
  payload: Record<string, unknown>,
  secret: string,
): Promise<void> {
  // 3 attempts with backoff; every outcome persisted to the delivery log
  // (§33 outbox tail — failed rows are the DLQ, replayable via API).
  // Body is HMAC-signed with the subscriber secret (X-Webhook-Signature).
  const body = JSON.stringify({ type, payload });
  const signature = secret
    ? createHmac("sha256", secret).update(body).digest("hex")
    : "";
  const [log] = await db
    .insert(webhookDeliveries)
    .values({ subscriptionId: subId, eventType: type, payload: { body: payload }, status: "pending", attempts: 0 })
    .returning({ id: webhookDeliveries.id })
    .catch(() => [null] as any[]);
  let lastError: string | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-aia-event": type,
          "x-webhook-signature": signature,
        },
        body,
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        if (log) {
          await db
            .update(webhookDeliveries)
            .set({ status: "delivered", attempts: attempt + 1 })
            .where(eq(webhookDeliveries.id, log.id));
        }
        return;
      }
      lastError = `bad status ${res.status}`;
    } catch (err) {
      lastError = String(err).slice(0, 200);
    }
    if (attempt < 2) await sleep(1000 * (attempt + 1));
  }
  console.error("webhook delivery failed", url, lastError);
  if (log) {
    await db
      .update(webhookDeliveries)
      .set({ status: "failed", attempts: 3, lastError })
      .where(eq(webhookDeliveries.id, log.id));
  }
}

async function dispatchWebhooks(type: EventType, payload: Record<string, unknown>) {
  try {
    const subs = await db.select().from(webhookSubscriptions);
    const matches = subs.filter((s) => s.eventTypes.includes(type));
    await Promise.all(matches.map((s) => deliver(s.id, s.url, type, payload, s.secret)));
  } catch (err) {
    console.error("dispatchWebhooks failed", err);
  }
}

// Replay a failed delivery (admin): re-fires the stored payload once.
export async function replayDelivery(id: string): Promise<{ ok: boolean; detail: string }> {
  const [log] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, id)).limit(1);
  if (!log) return { ok: false, detail: "delivery not found" };
  const [sub] = await db
    .select()
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.id, log.subscriptionId ?? ""))
    .limit(1);
  if (!sub) return { ok: false, detail: "subscription gone" };
  const stored = (log.payload ?? {}) as any;
  await deliver(sub.id, sub.url, log.eventType as EventType, stored.body ?? stored, sub.secret);
  return { ok: true, detail: "re-fired" };
}
