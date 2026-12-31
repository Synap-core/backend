/**
 * Outbound webhooks — THE ONE DOOR.
 *
 * Every outbound webhook POST on the pod is sent here, by the
 * `webhook-delivery` pg-boss queue. Two producers feed it, and they differ only
 * in WHO decided the audience:
 *
 *   1. The domain-event reactor (`@synap/events` side-effects) enqueues the
 *      legacy FAN-OUT job `{ eventType, subjectId, userId, data, eventId? }`.
 *      Audience = that event's user: only their own subscriptions match (the
 *      rule this worker always had).
 *   2. `@synap/api`'s `dispatchWebhooksForEvent` (chat events, entity property
 *      updates) resolves the audience in the API — who may READ the subject,
 *      via the access layer jobs cannot import — then enqueues one DELIVER job
 *      per allowed subscription through {@link enqueueWebhookDeliveries}.
 *
 * Both end in {@link deliverWebhook}: one subscription, one frozen body, one
 * signature, one delivery log, pg-boss retries with backoff. A failed POST
 * THROWS so pg-boss retries it; the body (and its timestamp) is frozen at
 * enqueue, so every retry re-sends the same bytes under the same signature and
 * the same `X-Synap-Delivery-Id` — consumers dedupe on that id.
 *
 * WIRE FORMATS — two, kept byte-compatible on purpose. Existing subscribers of
 * each producer verify what they were always sent; one format winning would
 * break the other's signature check. Every request now also names its format in
 * `X-Synap-Webhook-Format`, so a consumer (or a later convergence) can tell them
 * apart without sniffing the body.
 *   - `chat.v1`  (producer 2): body `{ event, data, timestamp }`,
 *     `X-Synap-Event: <type>`, `X-Synap-Signature: sha256=<hmac-hex>`.
 *   - `event.v1` (producer 1): body `{ type, subjectId, userId, data, timestamp }`,
 *     `X-Synap-Event-Type`, `X-Synap-Event-Id: <subjectId>`,
 *     `X-Synap-Signature: <hmac-hex>` (no prefix), `User-Agent: Synap-Webhook/1.0`.
 *
 * MATCH RULE — one, {@link subscriptionWantsEvent}: an empty `eventTypes` list
 * means "all events" except the OPT-IN-ONLY types (`webhookOptIn`: the
 * person's questions and words, a Wait's internals), otherwise the type must
 * be listed. (The create APIs require ≥1 type, so the empty case is only
 * reachable on legacy rows.)
 * DIRECTION RULE — only an `outbound` row is a subscriber, read by BOTH
 * producers and again at send time: an `inbound` source (0362) is where an
 * outside service posts TO the pod; it has no url and lists no event types,
 * which the match rule above would read as "every event".
 * WORKSPACE RULE — one, {@link subscriptionCoversWorkspace}, applied by BOTH
 * producers: a workspace-bound subscription gets only that workspace's events.
 *
 * KEY RULE (S2 + D7) — a subscription created by an API key (`api_key_id`) is
 * delivered only while that key is LIVE ({@link liveApiKeyIds}: active, not
 * revoked, not expired — read from `api_keys` at delivery time, by BOTH
 * producers and again by {@link deliverWebhook} at send time), and only for an
 * event whose SUBJECT the key's GRANT can read. The grant read is the API's
 * access layer (`scopedDb` under the key's grant), which jobs cannot import:
 * the API registers it here ({@link registerKeyGrantAudience}); with none
 * registered a key-bound subscription receives nothing. A session-created
 * subscription (`api_key_id` null) keeps the owner + workspace rule.
 *
 * OWNER RULE — whatever made it, a subscription is delivered only while the
 * person it acts for holds access to the pod ({@link liveSubscriptions}),
 * asked by BOTH producers and again at send time, so a delivery already
 * queued or being retried is dropped too.
 */

import type PgBoss from "pg-boss";
import { createHmac } from "node:crypto";
import { deterministicUuidV5 } from "../utils/deterministic-uuid.js";
import {
  db,
  webhookSubscriptions,
  webhookDeliveries,
  apiKeys,
  eq,
  and,
  or,
  gt,
  inArray,
  isNull,
  drizzleSql,
  keyHoldsPodAccess,
  principalHoldsPodAccess,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { getBoss } from "@synap/events";
// The catalog subpath, not the door: the opt-in set is catalog data, so a
// test that stubs `@synap/events` (its boss) still gets the real match rule.
import { WEBHOOK_OPT_IN_ONLY_TYPES } from "@synap/events/event-types";
import { safePublicFetch } from "@synap/shared-utils";

const logger = createLogger({ module: "webhook-worker" });

export const WEBHOOK_DELIVERY_QUEUE = "webhook-delivery";

/** Per-request timeout for one POST. */
export const WEBHOOK_REQUEST_TIMEOUT_MS = 10_000;

/** Retries when a subscription does not set `retryConfig.maxRetries`. */
export const DEFAULT_WEBHOOK_MAX_RETRIES = 3;

export type WebhookFormat = "chat.v1" | "event.v1";

/** One subscription, one frozen body — the unit pg-boss retries. */
export interface WebhookDeliverJob {
  stage: "deliver";
  subscriptionId: string;
  eventType: string;
  format: WebhookFormat;
  /** Serialized body, frozen at enqueue so retries are byte-identical. */
  body: string;
  /** Stable across retries — `X-Synap-Delivery-Id`. */
  deliveryId: string;
  /** `event.v1` only — the subject id it always sent as `X-Synap-Event-Id`. */
  subjectId?: string;
  /**
   * The `events` row this delivery is about, when one exists. The delivery
   * log (`webhook_deliveries.event_id`) is an FK to `events.id`, so a row is
   * recorded only when this is set — never a subject id posing as an event id.
   */
  eventRowId?: string | null;
}

/** The domain-event reactor's job (audience: that event's user). */
export interface WebhookEventFanoutJob {
  stage?: undefined;
  eventType: string;
  /**
   * The subject's type (`SideEffectPayload.subjectType`). Optional: a job
   * queued before it was carried derives it from `eventType`
   * (`<subjectType>.<action>.completed`).
   */
  subjectType?: string;
  subjectId: string;
  userId: string;
  workspaceId?: string | null;
  data?: Record<string, unknown>;
  /** The `events` row id (`SideEffectPayload.eventId`), when one was recorded. */
  eventId?: string | null;
}

export type WebhookJob = WebhookDeliverJob | WebhookEventFanoutJob;

/**
 * THE match rule: the type is listed, or the list is empty (a catch-all,
 * legacy rows only) and the type is not OPT-IN ONLY: a type carrying what a
 * person was asked or said, or a Wait's internals
 * (`WEBHOOK_OPT_IN_ONLY_TYPES`, the catalog's `webhookOptIn`), reaches only a
 * subscription that names it.
 */
export function subscriptionWantsEvent(
  eventTypes: readonly string[] | null | undefined,
  eventType: string
): boolean {
  if (eventTypes && eventTypes.length > 0)
    return eventTypes.includes(eventType);
  return !WEBHOOK_OPT_IN_ONLY_TYPES.has(eventType);
}

/**
 * THE workspace rule: a subscription bound to a workspace (`workspace_id` set)
 * receives only events OF that workspace; an unbound one receives every
 * workspace's events (unchanged). An event with NO workspace (a pod-wide atom:
 * a person, a pod-wide note) reaches unbound subscriptions only — a bound one
 * asked for one space, and a pod-wide row is not in it. (Delivering by the
 * creating key's GRANT instead — persons included when the grant reads them —
 * is a pending decision, D7; until then a bound subscription never widens.)
 *
 * `undefined` workspace on the subscription is a legacy row read without the
 * column: treated as unbound, exactly as before this rule.
 */
export function subscriptionCoversWorkspace(
  subscriptionWorkspaceId: string | null | undefined,
  eventWorkspaceId: string | null | undefined
): boolean {
  if (!subscriptionWorkspaceId) return true;
  return subscriptionWorkspaceId === (eventWorkspaceId ?? null);
}

/**
 * THE key-liveness rule (S2): of these key ids, the ones whose `api_keys` row
 * is active, not revoked and not expired, and whose person holds access to the
 * pod — the same facts the auth door refuses a key on (`getApiKeyStatus`). A
 * missing row is not live.
 */
export async function liveApiKeyIds(
  keyIds: ReadonlyArray<string | null | undefined>
): Promise<Set<string>> {
  const ids = [...new Set(keyIds.filter((k): k is string => !!k))];
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({
      id: apiKeys.id,
      userId: apiKeys.userId,
      linkedUserId: apiKeys.linkedUserId,
      parentKeyId: apiKeys.parentKeyId,
    })
    .from(apiKeys)
    .where(
      and(
        inArray(apiKeys.id, ids),
        eq(apiKeys.isActive, true),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date()))
      )
    );
  const live = new Set<string>();
  for (const key of rows) {
    if (await keyHoldsPodAccess(key, db)) live.add(key.id);
  }
  return live;
}

/** A session-created subscription (no key) is always key-live. */
export function subscriptionKeyLive(
  apiKeyId: string | null | undefined,
  live: ReadonlySet<string>
): boolean {
  return !apiKeyId || live.has(apiKeyId);
}

/**
 * Of these, the ones to deliver to now: a key's while the key is live, any
 * other while the person it belongs to holds access to the pod.
 */
export async function liveSubscriptions<
  S extends { userId: string; apiKeyId?: string | null },
>(subscriptions: readonly S[]): Promise<S[]> {
  const liveKeys = await liveApiKeyIds(subscriptions.map((s) => s.apiKeyId));
  const holding = new Set<string>();
  const people = subscriptions.filter((s) => !s.apiKeyId).map((s) => s.userId);
  for (const id of new Set(people)) {
    if (await principalHoldsPodAccess(id, db)) holding.add(id);
  }
  return subscriptions.filter((s) =>
    s.apiKeyId ? liveKeys.has(s.apiKeyId) : holding.has(s.userId)
  );
}

/** What a key-bound subscription's grant is asked about (D7). */
export interface KeyGrantSubject {
  apiKeyId: string;
  /** The subscription's owner — the read floor the grant narrows. */
  ownerUserId: string;
  subjectType: string;
  subjectId: string;
}

/** Does the key's grant read this subject? Registered by `@synap/api`. */
export type KeyGrantAudience = (subject: KeyGrantSubject) => Promise<boolean>;

let keyGrantAudience: KeyGrantAudience | null = null;

/**
 * The API registers its grant read at load (`utils/webhook-delivery.ts`), the
 * same pattern as `registerGrantReadProvider`. `null` unregisters (tests).
 */
export function registerKeyGrantAudience(fn: KeyGrantAudience | null): void {
  keyGrantAudience = fn;
}

/**
 * The subset of key-bound `subscriptions` whose grant reads the subject. A
 * failed read (or no registered reader) drops that subscription only: a
 * failed read is not "everything".
 */
async function keyBoundReaders<
  S extends { id: string; apiKeyId?: string | null; userId: string },
>(
  subscriptions: readonly S[],
  subject: { subjectType: string; subjectId: string }
): Promise<Set<string>> {
  const allowed = new Set<string>();
  for (const sub of subscriptions) {
    if (!sub.apiKeyId) continue;
    if (!keyGrantAudience) {
      logger.warn(
        { subscriptionId: sub.id },
        "No key-grant audience registered — key-bound webhook not delivered"
      );
      continue;
    }
    try {
      const reads = await keyGrantAudience({
        apiKeyId: sub.apiKeyId,
        ownerUserId: sub.userId,
        ...subject,
      });
      if (reads) allowed.add(sub.id);
    } catch (err) {
      logger.warn(
        { err, subscriptionId: sub.id },
        "Key-grant audience read failed — webhook not delivered"
      );
    }
  }
  return allowed;
}

/** Serialize a body in its format. */
export function buildWebhookBody(
  format: "chat.v1",
  fields: { eventType: string; data: Record<string, unknown> }
): string;
export function buildWebhookBody(
  format: "event.v1",
  fields: {
    eventType: string;
    subjectId: string;
    userId: string;
    data?: Record<string, unknown>;
  }
): string;
export function buildWebhookBody(
  format: WebhookFormat,
  fields: {
    eventType: string;
    data?: Record<string, unknown>;
    subjectId?: string;
    userId?: string;
  }
): string {
  const timestamp = new Date().toISOString();
  if (format === "chat.v1") {
    return JSON.stringify({
      event: fields.eventType,
      data: fields.data,
      timestamp,
    });
  }
  return JSON.stringify({
    type: fields.eventType,
    subjectId: fields.subjectId,
    userId: fields.userId,
    data: fields.data,
    timestamp,
  });
}

/** Request headers for one delivery, in its format. */
export function webhookHeaders(
  job: Pick<
    WebhookDeliverJob,
    "format" | "eventType" | "body" | "deliveryId" | "subjectId"
  >,
  secret: string | null | undefined
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Synap-Webhook-Format": job.format,
    "X-Synap-Delivery-Id": job.deliveryId,
  };
  const sig = secret
    ? createHmac("sha256", secret).update(job.body).digest("hex")
    : null;
  if (job.format === "chat.v1") {
    headers["X-Synap-Event"] = job.eventType;
    if (sig) headers["X-Synap-Signature"] = `sha256=${sig}`;
  } else {
    headers["X-Synap-Event-Type"] = job.eventType;
    if (job.subjectId) headers["X-Synap-Event-Id"] = job.subjectId;
    headers["User-Agent"] = "Synap-Webhook/1.0";
    if (sig) headers["X-Synap-Signature"] = sig;
  }
  return headers;
}

type JobSender = Pick<PgBoss, "send">;

function maxRetriesOf(retryConfig: unknown): number {
  const n = (retryConfig as { maxRetries?: unknown } | null)?.maxRetries;
  return typeof n === "number" && Number.isInteger(n) && n >= 0
    ? n
    : DEFAULT_WEBHOOK_MAX_RETRIES;
}

/**
 * THE delivery id of one subscription's copy of one fan-out — derived, never
 * minted per attempt: a retried fan-out re-derives the SAME id for the same
 * subscription, so the subscriber sees one `X-Synap-Delivery-Id`.
 */
export function webhookDeliveryId(
  fanoutKey: string,
  subscriptionId: string
): string {
  return deterministicUuidV5(`webhook-delivery:${fanoutKey}:${subscriptionId}`);
}

/**
 * Enqueue one DELIVER job per subscription. The caller has already decided
 * the audience; this never widens it.
 *
 * `fanoutKey` names the fan-out ONCE (the fan-out job's own id, which a
 * pg-boss retry keeps). The deliver job's id IS the delivery id, so a retried
 * fan-out's re-send conflicts on the job's primary key (pg-boss inserts with
 * `ON CONFLICT DO NOTHING`) instead of queueing a duplicate; the same value is
 * the job's `singletonKey`. (On this `standard` queue a singletonKey alone
 * does not dedupe — pg-boss only indexes it for singleton/stately/short
 * policies or with `singletonSeconds` — the derived job id is what does.)
 */
export async function enqueueWebhookDeliveries(
  boss: JobSender,
  subscriptions: ReadonlyArray<{ id: string; retryConfig?: unknown }>,
  delivery: Omit<WebhookDeliverJob, "stage" | "subscriptionId" | "deliveryId">,
  fanoutKey: string
): Promise<void> {
  for (const sub of subscriptions) {
    const deliveryId = webhookDeliveryId(fanoutKey, sub.id);
    const job: WebhookDeliverJob = {
      stage: "deliver",
      subscriptionId: sub.id,
      deliveryId,
      ...delivery,
    };
    await boss.send(WEBHOOK_DELIVERY_QUEUE, job, {
      id: deliveryId,
      singletonKey: deliveryId,
      retryLimit: maxRetriesOf(sub.retryConfig),
      retryDelay: 10,
      retryBackoff: true,
    });
  }
}

/** Producer 1: a domain event reaches its own user's matching subscriptions. */
async function fanOutDomainEvent(
  boss: JobSender,
  job: WebhookEventFanoutJob,
  /** The fan-out job's own id — stable across its pg-boss retries. */
  fanoutKey: string
): Promise<void> {
  const { eventType, userId, subjectId, data, eventId, workspaceId } = job;
  const subs = await db
    .select({
      id: webhookSubscriptions.id,
      userId: webhookSubscriptions.userId,
      apiKeyId: webhookSubscriptions.apiKeyId,
      workspaceId: webhookSubscriptions.workspaceId,
      eventTypes: webhookSubscriptions.eventTypes,
      retryConfig: webhookSubscriptions.retryConfig,
    })
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.userId, userId),
        eq(webhookSubscriptions.active, true),
        eq(webhookSubscriptions.direction, "outbound")
      )
    );
  const wanted = subs.filter(
    (s) =>
      subscriptionWantsEvent(s.eventTypes, eventType) &&
      subscriptionCoversWorkspace(s.workspaceId, workspaceId)
  );
  // Key rule: a dead key's subscription is not delivered; a live one only
  // when its grant reads the subject.
  const live = await liveSubscriptions(wanted);
  const granted = await keyBoundReaders(live, {
    subjectType: job.subjectType ?? eventType.split(".")[0],
    subjectId,
  });
  const matching = live.filter((s) => !s.apiKeyId || granted.has(s.id));
  if (matching.length === 0) return;

  await enqueueWebhookDeliveries(
    boss,
    matching,
    {
      eventType,
      format: "event.v1",
      body: buildWebhookBody("event.v1", {
        eventType,
        subjectId,
        userId,
        data,
      }),
      subjectId,
      eventRowId: eventId ?? null,
    },
    fanoutKey
  );
}

/**
 * Send ONE delivery. Throws on a network error or a non-2xx response so
 * pg-boss retries it (with backoff, up to the subscription's maxRetries).
 */
export async function deliverWebhook(job: WebhookDeliverJob): Promise<void> {
  const [sub] = await db
    .select({
      id: webhookSubscriptions.id,
      userId: webhookSubscriptions.userId,
      url: webhookSubscriptions.url,
      secret: webhookSubscriptions.secret,
      active: webhookSubscriptions.active,
      direction: webhookSubscriptions.direction,
      apiKeyId: webhookSubscriptions.apiKeyId,
    })
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.id, job.subscriptionId))
    .limit(1);
  // Deleted or paused since enqueue: nothing to deliver, nothing to retry.
  // An inbound source is never a subscriber (DIRECTION RULE): no url. An
  // outbound row always has its plain secret (0562 CHECK); `!sub.secret` only
  // narrows the type.
  if (
    !sub ||
    !sub.active ||
    sub.direction === "inbound" ||
    !sub.url ||
    !sub.secret
  )
    return;
  // Its key revoked or expired, or its person out of the pod, since enqueue:
  // the same — never sent.
  if ((await liveSubscriptions([sub])).length === 0) return;

  let responseStatus = 0;
  let failure: string | null = null;
  try {
    // The subscriber named its own endpoint, port included (a self-hosted n8n
    // on :5678); the door still refuses any name that resolves inside.
    const response = await safePublicFetch(
      sub.url,
      {
        method: "POST",
        headers: webhookHeaders(job, sub.secret),
        body: job.body,
        signal: AbortSignal.timeout(WEBHOOK_REQUEST_TIMEOUT_MS),
      },
      0,
      { allowedPorts: "any" }
    );
    responseStatus = response.status;
    // Only the status is read: release the connection.
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) failure = `HTTP ${response.status}`;
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }

  const status = failure ? "failed" : "success";
  if (job.eventRowId) {
    try {
      const [prior] = await db
        .select({ n: drizzleSql<number>`count(*)::int` })
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.subscriptionId, sub.id),
            eq(webhookDeliveries.eventId, job.eventRowId)
          )
        );
      await db.insert(webhookDeliveries).values({
        subscriptionId: sub.id,
        eventId: job.eventRowId,
        status,
        responseStatus: responseStatus || null,
        attempt: (prior?.n ?? 0) + 1,
        deliveredAt: failure ? null : new Date(),
      });
    } catch (err) {
      // The log is observability; a failed log write must not re-send a
      // delivery that already succeeded.
      logger.warn(
        { err, subscriptionId: sub.id },
        "Webhook delivery log write failed"
      );
    }
  }

  if (failure) {
    logger.warn(
      { subscriptionId: sub.id, deliveryId: job.deliveryId, failure },
      "Webhook delivery failed — pg-boss will retry"
    );
    throw new Error(
      `Webhook delivery ${job.deliveryId} to subscription ${sub.id} failed: ${failure}`
    );
  }

  await db
    .update(webhookSubscriptions)
    .set({ lastTriggeredAt: new Date() })
    .where(eq(webhookSubscriptions.id, sub.id));
}

/** pg-boss handler for the `webhook-delivery` queue. */
export async function handleWebhookDelivery(
  job: PgBoss.Job<WebhookJob>,
  boss?: JobSender
): Promise<void> {
  if (job.data.stage === "deliver") {
    await deliverWebhook(job.data);
    return;
  }
  await fanOutDomainEvent(boss ?? getBoss(), job.data, job.id);
}
