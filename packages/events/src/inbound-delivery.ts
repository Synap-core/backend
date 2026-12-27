/**
 * THE delivery of an inbound webhook (pipeline-health plan 12d8dab9 W1,
 * finding 66e1e526).
 *
 * The generic inbound door (api `routers/webhooks-inbound.ts`) stores each
 * authenticated delivery in `inbound_deliveries` BEFORE it answers 200, then
 * calls `dispatchInboundDelivery`; so does the n8n inbox door for each item
 * (apps/api `webhooks/n8n.ts`, rows with `source = 'n8n'`, 0500), whose
 * event is `inbox_item.received` (`n8nInboxItemSideEffect`). The `external_webhook.received` fan-out is
 * built FROM that row, never from the request, so the door's inline attempt
 * and the sweeper's retry send the same event. A fan-out that did not reach
 * the queue (pg-boss down, a reactor that threw, a process that died
 * mid-request) leaves the row owed with a backoff; `dispatchDueInboundDeliveries`
 * (the jobs sweeper) retries it. Same shape as the lifecycle transition outbox
 * (lifecycle-transition.ts); residual, stated the same way: a crash AFTER a
 * reactor's send and BEFORE the settle re-sends that reactor once, and the
 * automation matcher's fingerprint (the sender's delivery id) still fires a
 * rule once.
 *
 * The runs it starts carry the row id (`trigger.payload.inboundDeliveryId`,
 * the matcher's webhook branch), so which runs a delivery started, and how
 * they ended, is one read.
 */
import {
  claimInboundDelivery,
  db,
  listDueInboundDeliveries,
  pruneInboundDeliveries,
  settleInboundDelivery,
  type InboundArrival,
  type InboundDeliverySource,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { HOUR_MS } from "@synap-core/types/time";
import { fanOutSideEffects, type SideEffectPayload } from "./side-effects.js";

const logger = createLogger({ module: "inbound-delivery" });

/** Why a stored delivery fired nothing, when its subscription has no space. */
export const INBOUND_NO_WORKSPACE =
  "the inbound source has no space, so no automation can fire";

/** The n8n inbox door's rows (`source = 'n8n'`, 0500; apps/api webhooks/n8n.ts). */
export const N8N_INBOX_SOURCE = "n8n" satisfies InboundDeliverySource;

/**
 * The code-host events door's rows (`source = 'github-app'`; api
 * `routers/code-host-events.ts`): GitHub App deliveries the Control Plane
 * forwards. Their act is not an automation event: it is the handler that door
 * registers (`registerInboundSourceHandler`), run FROM the row like any
 * dispatch, so the door's inline attempt and the sweeper's retry do the same.
 */
export const CODE_HOST_EVENTS_SOURCE =
  "github-app" satisfies InboundDeliverySource;

/**
 * What a stored row of a door with its own act does. Throws = not done (left
 * owed, retried); a returned string = done, with why nothing was recorded (on
 * the row's `last_error`, never retried).
 */
export type InboundSourceHandler = (
  row: StoredInboundDelivery
) => Promise<string | void>;

const sourceHandlers = new Map<string, InboundSourceHandler>();

/**
 * Register the act of a door's stored rows (registered at boot in every
 * process role, as the side-effect reactors are, so the sweeper's process
 * holds it too). A second registration replaces the first.
 */
export function registerInboundSourceHandler(
  source: InboundDeliverySource,
  handler: InboundSourceHandler
): void {
  sourceHandlers.set(source, handler);
}

/**
 * What a SERVICE does with a delivery of an inbound source that belongs to it
 * (`webhook_subscriptions.service`, 0577), beside the automation fan-out: it
 * returns what the delivery became (`null` = the source belongs to no service,
 * nothing typed). The arrival is kept on the row. A throw, or a `failed`
 * arrival with `retry`, leaves the row owed (the fan-out is not repeated: its
 * reactors are in `delivered`); any other arrival is final.
 */
export type InboundSubscriptionAct = (
  row: StoredInboundDelivery
) => Promise<InboundArrival | null>;

let subscriptionAct: InboundSubscriptionAct | null = null;

/** Registered at boot in every process role, with the source handlers. */
export function registerInboundSubscriptionAct(
  act: InboundSubscriptionAct
): void {
  subscriptionAct = act;
}

/** The `delivered` key of a typed act that is done (never repeated on a retry). */
export const INBOUND_TYPED_ACT_KEY = "typed-act";

/**
 * What a failure says on a row or in a log. A failed query's own message lists
 * its parameters (the delivery's body among them), so only the database's
 * reason is kept.
 */
export function inboundFailureText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (!err.message.startsWith("Failed query")) return err.message;
  const cause = err.cause as { code?: string } | undefined;
  return `database query failed${cause?.code ? ` (${cause.code})` : ""}`;
}

/** Why a row of a door with its own act was left owed in this process. */
export function inboundSourceHandlerMissing(source: string): string {
  return `no handler for the ${source} door is registered in this process`;
}

/** The stored row, as the dispatcher reads it. */
export interface StoredInboundDelivery {
  id: string;
  /** NULL = a door with no inbound source, named by `source` (0500). */
  subscriptionId: string | null;
  source?: string | null;
  userId: string;
  workspaceId: string | null;
  deliveryId: string | null;
  event: string | null;
  payload: unknown;
  /** Claims so far, this one included: above 1, an earlier try did not end. */
  attempts?: number;
}

/**
 * The automation event a stored delivery is: `external_webhook.received`,
 * `data = { subscriptionId, payload, event?, deliveryId?, inboundDeliveryId }`
 * (the matcher's webhook branch reads it).
 */
export function inboundDeliverySideEffect(
  row: StoredInboundDelivery
): SideEffectPayload {
  return {
    subjectType: "external_webhook",
    action: "received",
    subjectId: row.subscriptionId ?? row.id,
    userId: row.userId,
    workspaceId: row.workspaceId,
    data: {
      subscriptionId: row.subscriptionId,
      payload: row.payload,
      ...(row.event ? { event: row.event } : {}),
      ...(row.deliveryId ? { deliveryId: row.deliveryId } : {}),
      inboundDeliveryId: row.id,
    },
  };
}

/**
 * The event an n8n inbox item is: `inbox_item.received`, the same event the
 * n8n door emitted inline before it stored its items (`data` = the item's
 * fields, `rawData` its `data`), now built FROM the stored row, so a retry
 * sends the same event. The subject is the row: stable across retries.
 */
export function n8nInboxItemSideEffect(
  row: StoredInboundDelivery
): SideEffectPayload {
  return {
    subjectType: "inbox_item",
    action: "received",
    subjectId: row.id,
    userId: row.userId,
    workspaceId: row.workspaceId,
    data: n8nInboxItemData(row),
  };
}

/** The item's fields, as the n8n door emitted them (`rawData` = its `data`). */
function n8nInboxItemData(row: StoredInboundDelivery): Record<string, unknown> {
  const item = (row.payload ?? {}) as Record<string, unknown>;
  return {
    provider: item.provider,
    account: item.account,
    externalId: item.externalId,
    type: item.type,
    title: item.title,
    preview: item.preview,
    timestamp: item.timestamp,
    deepLink: item.deepLink,
    rawData: item.data,
    inboundDeliveryId: row.id,
  };
}

/**
 * Deliver one stored delivery: claim, fan out (skipping reactors an earlier
 * attempt delivered), settle. Never throws; `false` = not delivered by this
 * call (held by another, already done, or left owed for the sweeper).
 */
export async function dispatchInboundDelivery(id: string): Promise<boolean> {
  try {
    const row = await claimInboundDelivery(db, id);
    if (!row) return false;
    // A door with its own act (no automation fan-out, no space needed).
    if (row.source && row.source !== N8N_INBOX_SOURCE) {
      const handler = sourceHandlers.get(row.source);
      let error: string | null = null;
      let note: string | null = null;
      if (!handler) error = inboundSourceHandlerMissing(row.source);
      else {
        try {
          note = (await handler(row)) || null;
        } catch (err) {
          error = inboundFailureText(err);
        }
      }
      await settleInboundDelivery(db, id, {
        delivered: row.delivered ?? [],
        complete: error === null,
        error: error ?? note,
      });
      if (error !== null) {
        logger.warn(
          { inboundDeliveryId: id, source: row.source, error },
          "inbound delivery not acted on — left owed for the sweeper"
        );
      }
      return error === null;
    }
    // A source that belongs to a service: its typed act, BEFORE the
    // space-less settle (a source with no space says so in its arrival).
    // Final arrivals are done once (`typed-act`); a throw or a retryable
    // failure leaves the row owed, and the fan-out below still runs.
    let arrival: InboundArrival | null | undefined;
    const actDone = (row.delivered ?? []).includes(INBOUND_TYPED_ACT_KEY);
    let actFailure: string | null = null;
    if (subscriptionAct && row.subscriptionId && !actDone) {
      try {
        arrival = await subscriptionAct(row);
        if (arrival?.kind === "failed" && arrival.retry) {
          actFailure = arrival.reason;
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        arrival = { kind: "failed", reason, retry: true };
        actFailure = reason;
      }
    }
    const actSettled =
      actDone || (arrival !== undefined && actFailure === null);
    if (!row.workspaceId) {
      await settleInboundDelivery(db, id, {
        delivered: row.delivered ?? [],
        complete: actFailure === null,
        error: actFailure ?? INBOUND_NO_WORKSPACE,
        ...(arrival !== undefined ? { arrival } : {}),
      });
      return actFailure === null;
    }
    const skip = new Set(row.delivered ?? []);
    const r =
      row.source === N8N_INBOX_SOURCE
        ? await fanOutSideEffects(n8nInboxItemSideEffect(row), skip)
        : await fanOutSideEffects(inboundDeliverySideEffect(row), skip);
    const delivered = [
      ...(row.delivered ?? []),
      ...r.delivered,
      ...(actSettled && !actDone ? [INBOUND_TYPED_ACT_KEY] : []),
    ];
    const failures = [
      ...(r.queueDown ? ["queue unavailable"] : []),
      ...r.failed,
      ...(actFailure ? [actFailure] : []),
    ];
    const complete = failures.length === 0;
    await settleInboundDelivery(db, id, {
      delivered,
      complete,
      error: complete ? null : failures.join(", "),
      ...(arrival !== undefined ? { arrival } : {}),
    });
    if (!complete) {
      logger.warn(
        { inboundDeliveryId: id, attempts: row.attempts, failures },
        "inbound delivery incomplete — left owed for the sweeper"
      );
    }
    return complete;
  } catch (err) {
    logger.warn(
      { error: inboundFailureText(err), inboundDeliveryId: id },
      "inbound dispatch failed"
    );
    return false;
  }
}

/** The last prune: no index serves it, so it reads the whole table. */
let prunedAt: number | null = null;

/**
 * The sweeper: deliver every owed delivery whose backoff has lapsed, and once
 * an hour (from the process's first pass) drop the rows past their retention.
 */
export async function dispatchDueInboundDeliveries(
  limit = 100
): Promise<{ due: number; delivered: number; pruned: number }> {
  const due = await listDueInboundDeliveries(db, limit);
  let delivered = 0;
  for (const id of due) {
    if (await dispatchInboundDelivery(id)) delivered++;
  }
  const now = Date.now();
  let pruned = 0;
  if (prunedAt === null || now - prunedAt >= HOUR_MS) {
    prunedAt = now;
    pruned = await pruneInboundDeliveries(db);
  }
  return { due: due.length, delivered, pruned };
}
