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

async function dispatchWebhooks(type: EventType, payload: Record<string, unknown>) {
  try {
    const subs = await db.select().from(webhookSubscriptions);
    const matches = subs.filter((s) => s.eventTypes.includes(type));
    await Promise.all(
      matches.map(async (s) => {
        try {
          await fetch(s.url, {
            method: "POST",
            headers: { "content-type": "application/json", "x-aia-event": type },
            body: JSON.stringify({ type, payload, secret: s.secret }),
          });
        } catch (err) {
          console.error("webhook delivery failed", s.url, err);
        }
      }),
    );
  } catch (err) {
    console.error("dispatchWebhooks failed", err);
  }
}
