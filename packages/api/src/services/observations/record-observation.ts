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
import { DAY_MS } from "@synap-core/types/time";
import {
  causeOfAutomationChain,
  type AutomationChainCause,
} from "@synap-core/types/lifecycle";
import {
  claimObservationKey,
  db,
  eq,
  and,
  eventOutbox,
  getRequestGrant,
  isPodRecordedFact,
  isProducerGrant,
  lockLegacyObservationKey,
  observationCopiesOfUser,
  PRODUCER_KEY_STAMP,
  recordObservationCopy,
  settleObservationKey,
  supersedeObservationKey,
  type ObservationClaimant,
  type ObservationKeyHolder,
  type ObservationPrincipal,
  type ObservationTrust,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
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
  actsOnTrust,
  retireAcceptFactProposals,
} from "./accept-unverified-fact.js";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  isReactionFact,
  type ReactionTrigger,
} from "@synap/jobs/utils/reactions.js";

import { apiKeyService } from "../api-keys.js";
import {
  sessionForDevLoopFact,
  sessionsInDeploy,
} from "../dev-loop/pr-session-resolver.js";
import { observationFactKey, observationLegacyFactKey } from "./fact-key.js";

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
 * The facts that may meet a session's fact check (`session.facts`) without
 * moving anything else: a finished run, a deploy. Only when the pod recorded
 * them (`isPodRecordedFact`): no other copy can grade one.
 */
const DEV_LOOP_GRADED: ReadonlySet<string> = new Set([
  DEV_LOOP_EVENT_TYPES.ciFinished,
  DEV_LOOP_EVENT_TYPES.deployed,
]);

/**
 * Does the pod itself act on this fact (beyond automations)? Judged once, as it
 * is recorded, and stamped on the owed row (`OwedEventPayload.podActs`): the
 * built-in rule that follows outside facts queues a job for these alone. The
 * facts it acts on, the ones that may meet a fact check, and the ones something
 * WOULD act on were they not unverified: a person is asked about those.
 */
function podActsOn(
  type: string,
  data: Record<string, unknown>,
  trust: ObservationTrust,
  waitRef: string | null
): boolean {
  return (
    DEV_LOOP_ACTED_ON.has(type) ||
    (DEV_LOOP_GRADED.has(type) && isPodRecordedFact(data)) ||
    (!actsOnTrust(trust) && waitRef !== null)
  );
}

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
  /**
   * How far the pod trusts this write, declared by a POD-INTERNAL caller only
   * (the door never passes it, and a payload cannot reach it): `system` for
   * the pod's own fact, `asserted` for an automation step with no acting
   * agent. Absent: derived here, `keyed` when a request grant is present or an
   * agent acts, else `asserted`.
   */
  trust?: ObservationTrust;
  /**
   * The "accept an unverified fact" proposal this write IS the approval of
   * (`accept-unverified-fact.ts`): it is not withdrawn as stale when the
   * verified copy lands, the approval settles it itself.
   */
  acceptedProposalId?: string;
  /**
   * `null`: record with NO request grant, whatever request this runs in
   * (a pod-internal caller only). An approval records the owner's fact from
   * the APPROVER's request: it must not carry that approver's grant onto the
   * row, for the sweep's `runWithGrant` would re-enter it.
   */
  grant?: null;
}

/** How long a copy waits for the first copy's write to land (in flight). */
const IN_FLIGHT_WAIT_MS = [100, 200, 400, 800];

/**
 * What a copy of a keyed fact does (pipeline-health W1, connected sources
 * wave 1):
 *  - `own`: the key is free (or a dead claim): record the fact, hold the key;
 *  - `duplicate`: already recorded: `eventId` is that event, nothing is written;
 *  - `supersede`: the copy outranks the recorded claim: record the fact as a
 *    NEW event and move the key to it; the displaced claim is kept as a copy;
 *  - `corroborate`: another PERSON's copy: record it as that person's own
 *    event (their holds and sweeps read their own facts), keep it as a copy,
 *    and leave the key as it was.
 */
type CopyDecision =
  | { kind: "own" }
  | { kind: "duplicate"; eventId: string }
  | { kind: "supersede"; held: ObservationKeyHolder; eventId: string }
  | { kind: "corroborate"; eventId: string };

/** How far before the claim (or the fact's own time) its event is looked for. */
const RECORDED_EVENT_LEAD_MS = 7 * DAY_MS;

/**
 * The person a recorded fact's event belongs to, read off the event itself:
 * the answer for a key claimed before 0555, whose row names no principal. The
 * event stands at the fact's own time, or when it was written if the producer
 * gave none, so the read is bounded by the earlier of the two. Null when the
 * event is gone: nobody can say whose it was.
 */
async function recordedFor(
  tx: Parameters<typeof claimObservationKey>[0],
  eventId: string,
  holder: ObservationKeyHolder,
  occurredAt: Date | undefined
): Promise<string | null> {
  const at = Math.min(
    holder.claimedAt.getTime(),
    occurredAt?.getTime() ?? Infinity
  );
  const [row] = await readEvents(
    { since: new Date(at - RECORDED_EVENT_LEAD_MS) },
    (ev) =>
      tx
        .select({ userId: ev.c.userId })
        .from(ev.from)
        .where(and(ev.where, eq(ev.c.id, eventId)))
        .limit(1)
  );
  return row?.userId ?? null;
}

/**
 * Was this recorded copy posted by a key that is KNOWN not to be a producer's?
 * Read off its owed row, which commits with the claim, else off its event. A
 * copy nobody can read any more (its event is gone) is not known to be, and
 * neither is a weaker one (`asserted`: its rank already decides).
 */
async function isPostedByAnotherKey(
  tx: Parameters<typeof claimObservationKey>[0],
  eventId: string,
  claimedAt: Date,
  occurredAt: Date | undefined
): Promise<boolean> {
  const [owed] = await tx
    .select({ payload: eventOutbox.payload })
    .from(eventOutbox)
    .where(eq(eventOutbox.id, eventId))
    .limit(1);
  let data = owed?.payload.data as Record<string, unknown> | undefined;
  if (!owed) {
    const at = Math.min(claimedAt.getTime(), occurredAt?.getTime() ?? Infinity);
    const [row] = await readEvents(
      { since: new Date(at - RECORDED_EVENT_LEAD_MS) },
      (ev) =>
        tx
          .select({ data: ev.c.data })
          .from(ev.from)
          .where(and(ev.where, eq(ev.c.id, eventId)))
          .limit(1)
    );
    data = row?.data as Record<string, unknown> | undefined;
  }
  return data?.trust === "keyed" && !isPodRecordedFact(data);
}

/**
 * ONE FACT, ONE EVENT per claim (pipeline-health W1). Claims the fact's key
 * (`observationFactKey`) in the transaction that owes the fact, so a failed
 * owe rolls the claim back with it, and decides what this copy does
 * (`CopyDecision`). A copy that arrives while the first is still being
 * written waits on its row until that transaction ends; one claimed with no
 * event yet (a lease) is waited for briefly, then it throws (the producer
 * retries; the fact is never lost). The key's row stays LOCKED for the rest of
 * the transaction, which serialises every copy of one fact.
 */
async function decideCopy(
  tx: Parameters<typeof claimObservationKey>[0],
  key: string,
  claimant: ObservationClaimant,
  occurredAt: Date | undefined,
  byProducer: boolean
): Promise<CopyDecision> {
  let claim = await claimObservationKey(tx, key, claimant);
  for (const ms of IN_FLIGHT_WAIT_MS) {
    if (claim.owned || claim.eventId) break;
    await new Promise((r) => setTimeout(r, ms));
    claim = await claimObservationKey(tx, key, claimant);
  }
  if (claim.owned) return { kind: "own" };
  if (!claim.eventId) {
    throw new Error(
      "the same fact is being recorded right now; retry in a minute"
    );
  }
  const { eventId, holder } = claim;
  if (claim.supersedable && holder)
    return { kind: "supersede", held: holder, eventId };
  const { principal } = claimant;
  // A PRODUCER's copy never loses to an agent's: any agent's key may post the
  // same run first, and "already recorded" would then hide the real report
  // (`PRODUCER_KEY_STAMP`).
  const outdoes = async (copy: { eventId: string | null; at: Date }) =>
    byProducer &&
    copy.eventId !== null &&
    (await isPostedByAnotherKey(tx, copy.eventId, copy.at, occurredAt));
  // Whose fact is recorded. A key claimed before 0555 names no principal: its
  // event does. Reading "unknown" as "the same person" dropped this person's
  // copy, and every hold and Wait of theirs reads only their own facts, so a
  // pause on a merge another account recorded first never resumed.
  const heldBy =
    holder &&
    (holder.principalUserId ??
      (await recordedFor(tx, eventId, holder, occurredAt)));
  // Another PERSON.
  if (heldBy && heldBy !== principal.userId) {
    // Looked up by PERSON, whichever of their agents posted it: a person's
    // fact is recorded once for them. This also catches a displaced holder
    // (their claim was kept as a copy when a stronger copy took the key).
    for (const kept of await observationCopiesOfUser(
      tx,
      key,
      principal.userId
    )) {
      if (await outdoes({ eventId: kept.eventId, at: kept.createdAt }))
        continue;
      return { kind: "duplicate", eventId: kept.eventId ?? eventId };
    }
    return { kind: "corroborate", eventId };
  }
  if (holder && (await outdoes({ eventId, at: holder.claimedAt })))
    return { kind: "supersede", held: holder, eventId };
  // The same person: nothing new to record. A different agent of theirs is
  // remembered as a copy; the same principal again is not.
  if (
    holder?.principalUserId &&
    (holder.principalAgentUserId ?? null) !== (principal.agentUserId ?? null)
  ) {
    await recordObservationCopy(tx, key, {
      eventId,
      principal,
      trust: claimant.trust,
    });
  }
  return { kind: "duplicate", eventId };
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
): Promise<{ id: string; duplicate?: true; supersedes?: string }> {
  const { userId, agentUserId, workspaceId } = input;
  // The pod's own reading of how this write arrived, never the payload's.
  const grant = input.grant === null ? null : getRequestGrant();
  const trust: ObservationTrust =
    input.trust ?? (grant || agentUserId ? "keyed" : "asserted");
  const principal: ObservationPrincipal = {
    userId,
    agentUserId: agentUserId ?? null,
  };
  const claimant: ObservationClaimant = { trust, principal };
  const byProducer = trust === "keyed" && isProducerGrant(grant);
  const timedKey = observationFactKey(input.type, input.data, input.occurredAt);
  const legacyKey = observationLegacyFactKey(
    input.type,
    input.data,
    input.occurredAt
  );
  // A producer cannot claim the producer stamp: only the pod's own goes on.
  const { [PRODUCER_KEY_STAMP]: _claimed, ...payload } =
    await withResolvedSession(input);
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
    // The pod's own stamp, AFTER the producer's spread: a producer cannot
    // choose it. Recorded on the row; left out of the trigger hop's data
    // (`observationTriggerReactor`).
    trust,
    ...(byProducer ? { [PRODUCER_KEY_STAMP]: true } : {}),
  };

  // The events row this fact will be, judged NOW by the one validator its
  // delivery's append parses (`SynapEventSchema`): a fact the pod could never
  // write is refused here, before anything is claimed or owed, never owed and
  // then parked with its key held.
  const subjectId = eventSubjectIdOf(input, data);
  const waitRef = holdDevFactOf(input.type, data);

  // The posting key's `grant`, read above, is recorded on the row: the sweep
  // it starts runs after the request is gone, and re-enters it (founder F1).
  // ONE transaction: the fact key's claim, the owe and the key's settle. A
  // failed owe rolls the claim back, so a retry records the fact; a copy of
  // the same fact gets the first one's event id.
  const recorded = await db.transaction(
    async (
      tx
    ): Promise<
      | { prior: string }
      | { owed: OwedEvent; supersedes?: string; factKey: string | null }
    > => {
      // A merge posted with its time is a copy of one keyed the old way
      // (number only, before 0555): that row IS its key, so the same rules
      // (dedupe, supersede) apply to it, and no merge records twice.
      // ONLY a row written before 0555 counts (`legacy_key`), read WITH its
      // row lock, so no unlocked read decides a duplicate. A post-0555 row,
      // an untimed merge post's included, is never one: an untimed post is
      // keyed on the legacy shape (as before) but cannot pre-claim a timed
      // merge, which always gets its own key and can supersede it.
      const factKey =
        timedKey && legacyKey && (await lockLegacyObservationKey(tx, legacyKey))
          ? legacyKey
          : timedKey;
      const decision: CopyDecision = factKey
        ? await decideCopy(tx, factKey, claimant, input.occurredAt, byProducer)
        : { kind: "own" };
      if (decision.kind === "duplicate") return { prior: decision.eventId };
      const owed = await oweObservation(tx, {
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
        waitRef,
        // How far the pod trusts it: reactors may require a level.
        trust,
        ...(podActsOn(input.type, data, trust, waitRef)
          ? { podActs: true as const }
          : {}),
        // The fact's key: the trigger hop fingerprints on it, so a supersede
        // or a corroborating copy does not fire an automation again.
        factKey: factKey ?? null,
      });
      if (factKey && decision.kind === "own") {
        await settleObservationKey(tx, factKey, owed.id);
      } else if (factKey && decision.kind === "supersede") {
        // The stronger copy takes the key; the claim it displaced stays as
        // a copy (when its principal is known), never dropped. The key's row
        // is locked by the claim, so this cannot lose a race.
        const took = await supersedeObservationKey(
          tx,
          factKey,
          owed.id,
          claimant,
          byProducer
        );
        if (!took) throw new Error("the fact's key changed while it was taken");
        if (decision.held.principalUserId) {
          await recordObservationCopy(tx, factKey, {
            eventId: decision.eventId,
            principal: {
              userId: decision.held.principalUserId,
              agentUserId: decision.held.principalAgentUserId,
            },
            trust: decision.held.trust,
          });
        }
        return { owed, supersedes: decision.eventId, factKey };
      } else if (factKey && decision.kind === "corroborate") {
        await recordObservationCopy(tx, factKey, {
          eventId: owed.id,
          principal,
          trust,
          replace: byProducer,
        });
      }
      return { owed, factKey: factKey ?? null };
    }
  );
  if ("prior" in recorded) {
    logger.info(
      {
        type: input.type,
        subjectRef: input.subjectRef,
        eventId: recorded.prior,
      },
      "observation: the same fact is already recorded — nothing written"
    );
    return { id: recorded.prior, duplicate: true };
  }
  const { owed } = recorded;
  // After commit; never throws (what fails stays owed for the sweeper). The
  // reactors hear THIS event once, as they hear any: a superseded claim's
  // event is not delivered again.
  await dispatchOwed(owed);
  // A verified copy settled the fact: a pending "accept it?" proposal of it is
  // stale (never throws: it cannot cost the fact).
  if (actsOnTrust(trust) && recorded.factKey) {
    await retireAcceptFactProposals({
      userId,
      factKey: recorded.factKey,
      ...(input.acceptedProposalId
        ? { exceptProposalId: input.acceptedProposalId }
        : {}),
    });
  }
  return {
    id: owed.id,
    ...(recorded.supersedes ? { supersedes: recorded.supersedes } : {}),
  };
}

// ── The follow-ups: the trigger hop, and what the pod itself does ───────────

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
 * EXACTLY-ONCE: a keyed fact is fingerprinted on its KEY (`factKey`, top
 * level, as `durable` does), so every copy of one fact (a supersede, another
 * person's copy, a re-post) claims the same fingerprint, whatever its source,
 * sha, workspace or session. An automation fires once per fact AND trust
 * class: once on an `asserted` copy, and once more when the acting copy
 * supersedes it (the matcher adds the class to the fingerprint). A
 * workspace-scoped one once per fact in its workspace, a person-bound one once
 * per person (the claim is per automation). A fact with no key falls back to
 * the data hash below. The trigger's `data` leaves out `ingestedAt` (when WE heard
 * it, unique per delivery) and `trust` (the pod's stamp on the claim). The
 * matcher's claim fingerprint falls back to a hash of `data` (a PR fact has no
 * native id), so with either a re-run producer job re-posting the same fact,
 * or a stronger copy replacing a weaker claim, fired every automation twice.
 * The recorded row keeps both.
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
    const {
      ingestedAt: _heardAt,
      trust: _trust,
      [PRODUCER_KEY_STAMP]: _producerKey,
      ...triggerData
    }: Record<string, unknown> = payload.data ?? {};
    await boss.send("automation-trigger-match", {
      // Its own type, RAW (`dev.commit`): never a phase the door refused.
      eventType: payload.observationType,
      subjectId: payload.subjectId,
      userId: payload.userId,
      workspaceId: payload.workspaceId ?? null,
      data: triggerData,
      // The fact's key, when it has one: the matcher fingerprints the hop on
      // it (a copy's source, sha, workspace and session differ, so the data
      // hash would fire every automation again for a supersede or a copy).
      ...(producer?.factKey ? { factKey: producer.factKey } : {}),
      // PROVENANCE — the recorded observation's own row. Top-level, never
      // inside `data`: `resolveAutomationEventFingerprintId` reads
      // `data.eventId` first, and a unique id there would give every
      // observation a unique fingerprint and disable the exactly-once claim.
      eventId: payload.eventId ?? null,
      // How far the pod trusts the fact, top level and outside `data` (so it
      // never changes the data hash; the matcher adds its class to a fact-key
      // fingerprint): a flow may branch on it
      // (`{{trigger.payload.trust}}`). An automation still RUNS on an `asserted`
      // fact: it acts under its own grants and governance.
      ...(producer?.trust ? { trust: producer.trust } : {}),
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

const REPORTED_WORK_MOVED: ReadonlySet<string> = new Set([
  "completed",
  "retired",
  "claimed",
  "proposed",
]);

/** The recorded fact, as the code that follows it reads it. */
function followedFact(t: ReactionTrigger) {
  if (!isReactionFact(t)) throw new Error("follow_outside_fact needs a fact");
  return {
    eventType: t.type,
    data: t.data,
    userId: t.userId,
    // The governed actor: an AGENT only (never the trigger producer, which
    // may name a human owner: the sweep would run a person through the agent
    // floors). An automation's agent owner arrives here as the acting agent.
    producerAgentUserId: t.agentUserId,
    eventId: t.transitionId,
    grant: t.outside?.grant ?? null,
    factKey: t.outside?.factKey ?? null,
    subjectType: t.subjectType,
    workspaceId: t.workspaceId,
    occurredAt: t.occurredAt,
  };
}

/**
 * The `follow_outside_fact` effect (`builtin:outside-fact-moves-its-work`): the
 * pod's OWN follow-up of a fact it acts on (`podActsOn`). OUTSIDE the trigger
 * budget above: a burst (a poller draining after a pause) must not drop a merge
 * silently.
 *
 * Which of the two runs is the engine's choice, never this effect's: a fact
 * from an unverified source is only ever PROPOSED (`decideDispatch`, decision
 * bc17d17f). An act: each is safe on a second delivery (a settled outcome is
 * skipped, a fact files one question), and a failure throws so the job retries.
 */
export const followOutsideFactReactionEffect: ReactionEffect = {
  key: "follow_outside_fact",
  async plan() {
    return [];
  },
  async planFact(fact) {
    const ref = fact.data.subjectRef;
    const about = typeof ref === "string" && ref ? ref : "it";
    return [
      {
        kind: "act",
        target: { subjectType: "observation", subjectId: fact.subjectId },
        to: "follow_outside_fact",
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: fact.userId,
        detail: {},
        say: {
          name: about,
          applied: `Carried what was reported about “${about}” to the work it names.`,
        },
      },
    ];
  },
  async apply(_write, ctx) {
    // Loaded on use: it pulls the session graph, which records facts too.
    const { runDevLoopObservation } =
      await import("../dev-loop/run-observation.js");
    const r = await runDevLoopObservation(followedFact(ctx.transition));
    const moved =
      (r.status === "swept" &&
        r.outcomes.some((o) => REPORTED_WORK_MOVED.has(o.result))) ||
      (r.status === "rechecked" && r.sessionIds.length > 0);
    return moved
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
  async propose(_write, ctx) {
    const { askAboutUnverifiedFact } =
      await import("../dev-loop/run-observation.js");
    const { proposal } = await askAboutUnverifiedFact(
      followedFact(ctx.transition)
    );
    return proposal?.created
      ? { status: "proposed", proposalId: proposal.id }
      : { status: "unchanged" };
  },
};

let registered = false;

/**
 * Register the trigger hop. Called by apps/api's side-effect
 * reactors starter, in EVERY process role (a delivery runs in the process
 * that dispatches it: the request's, or the sweeper's). Idempotent.
 */
export function registerObservationReactors(): void {
  if (registered) return;
  registered = true;
  registerReactor(observationTriggerReactor);
}
