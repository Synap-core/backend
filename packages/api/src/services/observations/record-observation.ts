/**
 * recordObservation — the ONE writer of an observation: "something happened
 * outside" OWED as a fact of a registered namespace (`dev.*`, `ci.*`), whose
 * delivery records its event, then runs the reactors that hear observations:
 * the automations that trigger on it, the pod's own consumers (below), and
 * the holds and Waits that wait on it (`@synap/jobs`).
 *
 * Two callers: the key-authenticated door (`routers/hub-protocol/
 * observations.ts`, which validates the input and resolves the workspace and
 * grant first) and the pod itself (`dev.deployed` after a successful update,
 * `notifications/pod-deployed.ts`). Extracted from the door so the pod's own
 * fact is recorded, triggers and is consumed EXACTLY as a producer's is —
 * never a second spelling of the event, the hop or the provenance.
 *
 * The caller has already validated the type (namespace, reserved phases) and
 * the dev-loop payload contract (`checkDevLoopPayload`); this function trusts
 * them. See the door's header for why observations set `agentUserId` but not
 * `isAgent`.
 */

import { createHash, randomUUID } from "crypto";

import { createLogger, SynapEventSchema } from "@synap-core/core";
import {
  DEV_LOOP_EVENT_TYPES,
  holdDevFactOf,
  isDevLoopEventType,
} from "@synap-core/types";
import {
  causeOfAutomationChain,
  type AutomationChainCause,
} from "@synap-core/types/lifecycle";
import {
  claimObservationKey,
  db,
  getRequestGrant,
  releaseObservationKey,
  settleObservationKey,
} from "@synap/database";
import {
  dispatchOwed,
  oweEvent,
  registerReactor,
  type OweExecutor,
  type OwedEvent,
  type OwedFact,
  type Reactor,
} from "@synap/events";
import {
  DEV_LOOP_OBSERVATION_QUEUE,
  DEV_LOOP_SEND_OPTIONS,
  type DevLoopObservationJobData,
} from "@synap/jobs/workers/dev-loop-worker.js";

import { apiKeyService } from "../api-keys.js";
import {
  sessionForDevLoopFact,
  sessionsInDeploy,
} from "../dev-loop/pr-session-resolver.js";
import { observationFactKey } from "./fact-key.js";

const logger = createLogger({ module: "observations/record" });

/**
 * The dev-loop types the pod itself ACTS on (beyond firing automations):
 * `dev.pr_merged` / `dev.pr_closed` → the PR sweeper
 * (`services/dev-loop/merge-sweeper.ts`).
 */
const DEV_LOOP_ACTED_ON: ReadonlySet<string> = new Set([
  DEV_LOOP_EVENT_TYPES.prMerged,
  DEV_LOOP_EVENT_TYPES.prClosed,
]);

/**
 * The session a dev-loop fact is about, stamped on its data when the producer
 * named none (`sessionForDevLoopFact`). A failed lookup never costs the FACT:
 * it is logged and the fact is recorded unstamped (the sweeper resolves again
 * on its own).
 */
async function withResolvedSession(
  input: RecordObservationInput
): Promise<Record<string, unknown>> {
  if (!isDevLoopEventType(input.type)) return input.data;
  if (input.type === DEV_LOOP_EVENT_TYPES.deployed) {
    return withDeployedSessions(input);
  }
  try {
    const sessionId = await sessionForDevLoopFact({
      userId: input.userId,
      type: input.type,
      data: input.data,
    });
    return sessionId ? { ...input.data, sessionId } : input.data;
  } catch (err) {
    logger.warn(
      { err, type: input.type, subjectRef: input.subjectRef },
      "observation: resolving the session of a dev-loop fact failed — recorded unstamped"
    );
    return input.data;
  }
}

/**
 * The sessions a `dev.deployed` build carries the PR of, stamped on its data
 * as `sessionIds` (`sessionsInDeploy`). Always the pod's own derivation: a
 * producer's `sessionIds` is dropped, never trusted (the list names sessions
 * an automation then moves). Same posture as the PR stamp: a failed lookup
 * never costs the fact.
 */
async function withDeployedSessions(
  input: RecordObservationInput
): Promise<Record<string, unknown>> {
  const { sessionIds: _claimed, ...data } = input.data;
  try {
    const sessionIds = await sessionsInDeploy({
      userId: input.userId,
      data,
      occurredAt: input.occurredAt,
    });
    return sessionIds.length > 0 ? { ...data, sessionIds } : data;
  } catch (err) {
    logger.warn(
      { err, type: input.type, subjectRef: input.subjectRef },
      "observation: resolving the sessions a deploy carries failed — recorded unstamped"
    );
    return data;
  }
}

/**
 * Stable namespace for observation subject refs. Any fixed UUID works; this one
 * must never change or previously-recorded subjects stop matching.
 */
const OBSERVATION_SUBJECT_NAMESPACE = "6f1e5b7a-3c2d-4e8f-9a0b-1d2c3e4f5a6b";

/**
 * Derive a deterministic UUID from an arbitrary subject reference.
 *
 * `SynapEvent.subjectId` is `z.string().uuid()` and the events row's append
 * parses `SynapEventSchema`, so a raw ref like `repo:backend` or a git SHA
 * THROWS. Observations are about things the pod may never have modelled, so
 * requiring a real entity UUID would defeat the point of the door.
 *
 * RFC-4122 v5 (SHA-1, name-based) gives the same UUID for the same ref forever,
 * so a subject stays queryable across batches and machines. The human-readable
 * original is preserved in `data.subjectRef` — never lose the real identifier.
 *
 * Implemented here rather than via the `uuid` package: that package only
 * resolves as a hoisted transitive dependency, which pnpm may stop providing.
 */
export function deriveSubjectUuid(ref: string): string {
  const nsHex = OBSERVATION_SUBJECT_NAMESPACE.replace(/-/g, "");
  const nsBytes = Buffer.from(nsHex, "hex");
  const hash = createHash("sha1")
    .update(Buffer.concat([nsBytes, Buffer.from(ref, "utf8")]))
    .digest();

  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC-4122 variant

  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

export interface RecordObservationInput {
  /** A validated observation type (`dev.pr_merged`). */
  type: string;
  /** What it is about, as the producer named it (`owner/name#12`, a sha). */
  subjectRef: string;
  subjectType: string;
  data: Record<string, unknown>;
  /** The person whose key (or pod) recorded it. */
  userId: string;
  /** The agent that recorded it — attribution only, never `isAgent`. */
  agentUserId?: string;
  /** A workspace the caller RESOLVED (visible, confined); never raw input. */
  workspaceId?: string;
  occurredAt?: Date;
  correlationId?: string;
  /**
   * The automation chain that recorded it (an automation's
   * `record_observation` step), forwarded on the trigger hop so the matcher's
   * depth and cycle guards see the chain: an automation recording the type it
   * listens to never fires itself again. Absent for a producer's fact.
   */
  automationContext?: AutomationChainCause;
  /**
   * The actor the trigger hop names as the causal-chain producer, when it is
   * not `agentUserId`: an automation step names its OWNER, as
   * `emitSideEffects` names the actor of every governed event (the executor
   * confirms agent-ness, so a human is a no-op).
   */
  triggerProducerUserId?: string;
}

/** How long a copy waits for the first copy's write to land (in flight). */
const IN_FLIGHT_WAIT_MS = [100, 200, 400, 800];

/**
 * ONE FACT, ONE EVENT (pipeline-health W1). Claims the fact's key
 * (`observationFactKey`) before anything is written. `null` = this call owns
 * the fact (or it has no key) and records it; otherwise the first copy's event
 * id. A copy that arrives while the first is still being written waits for it
 * briefly, then throws (the producer retries; the fact is never lost).
 */
async function priorCopyOf(key: string): Promise<string | null> {
  let claim = await claimObservationKey(db, key);
  for (const ms of IN_FLIGHT_WAIT_MS) {
    if (claim.owned) return null;
    if (claim.eventId) return claim.eventId;
    await new Promise((r) => setTimeout(r, ms));
    claim = await claimObservationKey(db, key);
  }
  if (claim.owned) return null;
  if (claim.eventId) return claim.eventId;
  throw new Error(
    "the same fact is being recorded right now; retry in a minute"
  );
}

/**
 * The events row's `subjectId` for this fact, once the WHOLE would-be row
 * passes `SynapEventSchema` (the parse its delivery's append runs): the
 * producer's ref when the schema takes it as a subject id, else its hash
 * (`deriveSubjectUuid`; the real ref rides in `data.subjectRef`, so nothing
 * is lost). A row the schema refuses anyway throws, and nothing is written.
 */
function eventSubjectIdOf(
  input: RecordObservationInput,
  data: Record<string, unknown>
): string {
  const row = (subjectId: string) =>
    SynapEventSchema.safeParse({
      id: randomUUID(),
      version: "v1",
      type: input.type,
      subjectId,
      subjectType: input.subjectType,
      data,
      userId: input.userId,
      source: "api",
      timestamp: input.occurredAt ?? new Date(),
      ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    });
  let subjectId = input.subjectRef;
  let parsed = row(subjectId);
  if (
    !parsed.success &&
    parsed.error.issues.some((i) => i.path[0] === "subjectId")
  ) {
    subjectId = deriveSubjectUuid(input.subjectRef);
    parsed = row(subjectId);
  }
  if (!parsed.success) {
    throw new Error(
      `observation refused, the pod cannot record it: ${parsed.error.issues
        .map((i) => `${i.path.join(".") || "event"}: ${i.message}`)
        .join("; ")}`
    );
  }
  return subjectId;
}

/**
 * The verb an observation's fan-out carries. Its type is named outright
 * (`dev.pr_merged`), so the verb names no type; it only keeps the reactors
 * that match on a verb (`transition`, `update`...) from reading it as theirs.
 */
const OBSERVATION_ACTION = "observed";

/**
 * THE ONE OWE SITE of an observation, and the one site the catalog tripwire
 * (`emitted-types-catalogued`, `EXEMPT_SITES`) lets name a type it cannot
 * read: the type is one fact of a catalogued observation FAMILY (`dev.*`,
 * `ci.*`, events `event-types.ts`), which the door validated
 * (`ObservationTypeSchema`) and the owe door checks again
 * (`isObservationFactType`, P2b).
 */
function oweObservation(
  tx: OweExecutor,
  fact: Omit<OwedFact, "action" | "source" | "delivery"> & { type: string }
): Promise<OwedEvent> {
  return oweEvent(tx, {
    ...fact,
    action: OBSERVATION_ACTION,
    source: "api",
    delivery: "full",
  });
}

/**
 * Record one observation; returns its event row id. A failed write throws.
 * `duplicate: true` = the same fact was already recorded (another producer,
 * or this one again): `id` is that first event, and nothing was written,
 * triggered or swept — a session is woken once per fact.
 *
 * The fact is OWED (plan c9b5b7ac D5a): its `event_outbox` row commits in its
 * own transaction, then its delivery appends the ONE `events` row (id = the
 * id returned here) and runs its follow-ups, the reactors below and the
 * holds' and Waits' (`@synap/jobs` hold-resume.ts, waits.ts), once each,
 * after the commit. A delivery that fails here stays owed and the per-minute
 * sweeper delivers it.
 */
export async function recordObservation(
  input: RecordObservationInput
): Promise<{ id: string; duplicate?: true }> {
  const { userId, agentUserId, workspaceId } = input;
  const factKey = observationFactKey(input.type, input.data, input.occurredAt);
  const payload = await withResolvedSession(input);
  const data: Record<string, unknown> = {
    ...payload,
    subjectRef: input.subjectRef,
    // When the pod HEARD of it (`data.ingestedAt`) is stamped by the
    // delivery, when it appends the events row (`emitOwedEvent`): a row
    // delivered late is news for a change-feed cursor that already moved
    // past its owe time.
    // Kept for back-compat with readers that COALESCE the two; the
    // indexable column is the owed fact's `workspaceId` below.
    ...(workspaceId ? { workspaceId } : {}),
  };

  // The events row this fact will be, judged NOW by the one validator its
  // delivery's append parses (`SynapEventSchema`): a fact the pod could never
  // write is refused here, before anything is claimed or owed, never owed and
  // then parked with its key held.
  const subjectId = eventSubjectIdOf(input, data);

  // Claimed right before the write, so nothing that can throw sits between
  // the claim and the release below.
  if (factKey) {
    const prior = await priorCopyOf(factKey);
    if (prior) {
      logger.info(
        { type: input.type, subjectRef: input.subjectRef, eventId: prior },
        "observation: the same fact is already recorded — nothing written"
      );
      return { id: prior, duplicate: true };
    }
  }
  // The posting key's grant, recorded on the row: the sweep it starts runs
  // after the request is gone, and re-enters it (founder F1).
  const grant = getRequestGrant();
  let owed: OwedEvent;
  try {
    owed = await db.transaction((tx) =>
      oweObservation(tx, {
        type: input.type,
        subjectType: input.subjectType,
        subjectId,
        userId,
        // The real, indexable `workspace_id` column (0223): readers index
        // on it, never on `data` alone.
        workspaceId: workspaceId ?? null,
        data,
        // Attribution WITHOUT `isAgent` — see the door's header. Filling
        // `agentUserId` alone is safe: every governance predicate that
        // matters (including the daily-write-ceiling count) ANDs on
        // `is_agent = true`, and the owed delivery never sets it.
        agentUserId: agentUserId ?? null,
        // `occurredAt` drives the ROW timestamp: everything that orders,
        // filters, partitions or expires an event keys on `timestamp`, so a
        // CLI flushing a week of commits must not land them all as "now".
        ...(input.occurredAt ? { at: input.occurredAt } : {}),
        // The events row's `correlation_id`, as an owed fact carries any
        // first-class column (`columns`).
        ...(input.correlationId
          ? { columns: { correlationId: input.correlationId } }
          : {}),
        // The chain, as THE cause record (R2): the trigger hop carries it.
        cause: input.automationContext
          ? causeOfAutomationChain(input.automationContext)
          : null,
        grant: grant
          ? { scopes: [...grant.scopes] as unknown[], clientId: grant.clientId }
          : null,
        triggerProducerUserId: input.triggerProducerUserId ?? null,
        // The fact's key in the one `until` spelling (a Wait's `until_ref`):
        // a pause or a Wait on `pr:` / `main:` / `job:` wakes on it.
        waitRef: holdDevFactOf(input.type, data),
      })
    );
  } catch (err) {
    // Give the key back: the fact is NOT recorded, so a retry must record it.
    if (factKey) {
      await releaseObservationKey(db, factKey).catch((releaseErr) =>
        logger.error(
          { err: releaseErr, key: factKey },
          "observation: releasing the fact key after a failed write failed — a retry waits for the lease"
        )
      );
    }
    throw err;
  }
  if (factKey) {
    try {
      await settleObservationKey(db, factKey, owed.id);
    } catch (err) {
      // The fact IS recorded; only its key lacks the event id. Past the
      // lease a second copy would be recorded too, so it is said loudly.
      logger.error(
        { err, key: factKey, eventId: owed.id },
        "observation: recorded, but its fact key was not settled — a later copy may be recorded twice"
      );
    }
  }
  // After commit; never throws (what fails stays owed for the sweeper).
  await dispatchOwed(owed);
  return { id: owed.id };
}

// ── The follow-ups: reactors that hear observations ─────────────────────────

/**
 * THE UNIFIED TRIGGER HOP of an observation: it fires automations, exactly
 * as a governed event does through the `automation-trigger-match` reactor,
 * on the SAME queue in the SAME payload shape, but with `eventType` = the
 * observation's own type (raw, e.g. "dev.commit"), which the matcher's
 * `matchPattern` already handles ("dev.commit" / "dev.*"). The generic
 * reactor never hears an observation (`Reactor.observations`): it would
 * spell `<subjectType>.<action>.completed` and name the PERSON as producer.
 * The matcher's exactly-once (automation_claims), owner floor, cycle and
 * depth guard and workspace fan-out all apply unchanged.
 *
 * RATE/VOLUME BOUND (Part C): a per-(producer, namespace) token from the
 * shared key rate limiter (`observation-trigger`, 120 a minute) BEFORE the
 * send. The fact is already recorded; only the trigger is gated, so a noisy
 * or malicious key floods neither the trigger queue nor the proposals it
 * would spawn. Bucketed on the producing PRINCIPAL (the agent if any, else
 * the person) × the coarse namespace, so varying the type suffix cannot
 * bypass it. The limiter is in memory, per process: the inline delivery
 * spends the budget of the process that recorded the fact, as before; a
 * delivery the sweeper retries spends the WORKER's budget, and a retried
 * delivery spends a token again.
 *
 * EXACTLY-ONCE: the trigger's `data` leaves out `ingestedAt` (when WE heard
 * it, unique per delivery). The matcher's claim fingerprint falls back to a
 * hash of `data` (a PR fact has no native id), so with it a re-run producer
 * job re-posting the same fact fired every automation twice. The recorded
 * row keeps it.
 */
export const observationTriggerReactor: Reactor = {
  id: "observation-trigger",
  observations: true,
  match: (payload) => Boolean(payload.observationType),
  async handler(payload, { boss }) {
    const type = payload.observationType;
    if (!type) return;
    const producer = payload.observationContext;
    const dot = type.indexOf(".");
    const namespace = dot > 0 ? type.slice(0, dot) : type;
    const triggerProducer = producer?.agentUserId ?? payload.userId;
    if (
      !apiKeyService.checkRateLimit(
        `obs-trigger:${triggerProducer}:${namespace}`,
        "observation-trigger"
      )
    ) {
      logger.warn(
        { type, eventId: payload.eventId, producer: triggerProducer },
        "observation: trigger budget spent — recorded, automations not fired"
      );
      return;
    }
    const { ingestedAt: _heardAt, ...triggerData }: Record<string, unknown> =
      payload.data ?? {};
    await boss.send("automation-trigger-match", {
      // Its own type, RAW (`dev.commit`): never a phase the door refused.
      eventType: payload.observationType,
      subjectId: payload.subjectId,
      userId: payload.userId,
      workspaceId: payload.workspaceId ?? null,
      data: triggerData,
      // PROVENANCE — the recorded observation's own row. Top-level, never
      // inside `data`: `resolveAutomationEventFingerprintId` reads
      // `data.eventId` first, and a unique id there would give every
      // observation a unique fingerprint and disable the exactly-once claim.
      eventId: payload.eventId ?? null,
      // The producing agent, so a fired automation's THEN-actions are
      // governed against it (proposal, never an ungoverned effect). Null for
      // a human producer → owner-only governance, unchanged.
      producerAgentUserId:
        producer?.triggerProducerUserId ?? producer?.agentUserId ?? null,
      // The chain, as THE cause record (R2).
      ...(payload.cause ? { cause: payload.cause } : {}),
    });
  },
};

/**
 * The pod's OWN consumer of a fact it acts on (the PR sweeper): a job, so a
 * batch of merges is not swept inline. OUTSIDE the trigger budget: it is the
 * pod's own, idempotent, cheap consumer, and a burst (a poller draining after
 * a pause) must not drop a merge silently. It carries the posting key's
 * GRANT, recorded on the row (founder F1): the job re-enters it around the
 * sweep.
 */
export const observationSweepReactor: Reactor = {
  id: "observation-sweep",
  observations: true,
  match: (payload) => DEV_LOOP_ACTED_ON.has(payload.observationType ?? ""),
  async handler(payload, { boss }) {
    const type = payload.observationType;
    if (!type || !payload.eventId) return;
    const producer = payload.observationContext;
    await boss.send(
      DEV_LOOP_OBSERVATION_QUEUE,
      {
        eventType: type,
        data: payload.data ?? {},
        userId: payload.userId,
        // The governed actor of the sweep: an AGENT only (never the trigger
        // producer, which may name a human owner — the sweep would then run
        // a person through the agent floors). An automation's agent owner
        // arrives here as the acting agent (record-observation-from-automation.ts).
        producerAgentUserId: producer?.agentUserId ?? null,
        eventId: payload.eventId,
        grant: producer?.grant ?? null,
      } satisfies DevLoopObservationJobData,
      DEV_LOOP_SEND_OPTIONS
    );
  },
};

let registered = false;

/**
 * Register the observation follow-ups. Called by apps/api's side-effect
 * reactors starter, in EVERY process role (a delivery runs in the process
 * that dispatches it: the request's, or the sweeper's). Idempotent.
 */
export function registerObservationReactors(): void {
  if (registered) return;
  registered = true;
  registerReactor(observationTriggerReactor);
  registerReactor(observationSweepReactor);
}
