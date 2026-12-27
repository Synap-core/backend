/**
 * Side-Effect Emitter
 *
 * Enqueues async side-effect jobs (search indexing, notifications, etc.)
 * after successful synchronous CRUD operations.
 *
 * The individual reactions live in the reactor registry (reactors.ts). Each is
 * registered once at module load; `emitSideEffects` iterates them in
 * registration order. Adding a new reaction = `registerReactor(...)`, never an
 * edit to the emit loop below.
 */

import type PgBoss from "pg-boss";
import { getBoss } from "./boss.js";
import { deterministicUuidV5 } from "./deterministic-uuid.js";
import { createLogger, config } from "@synap-core/core";
import { registerReactor, getReactors } from "./reactors.js";
import { automationTriggerMatchReactor } from "./automation-trigger-match-reactor.js";
import { hasOutboundWebhookSubscriber } from "./outbound-webhook-subscribers.js";
import {
  INTERACTION_RELATION_TYPES,
  OUTREACH_INTERACTION_MOVES,
  OUTREACH_TOUCH_KIND,
} from "@synap/database/interaction-kinds";
import type { Reactor } from "./reactors.js";
import type {
  AutomationChainCause,
  TransitionCause,
} from "@synap-core/types/lifecycle";

const logger = createLogger({ module: "side-effects" });

export interface SideEffectPayload {
  subjectType: string;
  action: string;
  subjectId: string;
  userId: string;
  /** Pass null for workspace-less (hydration / pod-wide) operations. */
  workspaceId?: string | null;
  data?: Record<string, unknown>;
  /**
   * The chain this emit belongs to, as THE cause record (reactions plan R2):
   * the automation run or the reaction whose write it is. The matcher counts
   * its depth and its self-cycle list, the same chain the reactions engine
   * counts. Absent: nothing caused it.
   */
  cause?: TransitionCause;
  /**
   * The older form of `cause`. Nothing writes it since R2 (every door emits
   * `cause`); still READ through `chainCauseOf` for one release, and removed
   * with the other readers of the older form.
   */
  automationContext?: AutomationChainCause;
  /**
   * Focus session that produced this event. When set, the automation-trigger
   * matcher resolves the session's playbook and ALSO selects automations linked
   * to that playbook, so playbook-scoped automations fire for entities produced
   * by their session. Threaded from the materialize chokepoint.
   */
  sessionId?: string | null;
  /**
   * THE `events` ROW this emit is about — the immutable audit record's id, not
   * anything reconstructed. Set by `recordDomainMutation` from the `EventRecord`
   * that `auditLog` has already returned by the time the fan-out runs, so it
   * costs no extra query.
   *
   * Forwarded by the `automation-trigger-match` reactor and stamped onto every
   * run the event opens (`automation_runs.trigger_event_id`, 0256), which is
   * what lets a spawned session be walked back to the FACT that caused it
   * rather than to a rebuilt JSONB envelope.
   *
   * Nullable: a bare `emitSideEffects` that fires WITHOUT a matching log row
   * (a facet change's parent-entity refresh, document re-indexing) genuinely
   * has no event to name, and so does a failed best-effort append. NULL means
   * "no event is claimed", never "the event was lost".
   *
   * ⚠️ A TOP-LEVEL field, and it must NEVER be moved into `data`.
   * `resolveAutomationEventFingerprintId` reads `data.eventId` FIRST, so a
   * per-event unique id there would give every event a unique fingerprint and
   * silently disable the exactly-once claim that the `stableJsonHash`
   * fallback provides — turning a dedupe guarantee off as a side effect of
   * adding provenance. Pinned by
   * `automation-trigger-matcher.fingerprint-provenance.test.ts`.
   */
  eventId?: string | null;
  /**
   * `eventId` names a DURABLE event (an `event_outbox` row, `oweEvent`,
   * durable-events plan E2): the FACT's id, shared by every emit of that fact
   * (the door's older emit and the owed delivery carry the same one). The
   * automation matcher then fingerprints the event by `eventId` itself, so a
   * rule fires once per fact whichever emit arrives first. Unset = `eventId`
   * is provenance only (one log row's id) and never feeds the fingerprint.
   */
  durable?: boolean;
  /**
   * Set ONLY by the event outbox's own delivery of an owed fact
   * (`owedSideEffect`, owed-events.ts): the delivery the fact was owed with.
   * A door's older fire-and-forget emit (`recordDomainMutation`) never sets
   * it, though it carries `durable` and the same `eventId`. A reactor that
   * must hear a fact only through its durable delivery (reactions, R4)
   * requires `"full"`: a `"shadow"` fact's only path to it is the older
   * emit, which a crash between the commit and the emit loses. A `"signal"`
   * fact (a projection signal, merged per minute: W-b) fans out too, but is
   * not a rule's trigger (signal triggers come with the time plan). A `"log"`
   * fact never fans out, so it never carries this.
   */
  owedDelivery?: "full" | "shadow" | "signal" | "log";
  /**
   * WHERE this mutation came from, when that changes who should react to it.
   * `"sync"` = a bulk mirror of an external source (a connection sync run, or the
   * approval of its grouped import proposal). Absent = an ordinary write.
   *
   * A 200-contact first sync must not fan out 200 of anything. Consumers:
   *   - the automation-trigger matcher skips event automations unless the
   *     automation opted in (`triggerConfig.includeSyncOrigin === true`);
   *   - outbound webhook delivery and cross-thread notifications skip it
   *     (`SKIPS_SYNC_ORIGIN`). A webhook subscription has no opt-in field.
   * Search index and embedding ignore it, so mirrored records stay searchable.
   * Pinned by `__tests__/side-effects.sync-origin.test.ts`.
   *
   * `"merge"` = a role MOVED onto the surviving entity of a merge (the facet
   * door's attach, `entity-merge-service.ts`). Not a new role: event
   * automations skip it unless opted in (`triggerConfig.includeMergeOrigin`);
   * webhooks and notifications still deliver it — something did arrive.
   *
   * TOP-LEVEL, never `data.origin`: `data` is the automation-visible payload and
   * feeds the event fingerprint.
   */
  origin?: "sync" | "merge";
  /**
   * The SUBJECT is pod-wide although the event names a workspace: a shared
   * role (a facet with no workspace, e.g. `client`) attached from inside a
   * space. `workspaceId` is then only the lens it was written from, not where
   * the subject lives. The automation matcher matches such an event in that
   * lens AND across the actor's accessible spaces, each match running in its
   * own space — so a client attached from the CRM also starts the Operations
   * process that declares the client role. Set by the facet attach
   * announcement (`registerFacetAttachEmitter`, @synap/api) only.
   *
   * TOP-LEVEL, never in `data` (`data` feeds the event fingerprint).
   */
  podWideSubject?: boolean;
  /**
   * Set ONLY by the owed delivery of an OBSERVATION (`owedSideEffect`,
   * owed-events.ts): its own type (`dev.pr_merged`), which the grammar
   * `<subjectType>.<action>.completed` cannot spell. An observation reaches
   * ONLY the reactors that opt in (`Reactor.observations`): it is what a key
   * reported, so search, webhooks and the generic trigger hop (which would
   * name the person as its producer) never hear it (plan c9b5b7ac D5a).
   */
  observationType?: string;
  /** With `observationType`: what its row recorded about its producer (`OwedEventPayload`). */
  observationContext?: {
    agentUserId: string | null;
    triggerProducerUserId: string | null;
    grant: { scopes: unknown[]; clientId: string | null } | null;
    waitRef: string | null;
    /** `system` > `keyed` > `asserted`; absent on a fact owed before 0555. */
    trust?: string;
    /** The fact's key, when it has one: the trigger hop's fingerprint. */
    factKey?: string;
    /**
     * When the fact says it happened (its row's time: the producer's
     * `occurredAt`, else when it was owed). What a recording of the same fact
     * needs to land on the same key (`accept-unverified-fact.ts`).
     */
    occurredAt?: string;
  };
}

// Re-export the reactor registry surface so future reactions can register
// without importing emitSideEffects' internals.
export { registerReactor, getReactors };
export type { Reactor, ReactorDeps, ReactorPayload } from "./reactors.js";

// ============================================================================
// Built-in reactors — registered at module load, in their original order.
// Each owns the EXACT guard + boss.send it had inline in emitSideEffects.
// ============================================================================

// 1. Search indexing (Typesense)

/**
 * The search collection a subject is indexed in. The collection is `channels`
 * (packages/search/src/collections): the old name `chat_threads` matched no
 * indexer, so a channel reached the index only on a full reindex (finding
 * f038f9b1).
 */
const SEARCH_COLLECTION_BY_SUBJECT: Record<string, string> = {
  entity: "entities",
  document: "documents",
  view: "views",
  chatThread: "channels",
  channel: "channels",
  agent: "agents",
  channel_message: "messages",
};

/**
 * Enqueue the ONE per-row `search-index` job for a subject (the reactor below
 * and the channel repository's write hook both send it, so there is a single
 * job shape). `false`: the subject is not indexed.
 */
export async function enqueueSearchIndex(
  boss: Pick<PgBoss, "send">,
  p: { subjectType: string; action: string; subjectId: string }
): Promise<boolean> {
  const collection = SEARCH_COLLECTION_BY_SUBJECT[p.subjectType];
  if (!collection) return false;
  await boss.send("search-index", {
    collection,
    operation: p.action === "delete" ? "delete" : "upsert",
    documentId: p.subjectId,
    timestamp: Date.now(),
  });
  return true;
}

const searchIndexReactor: Reactor = {
  id: "search-index",
  async handler(payload, { boss }) {
    await enqueueSearchIndex(boss, payload);
  },
};

// 2. Entity embedding (for entity create/update)
// Skip on shared pods where vector search is disabled
const entityEmbeddingReactor: Reactor = {
  id: "entity-embedding",
  match: (payload) =>
    config.server.vectorSearchEnabled &&
    payload.subjectType === "entity" &&
    (payload.action === "create" || payload.action === "update"),
  async handler(payload, { boss }) {
    await boss.send(
      "entity-embedding",
      {
        entityId: payload.subjectId,
        userId: payload.userId,
        workspaceId: payload.workspaceId,
      },
      // Debounce per entity: mirrors the direct entities.update path's
      // singleton throttle so burst writers (e.g. bulk facet attach) can't
      // enqueue N embedding-model calls for the same row.
      {
        singletonKey: `entity-embedding:${payload.subjectId}`,
        singletonSeconds: 30,
      }
    );
  },
};

/** Reactors that do not react to a sync-origin (bulk mirror) write. */
export const SKIPS_SYNC_ORIGIN = [
  "webhook-delivery",
  "cross-thread-notify",
] as const;

// 3. Webhook delivery (every emit except a sync-origin write), only while the
// pod has an active outbound subscription (finding 00156f49: 24k jobs a day
// for none). The worker still applies the exact audience rules.
const webhookDeliveryReactor: Reactor = {
  id: "webhook-delivery",
  match: (payload) => payload.origin !== "sync",
  async handler(payload, { boss }) {
    if (!(await hasOutboundWebhookSubscriber())) return;
    await boss.send("webhook-delivery", {
      eventType: `${payload.subjectType}.${payload.action}.completed`,
      // The subject's table for a key-bound subscription's grant read (D7).
      subjectType: payload.subjectType,
      subjectId: payload.subjectId,
      userId: payload.userId,
      workspaceId: payload.workspaceId,
      data: payload.data,
      // The `events` row, so the webhook delivery log can reference it
      // (webhook_deliveries.event_id is an FK to events.id — never a subject id).
      eventId: payload.eventId ?? null,
    });
  },
};

// 4. Cross-thread notifications (for entity/document updates, not sync writes)
const crossThreadNotifyReactor: Reactor = {
  id: "cross-thread-notify",
  match: (payload) =>
    (payload.subjectType === "entity" || payload.subjectType === "document") &&
    payload.action === "update" &&
    payload.origin !== "sync",
  async handler(payload, { boss }) {
    await boss.send("cross-thread-notify", {
      subjectType: payload.subjectType,
      subjectId: payload.subjectId,
      userId: payload.userId,
      workspaceId: payload.workspaceId,
    });
  },
};

// 5. Automation trigger matching — THE trigger hop (load-bearing, byte-identical).
// Its own file (`automation-trigger-match-reactor.ts`, reactions plan R0);
// registered HERE, in its place in the order below.

// 6. Hydration summary — proactive welcome message after import review.
// Fired from capture.executeWithSchema once the import pipeline completes.
// The worker resolves the personal channel + inserts a single AI greeting
// summarizing what was just imported. Fire-and-forget, no retries.
const hydrationSummaryReactor: Reactor = {
  id: "hydration-summary",
  match: (payload) =>
    payload.subjectType === "hydration" && payload.action === "imported",
  async handler(payload, { boss }) {
    await boss.send(
      "hydration-summary-post",
      {
        userId: payload.userId,
        workspaceId: payload.workspaceId ?? null,
        data: payload.data ?? {},
      },
      {
        // Delay so the user sees /home render before the message pops.
        startAfter: new Date(Date.now() + 6_000),
        // Welcome message is best-effort — do not retry on failure.
        retryLimit: 0,
      }
    );
  },
};

// 7. Session recap — event-mode recap trigger. When a focus session advances to
// its `post` stage (in event mode: the bound event's endDate crossed and
// run-event-end flipped the session), enqueue the recap worker. This is the ONE
// decoupled seam: EVERY path that flips a session to `post` (cron, bridge,
// manual) flows through a `focus_session.stage_changed` emit and lands here.
// Fires pod-wide (no workspace required — sessions may be project-scoped).
const sessionRecapReactor: Reactor = {
  id: "session-recap-trigger",
  match: (payload) =>
    payload.subjectType === "focus_session" &&
    payload.action === "stage_changed" &&
    payload.data?.toStage === "post",
  async handler(payload, { boss }) {
    const sessionId =
      (payload.data?.sessionId as string | undefined) ?? payload.subjectId;
    await boss.send("session-recap", {
      sessionId,
      userId: payload.userId,
      workspaceId: payload.workspaceId ?? null,
    });
  },
};

// 8. Connection sync approval — approving a connection's
// first `import.graph` with "keep syncing" on mints the connection's `auto`
// governance rule. Hangs off the proposal's TRANSITION into `approved` (the
// proposal door owes one per move, a pod-wide proposal's too), so no approval
// door needs to know about sync, and a re-stamp owes nothing. The old
// `proposal.approved` event the review door still sends is for rules and
// webhooks; this reactor does not read it, so an approval reaches it once.
// The payload carries no proposal type, so every approval enqueues; the
// worker loads the row and no-ops for anything that is not a connection sync.
// Idempotent (`ensureConnectionAutoRule`), so a redelivered job cannot mint a
// second rule. One job per approval: the key names it, and on this
// standard-policy queue only `singletonSeconds` makes a key unique (pg-boss
// 10.4.2 `job_i4`); an hour, as the other fact-keyed sends.
/** One `connection-sync-approval` job per approval per hour. */
const CONNECTION_SYNC_APPROVAL_DEDUP_SECONDS = 3600;

const connectionSyncApprovalReactor: Reactor = {
  id: "connection-sync-approval",
  match: (payload) =>
    payload.subjectType === "proposal" &&
    payload.action === "transition" &&
    payload.data?.to === "approved",
  async handler(payload, { boss }) {
    await boss.send(
      "connection-sync-approval",
      { proposalId: payload.subjectId, userId: payload.userId },
      {
        singletonKey: `connection-sync-approval:${payload.subjectId}`,
        singletonSeconds: CONNECTION_SYNC_APPROVAL_DEDUP_SECONDS,
      }
    );
  },
};

// 9. Document passages (recall plan A-W2): a document's create or update
// rebuilds its recall passages, once the burst of saves is over. Skipped
// where vector search is off, like the entity embedding.
const documentPassagesReactor: Reactor = {
  id: "document-passages",
  match: (payload) =>
    config.server.vectorSearchEnabled &&
    payload.subjectType === "document" &&
    (payload.action === "create" || payload.action === "update"),
  async handler(payload, { boss }) {
    await enqueueDocumentPassages({ documentId: payload.subjectId }, boss);
  },
};

/**
 * THE one enqueue for the `document-passages` job — used by the reactor above,
 * the revision sweep and the backfill script (`@synap/jobs`). A TRAILING
 * debounce per document: the job runs after the window, so the last edit of a
 * burst is the one read (a bare `singletonSeconds` would run the first and
 * drop the rest). `reembed` = embed every passage again (a planned model
 * change), never set by an edit.
 */
export async function enqueueDocumentPassages(
  input: { documentId: string; reembed?: boolean },
  boss: Pick<ReturnType<typeof getBoss>, "send"> = getBoss()
): Promise<void> {
  await boss.send("document-passages", input, {
    singletonKey: `document-passages:${input.documentId}`,
    singletonSeconds: 60,
    startAfter: 60,
  });
}

/**
 * THE one enqueue for the `page-preview` job (the small picture of an html
 * page version; the trigger is `api/services/pages/page-preview-trigger.ts`).
 * Trailing debounce per document: `startAfter` >= the singleton window, so
 * every send the window drops happened before the job reads the body.
 */
export async function enqueuePagePreview(
  input: { documentId: string },
  boss: Pick<ReturnType<typeof getBoss>, "send"> = getBoss()
): Promise<void> {
  await boss.send("page-preview", input, {
    singletonKey: `page-preview:${input.documentId}`,
    singletonSeconds: 30,
    startAfter: 30,
    retryLimit: 1,
  });
}

// 10. Interaction note — "when did we last speak to them" (CRM recall C-W2).
// An edge an interaction is read from (`attended_by`, `met_at`,
// `discussed_with`, `sent_to`), or an outreach touch moving to `sent` /
// `replied`, enqueues the worker that reads the evidence and moves the people
// forward through `noteInteraction` (@synap/database). Whether the edge
// really is an interaction (a PAST meeting, a DATED note, a touch that went
// out) is the worker's rule, not this filter's. Sync-origin writes count: a
// synced meeting that happened is an interaction.
const interactionNoteReactor: Reactor = {
  id: "interaction-note",
  match: (payload) =>
    (payload.subjectType === "relation" &&
      payload.action === "create" &&
      (INTERACTION_RELATION_TYPES as readonly string[]).includes(
        String(payload.data?.relationType)
      )) ||
    (payload.subjectType === "entity" &&
      payload.action === "transition" &&
      payload.data?.profileSlug === OUTREACH_TOUCH_KIND &&
      payload.data?.role == null &&
      (OUTREACH_INTERACTION_MOVES as readonly string[]).includes(
        String(payload.data?.to)
      )),
  async handler(payload, { boss }) {
    await boss.send(
      "interaction-note",
      payload.subjectType === "relation"
        ? { relationIds: [payload.subjectId] }
        : { touchIds: [payload.subjectId] }
    );
  },
};

// Registration order === original inline order. Do not reorder.
registerReactor(searchIndexReactor);
registerReactor(entityEmbeddingReactor);
registerReactor(webhookDeliveryReactor);
registerReactor(crossThreadNotifyReactor);
registerReactor(automationTriggerMatchReactor);
registerReactor(hydrationSummaryReactor);
registerReactor(sessionRecapReactor);
registerReactor(connectionSyncApprovalReactor);
registerReactor(documentPassagesReactor);
registerReactor(interactionNoteReactor);

// ============================================================================

/**
 * Enqueue side-effect jobs after a successful CRUD operation.
 *
 * This is fire-and-forget — failures in side-effects don't affect
 * the CRUD response. pg-boss handles retries automatically.
 *
 * Error semantics: reactors run sequentially in registration order, each in
 * its OWN try/catch. A throwing reactor is logged (with its id) and skipped, so
 * it cannot starve the reactors after it.
 */
export async function emitSideEffects(
  payload: SideEffectPayload
): Promise<void> {
  await fanOutSideEffects(payload);
}

/** What one fan-out did, per reactor id (the transition outbox records it). */
export interface FanOutResult {
  delivered: string[];
  failed: string[];
  /** No queue: nothing was attempted. */
  queueDown: boolean;
}

/**
 * The fan-out, reporting what it delivered. `skip` names reactors a previous
 * attempt already delivered (the transition outbox's retry), so a retry never
 * re-sends them. Never throws: a failed reactor is logged and reported.
 */
export async function fanOutSideEffects(
  payload: SideEffectPayload,
  skip: ReadonlySet<string> = new Set()
): Promise<FanOutResult> {
  const result: FanOutResult = { delivered: [], failed: [], queueDown: false };
  let boss: ReturnType<typeof getBoss>;
  try {
    boss = getBoss();
  } catch (error) {
    // No queue → nothing can be enqueued; log once and bail (non-fatal).
    logger.warn(
      { err: error, subjectType: payload.subjectType, action: payload.action },
      "Failed to enqueue side-effects: pg-boss unavailable (non-fatal)"
    );
    result.queueDown = true;
    return result;
  }

  const factId = payload.durable && payload.eventId ? payload.eventId : null;
  for (const reactor of getReactors()) {
    // An observation reaches only the reactors that opt in (see
    // `observationType`). ROLLBACK: drain the owed observations (the
    // `event_outbox` rows of `dev.*` / `ci.*`) before rolling back to an image
    // without this filter, because its sweeper would fan them out to every
    // reactor.
    if (payload.observationType && !reactor.observations) continue;
    if (reactor.match && !reactor.match(payload)) continue;
    if (skip.has(reactor.id)) continue;
    try {
      await reactor.handler(payload, {
        boss: factId ? factKeyedBoss(boss, factId, reactor.id) : boss,
      });
      result.delivered.push(reactor.id);
    } catch (error) {
      // One reactor failing must not starve the rest — isolate and continue.
      logger.warn(
        {
          err: error,
          reactorId: reactor.id,
          subjectType: payload.subjectType,
          action: payload.action,
        },
        "Side-effect reactor failed (non-fatal, skipping)"
      );
      result.failed.push(reactor.id);
    }
  }
  return result;
}

type Boss = ReturnType<typeof getBoss>;

/**
 * The job id of a reactor's `n`-th send to `queue` for one durable fact:
 * the same on every delivery of the fact.
 */
export function factJobId(
  factId: string,
  reactorId: string,
  queue: string,
  n: number
): string {
  return deterministicUuidV5(
    `side-effect:${factId}:${reactorId}:${queue}:${n}`
  );
}

/**
 * A DURABLE fact's fan-out (an `event_outbox` row, `owed-events.ts`) is
 * delivered AT LEAST ONCE: a dispatcher that dies between the fan-out and its
 * settle, or whose lease a later claim took, leaves the fact to be fanned out
 * again. So every job a reactor enqueues for it carries a job id derived from
 * the fact (`factJobId`): a redelivery's send conflicts on pg-boss's primary
 * key (`ON CONFLICT DO NOTHING`, pg-boss 10.4.2 `insertJob`) and enqueues
 * nothing, however the reactor keys its own job. Completed jobs stay in the
 * job table 7 days (`boss.ts` archiveCompletedAfterSeconds), far past the
 * outbox's last retry. A send that names its own `id` keeps it; a plain
 * emit (no durable fact) is untouched.
 */
function factKeyedBoss(boss: Boss, factId: string, reactorId: string): Boss {
  const sent = new Map<string, number>();
  const keyed = (name: string, options: unknown): Record<string, unknown> => {
    const opts = (options ?? {}) as Record<string, unknown>;
    // A send that names its own id keeps it.
    if (opts.id) return opts;
    const n = sent.get(name) ?? 0;
    sent.set(name, n + 1);
    return { ...opts, id: factJobId(factId, reactorId, name, n) };
  };
  const send = ((...args: unknown[]) => {
    const raw = boss.send as (...a: unknown[]) => unknown;
    const [first] = args;
    if (typeof first === "string") {
      // `send(name, data[, options])`: the same call, its options keyed.
      const [, data, options] = args;
      return raw.call(boss, first, data, keyed(first, options));
    }
    if (
      args.length === 1 &&
      first !== null &&
      typeof first === "object" &&
      typeof (first as { name?: unknown }).name === "string"
    ) {
      // `send({ name, data, options })`: pg-boss takes exactly ONE argument
      // here (10.4.2 checkSendArgs); keyed the same way.
      const request = first as { name: string; options?: unknown };
      return raw.call(boss, {
        ...request,
        options: keyed(request.name, request.options),
      });
    }
    // Anything else: forwarded unchanged, pg-boss says what is wrong.
    return raw.apply(boss, args);
  }) as unknown as Boss["send"];
  return new Proxy(boss, {
    get(target, prop) {
      if (prop === "send") return send;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
