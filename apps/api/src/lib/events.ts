import { createHmac } from "crypto";
import { db } from "../db";
import { events, webhookSubscriptions } from "../db/schema";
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

async function deliver(url: string, type: EventType, payload: Record<string, unknown>, secret: string) {
  // 3 attempts with backoff; failures are logged, never thrown. Body is
  // HMAC-signed with the subscriber secret (X-Webhook-Signature, sha256).
  const body = JSON.stringify({ type, payload });
  const signature = secret
    ? createHmac("sha256", secret).update(body).digest("hex")
    : "";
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
      if (res.ok) return;
      console.error("webhook delivery bad status", url, res.status);
    } catch (err) {
      console.error("webhook delivery failed", url, err);
    }
    if (attempt < 2) await sleep(1000 * (attempt + 1));
  }
}

async function dispatchWebhooks(type: EventType, payload: Record<string, unknown>) {
  try {
    const subs = await db.select().from(webhookSubscriptions);
    const matches = subs.filter((s) => s.eventTypes.includes(type));
    await Promise.all(matches.map((s) => deliver(s.url, type, payload, s.secret)));
  } catch (err) {
    console.error("dispatchWebhooks failed", err);
  }
}
