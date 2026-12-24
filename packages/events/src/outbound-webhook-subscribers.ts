/**
 * Does the pod have ANY active outbound webhook subscription? (finding 00156f49)
 *
 * The domain-event reactor enqueued a `webhook-delivery` fan-out job for every
 * mutation: 24,359 a day on a pod whose subscriptions were all inbound, each
 * job then reading `webhook_subscriptions` to find nobody. The reactor now asks
 * this first and enqueues nothing when no outbound subscription is active.
 *
 * The answer is cached per process for {@link SUBSCRIBER_CACHE_TTL_MS}, so a
 * mutation costs no extra read and the table is read at most once per TTL per
 * process. A subscription is invalidated by time only: one saved now receives
 * the events from at most that long after it was saved, in every process of a
 * split pod alike. A stale "yes" costs only a job the worker drops, as before;
 * the worker keeps the exact per-user, per-workspace and per-key rules
 * (`packages/jobs/src/workers/webhook-worker.ts`).
 *
 * A FAILED read is not "no subscriber": the job is enqueued and the worker
 * decides, as before this check existed.
 */
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "outbound-webhook-subscribers" });

export const SUBSCRIBER_CACHE_TTL_MS = 10_000;

export type SubscriberExistsRead = () => Promise<boolean>;

/** A TTL cache over one boolean read, sharing a read already in flight. */
export function createSubscriberCache(
  read: SubscriberExistsRead,
  ttlMs: number = SUBSCRIBER_CACHE_TTL_MS,
  now: () => number = Date.now
): () => Promise<boolean> {
  let cached: { value: boolean; until: number } | null = null;
  let inflight: Promise<boolean> | null = null;

  return async () => {
    if (cached && now() < cached.until) return cached.value;
    inflight ??= read()
      .then((value) => {
        cached = { value, until: now() + ttlMs };
        return value;
      })
      .finally(() => {
        inflight = null;
      });
    try {
      return await inflight;
    } catch (err) {
      logger.warn(
        { err },
        "Outbound webhook subscriber check failed; enqueueing the delivery job"
      );
      return true;
    }
  };
}

/** One EXISTS over `webhook_subscriptions`, the worker's own outbound filter. */
async function readAnyActiveOutbound(): Promise<boolean> {
  // Imported on first use: the reactor module loads in processes and tests
  // that never touch the database client.
  const { db, webhookSubscriptions, and, eq } = await import("@synap/database");
  const rows = await db
    .select({ id: webhookSubscriptions.id })
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.active, true),
        eq(webhookSubscriptions.direction, "outbound")
      )
    )
    .limit(1);
  return rows.length > 0;
}

/** True when at least one outbound subscription is active (cached). */
export const hasOutboundWebhookSubscriber = createSubscriberCache(
  readAnyActiveOutbound
);
