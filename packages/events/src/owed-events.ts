/**
 * THE DOOR of a durable event (durable-events plan 0cd0e3bc, E2; decision
 * 04c6d6df): a fact is OWED in the caller's own transaction, then delivered.
 *
 *   await db.transaction(async (tx) => {
 *     …the write…
 *     owed = await oweEvent(tx, fact);        // the event_outbox row
 *   });
 *   await dispatchOwed(owed);                 // inline, after commit
 *
 * `oweEvent` writes one `event_outbox` row (0502) in that transaction, so the
 * fact and its event commit together or not at all. `dispatchOwed` claims the
 * row, appends the ONE `events` row (id = the row's id, timestamp = when it
 * was owed: a retry, or a door that already logged the fact under that id,
 * appends nothing), runs the fan-out skipping what an earlier attempt
 * delivered, and settles the row. What it misses (a deploy, a queue that was
 * down, a crash between commit and dispatch) the per-minute sweeper delivers
 * (`dispatchDueOwedEvents`, run by the lifecycle transition sweeper). The
 * claim, backoff and parking are the one outbox engine's
 * (`@synap/database` services/outbox/engine.ts).
 *
 * THE CATALOG (plan step P2b): the type (`<subjectType>.<action>.completed`)
 * must be in the fact catalog (`OperationalEventTypes`). An uncatalogued type
 * is REFUSED before anything is written ({@link uncataloguedFactRefusal}
 * names it and how to catalogue it). Every owe site in the source passes a
 * catalogued literal or constant: the tripwire `emitted-types-catalogued`
 * proves it at build time, so the refusal is the run-time floor of that proof.
 *
 * SHADOW (plan E2): a door whose older fire-and-forget emit still runs owes
 * its fact with `delivery: "shadow"`. The owed fan-out then reaches the
 * automation matcher ALONE; the matcher fingerprints a durable event by its
 * top-level `eventId` (`durable: true`), and the older emit carries the same
 * id, so a rule fires once whichever arrives first. Every other reactor
 * stays with the older emit until the switch-over turns it off and owes
 * `delivery: "full"`. Residual, stated: a delivery that reaches the matcher
 * twice leaves one run marked "claim already held", as a redelivery always
 * has.
 *
 * FULL (the switch-over, E-switch): the three session doors (the close, the
 * answer, the stage move) owe `delivery: "full"` and emit nothing else: the
 * delivery appends the ONE `events` row, then reaches every reactor, each
 * at least once and safe on a redelivery (its jobs are keyed on the fact,
 * `side-effects.ts`). A row owed in shadow before that deploy keeps
 * `shadow` (stored per row), so nothing fires twice across the deploy.
 *
 * LOG (W-b, lead decision 15 Dec 2026): a fact the catalog keeps `reach:
 * "log"` (one row per message sent or received...) is owed `delivery: "log"`:
 * owed in its write's transaction like any fact, its delivery appends the ONE
 * `events` row, retried, and reaches NO reactor. The message facts
 * (`message.received` / `message.sent`) are owed by @synap/database's
 * message writers through `MESSAGE_FACT_DOOR` below, and a Wait's history
 * (`wait.*`) by the Wait door through `WAIT_FACT_DOOR`, both registered at
 * load. ONE exception, named: a message fact also reaches the search-index
 * reactor ALONE, as its message's `channel_message` created, so a room
 * message is findable whichever writer landed it
 * ({@link messageFactSearchIndexing}, finding ff0173a7).
 *
 * SIGNAL (plan decision E2): a `projection-signal` (sync progress) is owed
 * `delivery: "signal"`: no `events` row, the fan-out only, MERGED per subject
 * per minute. The minute's first signal is a row of its own, delivered
 * inline; every later one folds into ONE trailing row held to the minute's
 * end, carrying the latest payload (`foldEventOutboxSignal`), so the final
 * state is never dropped. Signal rows take their own order lane
 * (`signal:<subject>`): a held trailing row never holds the subject's facts.
 *
 * OBSERVATIONS (plan c9b5b7ac D5a, founder 18 Dec 2026): a fact reported
 * from outside through the observation door (`dev.*`, `ci.*`) is an open
 * family, one type per fact, so the catalog holds it as a FAMILY entry
 * (`dev.*`) and the door takes any type under a catalogued family
 * ({@link isObservationFactType}). Its fan-out reaches ONLY the reactors
 * that opt in (`Reactor.observations`, side-effects.ts): search, webhooks
 * and the generic trigger hop never hear what a key merely reported.
 *
 * THE CATALOG DECIDES THE MODE: a `reach: "log"` type is owed `log`, a
 * `projection-signal` is owed `signal`, and a fan-out fact is owed `full` (or
 * `shadow`). Any other pairing is refused before anything is written
 * (`deliveryMismatch`); the tripwire `emitted-types-catalogued` checks every
 * owe site the same way.
 *
 * ORDER (decision E4): one subject's facts are delivered in the order they
 * were owed; a row that fails its 12th try is parked (it no longer holds its
 * subject back). The sweeper returns the types it parked (`parkedTypes`),
 * and its clock raises ONE bell notice per parked type per UTC day for the
 * pod's owner and admins (`system.events_parked`, api
 * `services/event-outbox/parked-events-signal.ts`), its count growing with
 * each park that day.
 */
import {
  claimOwedEvent,
  releaseOwedEvent,
  db,
  foldEventOutboxSignal,
  eventRepository,
  getActingAgentUserId,
  isInsideAutomationRun,
  isProbeWriteContext,
  runInsideAutomationRun,
  runOutsideRequestContext,
  runWithActingAgent,
  runWithProbeWrites,
  insertEventOutbox,
  isUniqueViolation,
  listDueOwedEvents,
  listFreshOwedEvents,
  freshOwedRipensInMs,
  orderOwedEvents,
  owedEventLogged,
  pruneOwedEvents,
  registerMessageFactDoor,
  registerNextItemFactDoor,
  registerProposalFactDoor,
  registerWaitFactDoor,
  settleOwedEvent,
  type EventOutboxRow,
  type MessageFactDoor,
  type NextItemFactDoor,
  type OwedEventColumns,
  type OwedEventPayload,
  type ProposalFactDoor,
  type WaitFactDoor,
} from "@synap/database";
import { createLogger, EVENT_SOURCES } from "@synap-core/core";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import {
  WAIT_EVENT_SUBJECT_TYPE,
  WAIT_EVENT_TYPES,
} from "@synap-core/types/waits";
import { randomUUID } from "node:crypto";
import { isObservationFactType, OperationalEventTypes } from "./event-types.js";
import { getReactors } from "./reactors.js";
import { fanOutSideEffects, type SideEffectPayload } from "./side-effects.js";

const logger = createLogger({ module: "owed-events" });

/** The reactor that hands an event to the automation matcher. */
export const AUTOMATION_MATCHER_REACTOR_ID = "automation-trigger-match";

/** The reactor that indexes a subject for search (side-effects.ts). */
export const SEARCH_INDEX_REACTOR_ID = "search-index";

/** One fact a door owes. */
export interface OwedFact {
  /**
   * The fact's id, when its door already appended the fact's ONE `events`
   * row under it (a repository echo, `emitCompleted`'s `echo`), with `at` its
   * time: the delivery adopts that row instead of appending a second.
   * Default: a fresh id.
   */
  id?: string;
  /** The fan-out's subject and verb: the type is `<subjectType>.<action>.completed`. */
  subjectType: string;
  subjectId: string;
  action: string;
  /**
   * The type, named outright: ONLY a catalogued type that predates the
   * naming grammar (`message.sent`, whose subject is the channel). Absent =
   * `<subjectType>.<action>.completed`, as every other fact.
   */
  type?: string;
  /** The person the fact is about or for (the events row's user, the read floor). */
  userId: string;
  workspaceId?: string | null;
  /** The fact's data, as its catalog payload schema describes it. */
  data: Record<string, unknown>;
  /** The chain it belongs to (reactions plan R2): a reaction's or a run's write. */
  cause?: TransitionCause | null;
  /** A producer's own key for the fact: a second owe of the key is a no-op. */
  dedupeKey?: string | null;
  agentUserId?: string | null;
  sessionId?: string | null;
  source?: string | null;
  /** When it happened; default now. Becomes the events row's timestamp. */
  at?: Date;
  /** The fan-out's `origin` (a sync's bulk mirror); see `OwedEventPayload`. */
  origin?: "sync" | "merge";
  /**
   * A SIGNAL only: the part of its subject it reports on (a connection
   * sync's `kind`: mail, calendar, contacts...). Signals of different parts
   * never fold together: each part's minute keeps its own latest state.
   * Absent = the whole subject.
   */
  signalPart?: string | null;
  /**
   * The `events` row's first-class columns beyond the fact's own: an agent
   * run's telemetry and its request chain (`POST /agent-runs`). Stored on the
   * owed row, so the ONE row its delivery appends carries them.
   */
  columns?: OwedEventColumns;
  /** An observation's producer context (`OwedEventPayload`): the observation door only. */
  grant?: OwedEventPayload["grant"];
  triggerProducerUserId?: string | null;
  waitRef?: string | null;
  /** An observation's trust (`OwedEventPayload.trust`). */
  trust?: string | null;
  /** An observation's fact key (`OwedEventPayload.factKey`). */
  factKey?: string | null;
  /** An observation the pod itself acts on (`OwedEventPayload.podActs`). */
  podActs?: true;
  /**
   * The space the fan-out routes on when it is not the fact's own
   * (`OwedEventPayload.routeWorkspaceId`): never the read floor.
   */
  routeWorkspaceId?: string | null;
  /**
   * The subject is pod-wide and the space is only the lens it was written from
   * (`SideEffectPayload.podWideSubject`): a shared role attached in a space.
   */
  podWideSubject?: boolean;
  /**
   * A REFRESH: the reactors hear it, the log gets no row, because a fact of its
   * own owed beside it is the record (a role change also re-indexes its entity).
   */
  refresh?: boolean;
  /**
   * The door finishes more after its commit before anyone may hear the fact (a
   * goal's birth): nothing else delivers it for this long, and the door's own
   * `dispatchOwed` ends the hold. A door that dies lets it run out, and the
   * sweeper delivers. Never on a signal, whose hold is its minute's.
   */
  holdMs?: number;
  /** See SHADOW above. Named by every caller: no default either way. */
  delivery: OwedEventPayload["delivery"];
}

/** What owing a fact gave. */
export interface OwedEvent {
  /** The fact's id: the `events` row's id, and the fan-out's `eventId`. */
  id: string;
  /** The events row's timestamp (a door that also logs the fact uses it). */
  at: Date;
  type: string;
  /** Its dedupe key was already owed: `id` is the first fact's. */
  duplicate: boolean;
  /**
   * A signal folded into its minute's trailing row: held to the minute's
   * end, delivered by the sweeper, never inline (`dispatchOwed` skips it).
   */
  held?: true;
  /** Owed with `holdMs`: `dispatchOwed` ends the hold, then delivers. */
  doorHeld?: true;
}

/** What a fact is owed on: the caller's transaction. */
export type OweExecutor = Parameters<typeof insertEventOutbox>[0];

/** The type a fact is emitted, logged and catalogued as. */
export function owedEventType(
  fact: Pick<OwedFact, "subjectType" | "action" | "type">
): string {
  return fact.type ?? `${fact.subjectType}.${fact.action}.completed`;
}

const CATALOGUED: ReadonlySet<string> = new Set(
  Object.values(OperationalEventTypes as Record<string, { type: string }>).map(
    (e) => e.type
  )
);

/** Is this type in the fact catalog? (An owe of one that is not is refused: P2b.) */
function isCataloguedFactType(type: string): boolean {
  return CATALOGUED.has(type) || isObservationFactType(type);
}

/**
 * Why the door refuses an uncatalogued type (P2b), or null: names the type
 * and how to catalogue it. The fact and its catalog entry ship together.
 */
export function uncataloguedFactRefusal(type: string): string | null {
  return isCataloguedFactType(type)
    ? null
    : `"${type}" is not in the fact catalog. Catalogue it before owing it: add its entry to OperationalEventTypes (packages/events/src/event-types.ts; a logged-only type in logged-event-types.ts) with its subject, payload schema, class and reach. See system/synap/backbone.`;
}

/** The delivery the catalog binds a type to, or null (a fan-out fact: full or shadow). */
const CATALOG_DELIVERY: ReadonlyMap<string, "log" | "signal"> = new Map(
  Object.values(
    OperationalEventTypes as Record<
      string,
      { type: string; reach?: string; class?: string }
    >
  ).flatMap((e): Array<[string, "log" | "signal"]> =>
    e.class === "projection-signal"
      ? [[e.type, "signal" as const]]
      : e.reach === "log"
        ? [[e.type, "log" as const]]
        : []
  )
);

/**
 * Why a fact may not be owed with this delivery, or null. The catalog
 * decides: a `reach: "log"` type is owed `log`, a projection signal
 * `signal`, a fan-out fact `full` or `shadow`. An uncatalogued type is not
 * judged here: the door refuses it whole first ({@link uncataloguedFactRefusal}).
 */
export function deliveryMismatch(
  type: string,
  delivery: OwedEventPayload["delivery"]
): string | null {
  if (!isCataloguedFactType(type)) return null;
  const bound = CATALOG_DELIVERY.get(type) ?? null;
  if (bound === null) {
    return delivery === "full" || delivery === "shadow"
      ? null
      : `${type} is a fan-out fact: owe it "full", not "${delivery}"`;
  }
  return delivery === bound
    ? null
    : `${type} is catalogued ${bound === "log" ? 'reach "log"' : "a projection signal"}: owe it "${bound}", not "${delivery}"`;
}

/** A signal's minute (epoch minutes) and that minute's end. */
function signalMinute(at: Date): { minute: number; end: Date } {
  const minute = Math.floor(at.getTime() / 60_000);
  return { minute, end: new Date((minute + 1) * 60_000) };
}

/** Owe one fact, in the caller's transaction. */
export async function oweEvent(
  tx: OweExecutor,
  fact: OwedFact
): Promise<OwedEvent> {
  const [owed] = await oweEvents(tx, [fact]);
  return owed;
}

/** Owe several facts, in the order given, in the caller's transaction. */
export async function oweEvents(
  tx: OweExecutor,
  facts: readonly OwedFact[]
): Promise<OwedEvent[]> {
  if (facts.length === 0) return [];
  for (const fact of facts) {
    const uncatalogued = uncataloguedFactRefusal(owedEventType(fact));
    if (uncatalogued) throw new Error(`oweEvent refused: ${uncatalogued}`);
    const mismatch = deliveryMismatch(owedEventType(fact), fact.delivery);
    if (mismatch) throw new Error(`oweEvent refused: ${mismatch}`);
    if (fact.delivery === "signal" && fact.dedupeKey) {
      throw new Error(
        "oweEvent refused: a signal's key is its subject and minute, never the caller's"
      );
    }
    if (fact.delivery === "signal" && fact.holdMs) {
      throw new Error("oweEvent refused: a signal is held by its minute only");
    }
    if (fact.delivery !== "signal" && fact.signalPart) {
      throw new Error("oweEvent refused: only a signal names a signalPart");
    }
  }
  const rows = facts.map((fact) => {
    const type = owedEventType(fact);
    const createdAt = fact.at ?? new Date();
    // A signal: its own order lane, keyed on its subject, its part (a
    // sync's kind) and its minute.
    const signal =
      fact.delivery === "signal"
        ? {
            subjectKey: `signal:${fact.subjectType}:${fact.subjectId}`,
            dedupeKey: `signal:${type}:${fact.subjectId}${fact.signalPart ? `:${fact.signalPart}` : ""}:${signalMinute(createdAt).minute}`,
          }
        : null;
    return {
      id: fact.id ?? randomUUID(),
      type,
      subjectKey: `${fact.subjectType}:${fact.subjectId}`,
      payload: {
        subjectType: fact.subjectType,
        subjectId: fact.subjectId,
        action: fact.action,
        data: fact.data,
        // The acting agent: the one the door names, else the request's
        // (an agent key's write). Recorded here, at owe time, so every
        // delivery of the fact acts as it (`asTheRow`).
        agentUserId: fact.agentUserId ?? getActingAgentUserId() ?? null,
        sessionId: fact.sessionId ?? null,
        source: fact.source ?? null,
        delivery: fact.delivery,
        ...(fact.origin ? { origin: fact.origin } : {}),
        ...(fact.columns ? { columns: fact.columns } : {}),
        ...(isProbeWriteContext() ? { probe: true } : {}),
        ...(isInsideAutomationRun() ? { automationRun: true } : {}),
        ...(fact.grant ? { grant: fact.grant } : {}),
        ...(fact.triggerProducerUserId
          ? { triggerProducerUserId: fact.triggerProducerUserId }
          : {}),
        ...(fact.waitRef ? { waitRef: fact.waitRef } : {}),
        ...(fact.trust ? { trust: fact.trust } : {}),
        ...(fact.factKey ? { factKey: fact.factKey } : {}),
        ...(fact.podActs ? { podActs: true as const } : {}),
        ...(fact.routeWorkspaceId &&
        fact.routeWorkspaceId !== (fact.workspaceId ?? null)
          ? { routeWorkspaceId: fact.routeWorkspaceId }
          : {}),
        ...(fact.podWideSubject ? { podWideSubject: true as const } : {}),
        ...(fact.refresh ? { refresh: true as const } : {}),
      } satisfies OwedEventPayload,
      userId: fact.userId,
      workspaceId: fact.workspaceId ?? null,
      cause: fact.cause ?? null,
      dedupeKey: signal?.dedupeKey ?? fact.dedupeKey ?? null,
      createdAt,
      ...(signal ? { subjectKey: signal.subjectKey } : {}),
      ...(fact.holdMs
        ? { claimedUntil: new Date(Date.now() + fact.holdMs) }
        : {}),
    };
  });
  const stored = await insertEventOutbox(tx, rows);
  const out: OwedEvent[] = [];
  for (const [i, s] of stored.entries()) {
    const row = rows[i];
    if (row.payload.delivery === "signal" && s.duplicate) {
      // Not the minute's first: fold it into the minute's ONE trailing
      // row, held to the minute's end, carrying this latest payload.
      const folded = await foldEventOutboxSignal(
        tx,
        { ...row, dedupeKey: `${row.dedupeKey}:trailing` },
        signalMinute(row.createdAt).end
      );
      out.push({
        id: folded.id,
        at: folded.createdAt,
        type: row.type,
        duplicate: folded.duplicate,
        held: true,
      });
      continue;
    }
    out.push({
      id: s.id,
      at: s.createdAt,
      type: row.type,
      duplicate: s.duplicate,
      ...(row.claimedUntil && !s.duplicate ? { doorHeld: true as const } : {}),
    });
  }
  return out;
}

/** What earlier attempts already did (the row's progress). */
interface OwedProgress {
  eventId: string | null;
  delivered: string[];
}

/** One delivery attempt's outcome. */
export interface OwedEmitResult extends OwedProgress {
  complete: boolean;
  error?: string;
}

function eventSource(source: string | null | undefined) {
  return (EVENT_SOURCES as readonly string[]).includes(source ?? "")
    ? (source as (typeof EVENT_SOURCES)[number])
    : "api";
}

/** The fan-out an owed row is: what the door's older emit sends, plus its id. */
function owedSideEffect(row: EventOutboxRow): SideEffectPayload {
  const p = row.payload;
  return {
    subjectType: p.subjectType,
    action: p.action,
    subjectId: p.subjectId,
    userId: row.userId,
    // The fan-out's route: the fact's own space, unless it routes elsewhere
    // (an owner-only record written from a lens, `routeWorkspaceId`).
    workspaceId: p.routeWorkspaceId ?? row.workspaceId,
    sessionId: p.sessionId ?? null,
    data: p.data,
    // The fact's id, top-level (never in `data`): the matcher's fingerprint.
    eventId: row.id,
    durable: true,
    // Only this fan-out says which delivery the fact was owed with: the
    // door's older emit carries `durable` and the same id, never this.
    owedDelivery: p.delivery,
    ...(row.cause ? { cause: row.cause } : {}),
    ...(p.origin ? { origin: p.origin } : {}),
    ...(p.podWideSubject ? { podWideSubject: true } : {}),
    // An observation: only the reactors that opt in hear it, with what its
    // row recorded about its producer (never the ambient request).
    ...(isObservationFactType(row.type)
      ? {
          observationType: row.type,
          observationContext: {
            agentUserId: p.agentUserId ?? null,
            triggerProducerUserId: p.triggerProducerUserId ?? null,
            grant: p.grant ?? null,
            waitRef: p.waitRef ?? null,
            // Named only when the writer stamped one: a row owed before 0555
            // has none, and a reader treats that as `keyed`.
            ...(p.trust ? { trust: p.trust } : {}),
            ...(p.factKey ? { factKey: p.factKey } : {}),
            ...(p.podActs ? { podActs: true as const } : {}),
            occurredAt: row.createdAt.toISOString(),
          },
        }
      : {}),
  };
}

/** The facts a message writer owes (`MESSAGE_FACT_DOOR`), catalogued `reach: "log"`. */
const MESSAGE_FACT_TYPES: ReadonlySet<string> = new Set([
  "message.sent",
  "message.received",
]);

/**
 * The message a logged MESSAGE fact is about, when it should be indexed for
 * search (finding ff0173a7): `message.sent` / `message.received` with a
 * message id. The message writers that owe their fact here
 * (`post-message.ts`, `insertChannelMessage`, `persistAssistantReply`, the
 * hub-protocol channel and thread doors...) emit nothing else, and a log
 * fact reaches no reactor, so their messages were never indexed: room
 * search found nothing. `null`: any other log fact, or a message fact with
 * no message id (reaches nothing, as before).
 */
export function messageFactSearchIndexing(row: EventOutboxRow): string | null {
  if (!MESSAGE_FACT_TYPES.has(row.type)) return null;
  const messageId = row.payload.data?.messageId;
  return typeof messageId === "string" && messageId.length > 0
    ? messageId
    : null;
}

/**
 * What a delivery fans out: the fact itself, or for a logged message fact
 * its message's search indexing ({@link messageIndexingSideEffect}).
 */
function owedFanOut(row: EventOutboxRow): SideEffectPayload {
  const messageId =
    row.payload.delivery === "log" ? messageFactSearchIndexing(row) : null;
  return messageId
    ? messageIndexingSideEffect(row, messageId)
    : owedSideEffect(row);
}

/**
 * What the search-index reactor (and no other) is handed for a logged
 * message fact: the message's `channel_message` created, the subject the
 * user turn's fact and the edit and delete facts already index by. Its job
 * is keyed on the fact (a redelivery enqueues nothing new); a failed enqueue
 * leaves the row owed and the sweeper retries it.
 */
function messageIndexingSideEffect(
  row: EventOutboxRow,
  messageId: string
): SideEffectPayload {
  return {
    subjectType: "channel_message",
    action: "created",
    subjectId: messageId,
    userId: row.userId,
    workspaceId: row.workspaceId,
    data: { channelId: row.payload.data?.channelId ?? row.payload.subjectId },
    eventId: row.id,
    durable: true,
    owedDelivery: "log",
  };
}

/**
 * The reactors a delivery skips: what an earlier attempt delivered, in
 * shadow every reactor but the matcher (the older emit still reaches them),
 * and for a logged (message) fact every reactor but search indexing.
 */
function skippedReactors(row: EventOutboxRow): Set<string> {
  const skip = new Set(row.delivered ?? []);
  const only =
    row.payload.delivery === "shadow"
      ? AUTOMATION_MATCHER_REACTOR_ID
      : row.payload.delivery === "log"
        ? SEARCH_INDEX_REACTOR_ID
        : null;
  if (only) {
    for (const r of getReactors()) {
      if (r.id !== only) skip.add(r.id);
    }
  }
  return skip;
}

/**
 * One delivery attempt: the events row, then the fan-out, skipping what the
 * row says is done. Never throws; reports what is still owed.
 */
export async function emitOwedEvent(
  row: EventOutboxRow
): Promise<OwedEmitResult> {
  const p = row.payload;
  let eventId = row.eventId;
  // A projection signal (plan E2) or a refresh: no `events` row, the fan-out
  // only.
  const logged = p.delivery !== "signal" && p.refresh !== true;
  if (logged && !eventId) {
    try {
      // The door that logged the fact under the owed id and time (shadow:
      // the close and the answer), or an earlier attempt, already wrote the
      // ONE row: adopt it, never append a duplicate.
      if (await owedEventLogged(db, row.id, row.createdAt)) {
        eventId = row.id;
      }
    } catch (err) {
      logger.warn(
        { err, eventOutboxId: row.id, type: row.type },
        "owed event log read failed"
      );
      return {
        eventId: null,
        delivered: row.delivered ?? [],
        complete: false,
        error: `log read: ${errorText(err)}`,
      };
    }
  }
  if (logged && !eventId) {
    try {
      // The shared repository: its hooks (realtime, SSE, sync) see the row.
      await eventRepository.append({
        id: row.id,
        version: "v1",
        type: row.type,
        subjectId: p.subjectId,
        subjectType: p.subjectType,
        // An observation says when the pod HEARD of it (`ingestedAt`), the
        // moment its row is appended: a fact delivered late (by a retry or
        // the sweep) is still news for a change-feed cursor that moved past
        // its owe time (`session-changes.ts` reads `ingestedAt`, else the
        // row time).
        data: isObservationFactType(row.type)
          ? { ...p.data, ingestedAt: new Date().toISOString() }
          : p.data,
        metadata: {},
        userId: row.userId,
        workspaceId: row.workspaceId ?? undefined,
        // `agentUserId` only, never `isAgent` (as the base repository's
        // echo): `is_agent AND proposal_id IS NULL` is the "ungoverned AI
        // write" the daily ceiling counts (`countAgentWritesTodayUtc`), and
        // a session fact is the record of a write its door already governed.
        agentUserId: p.agentUserId ?? undefined,
        sessionId: p.sessionId ?? undefined,
        source: eventSource(p.source),
        // An agent run's telemetry columns, as its door recorded them.
        ...(p.columns ?? {}),
        // When it was OWED, so the door that logged the fact under this id
        // (or an earlier attempt) collides on (id, timestamp) and wins.
        timestamp: row.createdAt,
      } as Parameters<typeof eventRepository.append>[0]);
      eventId = row.id;
    } catch (err) {
      // A race with the door's own log write: the repository carries the
      // driver's unique violation as the error's `cause`.
      if (isUniqueViolation(err)) {
        eventId = row.id;
      } else {
        // No fan-out before the log row: history and triggers must never
        // disagree about whether the fact happened. Retried.
        logger.warn(
          { err, eventOutboxId: row.id, type: row.type },
          "owed event log append failed"
        );
        return {
          eventId: null,
          delivered: row.delivered ?? [],
          complete: false,
          error: `log append: ${errorText(err)}`,
        };
      }
    }
  }
  // A logged fact: its ONE row is the whole delivery, no reactor (W-b),
  // except a message fact, which indexes its message (`owedFanOut`).
  if (p.delivery === "log" && !messageFactSearchIndexing(row)) {
    return { eventId, delivered: row.delivered ?? [], complete: true };
  }
  const r = await fanOutSideEffects(owedFanOut(row), skippedReactors(row));
  const delivered = [...(row.delivered ?? []), ...r.delivered];
  const failures = [...(r.queueDown ? ["queue unavailable"] : []), ...r.failed];
  return failures.length
    ? { eventId, delivered, complete: false, error: failures.join(", ") }
    : { eventId, delivered, complete: true };
}

/** One attempt's outcome: delivered, and the type when the row parked. */
interface DispatchOutcome {
  complete: boolean;
  parkedType: string | null;
}

/**
 * THE ACTING CONTEXT of a delivery is the ROW's, never the ambient
 * request's (lead decision, 14 Dec 2026): the inline dispatch runs inside
 * the request that owed the fact (its key's grant, its acting agent, its
 * named session...), a sweep retry runs in the worker with none of it, and
 * the two must attribute and govern the reactors' writes identically. So a
 * delivery LEAVES the request's context and enters only what the row
 * recorded at owe time: its acting agent (`agentUserId`), a probe key's
 * marking (`probe`), an automation run (`automationRun`). The person is the
 * row's `user_id` and the chain its `cause`, both on the fan-out payload.
 */
function asTheRow<T>(row: EventOutboxRow, fn: () => T): T {
  const p = row.payload;
  return runOutsideRequestContext(() =>
    runWithActingAgent(p.agentUserId ?? undefined, () =>
      runWithProbeWrites(p.probe === true, () =>
        p.automationRun === true ? runInsideAutomationRun(fn) : fn()
      )
    )
  );
}

async function dispatchOne(id: string): Promise<DispatchOutcome> {
  try {
    const row = await claimOwedEvent(db, id);
    if (!row) return { complete: false, parkedType: null };
    const result = await asTheRow(row, () => emitOwedEvent(row));
    const { parked, settled } = await settleOwedEvent(db, id, result, row);
    if (!settled) {
      // Our lease lapsed and a later claim holds the row: its settle is the
      // one that counts. What this attempt fanned out may reach a reactor
      // twice (each reactor is safe on a redelivery: E-pre audit).
      logger.warn(
        { eventOutboxId: id, type: row.type, attempts: row.attempts },
        "owed event settle dropped — a later dispatcher holds the row"
      );
      return { complete: false, parkedType: null };
    }
    if (parked) {
      logger.error(
        {
          eventOutboxId: id,
          type: row.type,
          attempts: row.attempts,
          error: result.error,
        },
        "owed event PARKED after its last try — raised as system.events_parked"
      );
    } else if (!result.complete) {
      logger.warn(
        { eventOutboxId: id, attempts: row.attempts, error: result.error },
        "owed event delivery incomplete — left owed for the sweeper"
      );
    }
    return { complete: result.complete, parkedType: parked ? row.type : null };
  } catch (err) {
    logger.warn({ err, eventOutboxId: id }, "owed event dispatch failed");
    return { complete: false, parkedType: null };
  }
}

/**
 * Deliver what a door just owed: call right after its transaction commits.
 * In owe order; never throws (what fails stays owed and the sweeper retries
 * it). Returns how many were delivered by this call.
 */
export async function dispatchOwed(
  owed: string | OwedEvent | ReadonlyArray<string | OwedEvent>
): Promise<number> {
  const all = ([] as Array<string | OwedEvent>).concat(
    owed as string | OwedEvent | Array<string | OwedEvent>
  );
  const ids = all
    // A signal held to its minute's end is the sweeper's, never inline.
    .filter((o) => typeof o === "string" || o.held !== true)
    .map((o) => (typeof o === "string" ? o : o.id));
  if (ids.length === 0) return 0;
  let ordered: string[];
  try {
    for (const o of all) {
      if (typeof o !== "string" && o.doorHeld) await releaseOwedEvent(db, o.id);
    }
    ordered = ids.length > 1 ? await orderOwedEvents(db, ids) : ids;
  } catch (err) {
    logger.warn(
      { err },
      "owed events not released or ordered — left for the sweeper"
    );
    return 0;
  }
  let delivered = 0;
  for (const id of ordered) {
    if ((await dispatchOne(id)).complete) delivered++;
  }
  return delivered;
}

/**
 * The PUSH dispatcher's drain (migration 0553 NOTIFYs at every owe's commit):
 * deliver the rows owed and never yet tried, at once, `limit` at a time. The
 * claim is the one `dispatchOwed` and the sweeper use, so a row an inline
 * dispatch or the sweeper already took is skipped, never delivered twice.
 * Returns how many it listed and how many it delivered; a full batch means
 * more may wait (the caller drains again).
 */
export async function dispatchFreshOwedEvents(
  limit = 50,
  /** Test seam: the age a row must reach (default: the named window). */
  minAgeMs?: number
): Promise<{
  listed: number;
  delivered: number;
  /** When nothing was delivered: ms until a too-young row comes of age. */
  ripensInMs: number | null;
}> {
  const ids = await listFreshOwedEvents(db, limit, minAgeMs);
  const delivered = ids.length > 0 ? await dispatchOwed(ids) : 0;
  const ripensInMs =
    delivered === 0 ? await freshOwedRipensInMs(db, minAgeMs) : null;
  return { listed: ids.length, delivered, ripensInMs };
}

/**
 * The sweeper: deliver every owed event whose backoff lapsed, then prune.
 * `parkedTypes`: the types of the rows that parked in this sweep (each once),
 * for the sweeper's clock to raise. A row parks on its 12th failed try, which
 * only a sweep reaches (the inline dispatch is a row's first).
 */
export async function dispatchDueOwedEvents(limit = 100): Promise<{
  due: number;
  delivered: number;
  pruned: number;
  parkedTypes: string[];
}> {
  const due = await listDueOwedEvents(db, limit);
  let delivered = 0;
  const parkedTypes = new Set<string>();
  for (const id of due) {
    const outcome = await dispatchOne(id);
    if (outcome.complete) delivered++;
    if (outcome.parkedType) parkedTypes.add(outcome.parkedType);
  }
  const pruned = await pruneOwedEvents(db);
  return {
    due: due.length,
    delivered,
    pruned,
    parkedTypes: [...parkedTypes],
  };
}

/**
 * THE MESSAGE FACT DOOR (W-b, lead decision 15 Dec 2026): a message writer
 * of @synap/database (`oweMessageEvent`, `utils/emit-message-event.ts`) owes
 * `message.received` / `message.sent` here, in its insert's transaction,
 * `delivery: "log"` (catalogued `reach: "log"`). The type predates the naming
 * grammar (its subject is the channel), so the fact names it outright. Its
 * delivery also indexes the message for search, and nothing else
 * ({@link messageFactSearchIndexing}).
 * Registered at module load below: any process that imports @synap/events
 * owes its message facts.
 */
export const MESSAGE_FACT_DOOR: MessageFactDoor = {
  owe: (tx, m) =>
    oweEvent(tx, {
      type: m.type === "message.received" ? "message.received" : "message.sent",
      subjectType: "channel",
      subjectId: m.channelId,
      action: m.type === "message.received" ? "received" : "sent",
      userId: m.userId,
      workspaceId: m.workspaceId,
      data: m.data,
      source: "api",
      ...(m.at ? { at: m.at } : {}),
      delivery: "log",
    }),
  dispatch: (owed) => dispatchOwed(owed as OwedEvent),
};

registerMessageFactDoor(MESSAGE_FACT_DOOR);

/**
 * THE WAIT FACT DOOR: the one write door of `waits` (@synap/database
 * `services/waits/waits-service.ts`) owes each Wait change here, in the
 * transaction of the Wait's row, `delivery: "log"` (the catalog keeps
 * `wait.*` logged: the type predates the naming grammar, so a fan-out would
 * reach reactors as `wait.<change>.completed`, a name nothing catalogues).
 * The type is named outright, one constant per change; the id is the one the
 * Wait door hands back as `eventId`. Not dispatched inline: the Wait door
 * often runs inside its caller's still-open transaction, so the sweeper
 * delivers it. Registered at module load below.
 */
export const WAIT_FACT_DOOR: WaitFactDoor = {
  owe: (tx, w) =>
    oweEvent(tx, {
      id: w.id,
      type:
        w.change === "created"
          ? WAIT_EVENT_TYPES.created
          : w.change === "fired"
            ? WAIT_EVENT_TYPES.fired
            : w.change === "lapsed"
              ? WAIT_EVENT_TYPES.lapsed
              : w.change === "cancelled"
                ? WAIT_EVENT_TYPES.cancelled
                : WAIT_EVENT_TYPES.superseded,
      subjectType: WAIT_EVENT_SUBJECT_TYPE,
      subjectId: w.waitId,
      action: w.change,
      userId: w.userId,
      workspaceId: w.workspaceId,
      data: w.data,
      cause: w.cause,
      source: "system",
      at: w.at,
      delivery: "log",
    }),
};

registerWaitFactDoor(WAIT_FACT_DOOR);

/**
 * THE PROPOSAL FACT DOOR: `insertPendingProposal` owes `proposal.created`
 * here, in the insert's transaction. No dedupe key: it is owed once per row
 * that insert made, so a key would guard nothing. Registered at module load
 * below.
 */
export const PROPOSAL_FACT_DOOR: ProposalFactDoor = {
  owe: (tx, p) =>
    oweEvent(tx, {
      subjectType: "proposal",
      subjectId: p.proposalId,
      action: "created",
      userId: p.userId,
      workspaceId: p.workspaceId,
      agentUserId: p.agentUserId,
      sessionId: p.sessionId,
      data: p.data,
      delivery: "full",
    }),
};

registerProposalFactDoor(PROPOSAL_FACT_DOOR);

/**
 * THE NEXT-ITEM FACT DOOR: `createNextOccurrence` (@synap/database) owes the
 * `entity.create` of the item it makes here, in its insert's transaction, so
 * rules hear of it. No dedupe key: one next item per item is the unique
 * index's (0523), and a call that makes none owes none.
 */
export const NEXT_ITEM_FACT_DOOR: NextItemFactDoor = {
  owe: (tx, f) =>
    oweEvent(tx, {
      id: f.echo.id,
      at: f.echo.at,
      subjectType: "entity",
      subjectId: f.entityId,
      action: "create",
      userId: f.userId,
      workspaceId: f.workspaceId,
      data: { profileSlug: f.profileSlug, createdProperties: f.propertyKeys },
      source: "system",
      delivery: "full",
    }),
};

registerNextItemFactDoor(NEXT_ITEM_FACT_DOOR);

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
