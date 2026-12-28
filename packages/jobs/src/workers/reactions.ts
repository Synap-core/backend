/**
 * THE REACTIONS REACTOR (decision D1) — one reactor after the outbox applies
 * every rule "when X moves, move Y", in the shape of `holdResumeReactor`
 * (`hold-resume.ts`): subject-generic, no workspace gate, one deduped job per
 * move.
 *
 *   1. the reactor sees every transition (`action === 'transition'`) whose
 *      subject type some rule listens to, and queues ONE job for it
 *      (`singletonKey reaction:<eventId>` with `REACTION_FACT_DEDUP_SECONDS`:
 *      a redelivered move is one job);
 *   2. the job reads the move from the transition log (the truth, not the
 *      event copy), lists the rules (`listReactions`, built-in and declared)
 *      that match it, and has each one's effect PLAN its writes (read only);
 *   3. the guards decide (`decideDispatch`, the one dispatcher the
 *      automation matcher shares): paused, chaining, depth, order,
 *      conflicts, and D3 (done/lost is proposed);
 *   4. each write goes through the TARGET's own door as the `system`, with a
 *      `cause` (`{reactionId, transitionId, chainId, depth}`), so the
 *      target's history says "moved because X moved"; a compare-and-set that
 *      finds another status is a person's move winning (D6): skipped;
 *   5. every outcome — applied, proposed, skipped with its reason — is logged
 *      (`recordReactionOutcomes`).
 *
 * A reaction is not "the AI" (D6): it acts on the person's own declaration,
 * not re-governed, like a hold's resume. User-authored automations stay on
 * the matcher.
 *
 * WHY HOLDS ARE NOT A SOURCE HERE. A hold is one paused thing waiting on one
 * fact, not a rule: it is resumed by `hold-resume.ts`, and three of its four
 * triggers are not moves at all (a date, a dev fact, an answer or decision
 * read off state with the hold owner's floor). Listed here, every hold would
 * be read on every move (this reactor's `list()` has no index; `listHolds`
 * reads by `hold.until.moves`), would take the D3 "propose done or lost"
 * guard meant for a person's declarations (a resume executes a decision
 * already made), and would log each resume as an automation the person
 * never declared. The two share the shape (after the outbox, a singleton job
 * per move, the target's own compare-and-set door as the `system`), not the
 * registry.
 */
import type PgBoss from "pg-boss";
import {
  and,
  db,
  eq,
  eventOutbox,
  events,
  lifecycleTransitionOutbox,
  personSetSince,
  observationTrustClass,
  proposals,
  reactionsLeftBy,
  recordReactionOutcomes,
  withoutLoggedSkips,
  type ReactionLogEntry,
} from "@synap/database";
import { getBoss, registerReactor, type Reactor } from "@synap/events";
import { isObservationFactType } from "@synap/events/event-types";
import { createLogger } from "@synap-core/core";
import { DAY_MS } from "@synap-core/types/time";
import {
  isReactionCause,
  type AnyTransitionPayload,
  type TransitionSubjectType,
} from "@synap-core/types/lifecycle";
import {
  BUILT_IN_REACTIONS,
  bornReceiptTransition,
  builtInFactWhens,
  decideDispatch,
  someDeclaredRuleHears,
  someDeclaredRuleHearsFact,
  factReactionMatches,
  isReactableFactType,
  isPlannedMove,
  isReactionFact,
  listReactions,
  reactionMatches,
  reactionReason,
  someRuleHearsFact,
  type DecidedWrite,
  type PlannedWrite,
  type ReactionDeclaration,
  type ReactionFact,
  type ReactionFactWhen,
  type ReactionLogCode,
  type ReactionTrigger,
} from "../utils/reactions.js";
import {
  reactionEffectOf,
  type ReactionEffectOutcome,
  type ReactionJobAttempt,
} from "../utils/reaction-effects.js";
import { podActsOn } from "../utils/outside-facts.js";
import { isNamedInARoom, namedItemOf } from "../utils/rooms-naming.js";

const logger = createLogger({ module: "reactions" });

export const REACTIONS_QUEUE = "reactions";

/**
 * The queue's own retry policy (`createAllQueues`), so a rule outlives an
 * outage as long as the outbox that sent it does (12 tries over an hour).
 * pg-boss 10.4.2 (`src/plans.js`, `failJobs`) waits between `retryDelay * 2^n`
 * and twice that after try n (from 0): 5-10 s, 10-20 s, ... 21-43 min. Ten
 * tries over 43 to 85 minutes; the last one's failure leaves the job `failed`.
 */
export const REACTIONS_RETRY = {
  retryLimit: 9,
  retryDelay: 5,
  retryBackoff: true,
} as const;

/**
 * The dedup window of a move's job (`singletonSeconds`). On this
 * STANDARD-policy queue a bare `singletonKey` dedups nothing (pg-boss 10.4.2,
 * `src/plans.js`: only `job_i4`, over `singleton_on`, indexes it for a
 * standard queue, and `singleton_on` is set only with `singletonSeconds`). A
 * key names ONE move (its transition id) or one receipt (its proposal id), so
 * one job per key per window is right: an hour, as the hold resume's
 * (`HOLD_RESUME_FACT_DEDUP_SECONDS`), wider than a redelivery after a crash
 * between the send and the outbox settle. Residual: a redelivery across a
 * clock-aligned hour boundary is a second job, whose writes are
 * compare-and-sets (a second apply of one rule finds the status moved).
 */
export const REACTION_FACT_DEDUP_SECONDS = 3600;

/**
 * How long after its fact a retried job may run every rule again: an act's own
 * key (`oncePerFact`'s receipt) is purged a day after the act, never before.
 * Past it (a person's "Send again" retries a job up to 7 days old), only what
 * the last failed try left runs ({@link reactionsLeftBy}).
 */
const REACTION_KEYS_HOLD_MS = DAY_MS;

/**
 * One move (`transitionId`, off the outbox), or one RECEIPT born
 * `auto_approved` (`bornProposalId`). A receipt is inserted already decided
 * (permission-check, the event-backed recorder, the automation door): its
 * insert owes no transition, by design (a birth is not a move,
 * `proposal-transition.ts`), so its door queues this job itself.
 */
export type ReactionsJobData =
  | { transitionId: string; bornProposalId?: undefined; eventId?: undefined }
  | { bornProposalId: string; transitionId?: undefined; eventId?: undefined }
  /** A durable fact (R4): the `events` row's id, read again by the job. */
  | { eventId: string; transitionId?: undefined; bornProposalId?: undefined };

export interface ReactionsJobResult {
  applied: number;
  proposed: number;
  skipped: number;
  /** The effects this process could not run: their rules are not done. */
  unavailable?: string[];
}

/** What happened, and when its row was written (the database's clock). */
interface HeardTrigger {
  t: ReactionTrigger;
  at: string;
}

/** The move, read off the transition log by its id. */
async function readTransition(
  transitionId: string
): Promise<HeardTrigger | null> {
  const [row] = await db
    .select({
      transition: lifecycleTransitionOutbox.transition,
      createdAt: lifecycleTransitionOutbox.createdAt,
    })
    .from(lifecycleTransitionOutbox)
    .where(eq(lifecycleTransitionOutbox.transitionId, transitionId))
    .limit(1);
  if (!row) return null;
  const t = (
    typeof row.transition === "string"
      ? JSON.parse(row.transition)
      : row.transition
  ) as AnyTransitionPayload;
  return t && typeof t.to === "string"
    ? { t, at: new Date(row.createdAt).toISOString() }
    : null;
}

/** A receipt born `auto_approved`, read as the move it stands for. */
async function readBornReceipt(
  proposalId: string
): Promise<HeardTrigger | null> {
  const [row] = await db
    .select({
      id: proposals.id,
      status: proposals.status,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
      sessionId: proposals.sessionId,
      workspaceId: proposals.workspaceId,
      subjectUserId: proposals.subjectUserId,
      createdBy: proposals.createdBy,
      agentUserId: proposals.agentUserId,
      createdAt: proposals.createdAt,
    })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  const t = row ? bornReceiptTransition(row) : null;
  return t ? { t, at: t.recordedAt } : null;
}

/** The `events` row a delivery appended under the fact's id and time. */
async function loggedRow(eventId: string, at: Date) {
  const [row] = await db
    .select({
      type: events.type,
      subjectType: events.subjectType,
      subjectId: events.subjectId,
      userId: events.userId,
      workspaceId: events.workspaceId,
      sessionId: events.sessionId,
      agentUserId: events.agentUserId,
      timestamp: events.timestamp,
      data: events.data,
    })
    // read-guard: equality on the row's own timestamp prunes to one chunk
    .from(events)
    .where(and(eq(events.id, eventId), eq(events.timestamp, at)))
    .limit(1);
  return row;
}

/** What a refresh's outbox row says, in the shape of an `events` row. */
const refreshRow = (
  owed: Pick<
    typeof eventOutbox.$inferSelect,
    "type" | "payload" | "userId" | "workspaceId" | "createdAt"
  >
) => ({
  type: owed.type,
  subjectType: owed.payload.subjectType,
  subjectId: owed.payload.subjectId,
  userId: owed.userId,
  workspaceId: owed.workspaceId,
  sessionId: owed.payload.sessionId ?? null,
  agentUserId: owed.payload.agentUserId ?? null,
  timestamp: owed.createdAt,
  data: owed.payload.data,
});

/**
 * A durable fact (R4), read off the log, never off the delivery's payload:
 * its outbox row (when it was owed, the chain it recorded), then THE
 * `events` row the delivery appended under the same id and time. A REFRESH has
 * no `events` row, so its outbox row is all of it. Null when a row is gone,
 * when the fact was never delivered, or when its type is not one a rule may
 * listen to (`isReactableFactType`). The outbox row outlives every retry of
 * the job (`REACTIONS_RETRY`, 85 minutes): only a delivered one is pruned, 7
 * days later (`EVENT_OUTBOX_RETENTION_DAYS`).
 */
async function readFact(eventId: string): Promise<HeardTrigger | null> {
  const [owed] = await db
    .select({
      createdAt: eventOutbox.createdAt,
      cause: eventOutbox.cause,
      type: eventOutbox.type,
      payload: eventOutbox.payload,
      userId: eventOutbox.userId,
      workspaceId: eventOutbox.workspaceId,
    })
    .from(eventOutbox)
    .where(eq(eventOutbox.id, eventId))
    .limit(1);
  if (!owed) {
    // Pruned (7 days after delivery) or never owed: nothing to read again.
    logger.warn(
      { eventId },
      "reactions: a fact's outbox row is gone; its rules do not run"
    );
    return null;
  }
  // Only a fact owed for FULL delivery: a shadow fact still reaches its
  // reactors through the door's older emit, which a crash can lose.
  if (owed.payload?.delivery !== "full") return null;
  if (!isReactableFactType(owed.type)) return null;
  const row = owed.payload.refresh
    ? refreshRow(owed)
    : await loggedRow(eventId, owed.createdAt);
  if (!row || row.type !== owed.type) return null;
  const occurredAt = new Date(row.timestamp).toISOString();
  const t: ReactionFact = {
    kind: "fact",
    transitionId: eventId,
    type: row.type,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    userId: row.userId,
    workspaceId: row.workspaceId ?? null,
    sessionId: row.sessionId ?? null,
    agentUserId: row.agentUserId ?? null,
    occurredAt,
    ...(owed.cause ? { cause: owed.cause } : {}),
    ...(owed.payload.origin ? { origin: owed.payload.origin } : {}),
    // How far the pod trusts it is the outbox row's word, never the data's: an
    // unverified fact's rules only propose (`decideDispatch`).
    ...(observationTrustClass(owed.payload.trust) === "asserted"
      ? { unverified: true as const }
      : {}),
    ...(actedOnByPod(owed.type, owed.payload)
      ? { podActs: true as const }
      : {}),
    ...(isObservationFactType(owed.type)
      ? {
          outside: {
            grant: owed.payload.grant ?? null,
            factKey: owed.payload.factKey ?? null,
          },
        }
      : {}),
    // The owed data over the row's: a door that logged the fact's row itself
    // may spell its keys another way, and the queue gate read the owed ones.
    data: {
      ...(row.data && typeof row.data === "object" ? row.data : {}),
      ...owed.payload.data,
    },
  };
  return { t, at: occurredAt };
}

/**
 * The stamp the writer put on an outside fact, else the judgement it would have
 * made: a fact owed by the previous release carries none. A fact of this one
 * with no stamp was judged by the same function, so asking again changes
 * nothing. Goes with `PREVIOUS_RELEASE_QUEUES` (previous-release.ts).
 */
const actedOnByPod = (
  type: string,
  fact: {
    podActs?: true;
    trust?: string | null;
    waitRef?: string | null;
    data?: Record<string, unknown>;
  }
): boolean =>
  isObservationFactType(type) &&
  (fact.podActs === true || podActsOn(type, fact));

const subjectOf = (t: ReactionTrigger) => `${t.subjectType}:${t.subjectId}`;
/** What happened, for the log: a move's status, a fact's type. */
const happenedOf = (t: ReactionTrigger) => (isReactionFact(t) ? t.type : t.to);
const targetOf = (w: PlannedWrite) =>
  `${w.target.subjectType}:${w.target.subjectId}`;

function logEntry(
  t: ReactionTrigger,
  d: {
    reaction: ReactionDeclaration;
    write: PlannedWrite;
    cause: DecidedWrite["cause"];
  },
  outcome: ReactionLogEntry["outcome"],
  code: ReactionLogCode,
  reason: string,
  detail?: string | null,
  proposalId?: string
): ReactionLogEntry {
  return {
    reactionId: d.reaction.id,
    outcome,
    code,
    reason,
    detail: detail ?? null,
    userId: d.write.ownerUserId || t.userId,
    sourceTransitionId: t.transitionId,
    source: subjectOf(t),
    target: targetOf(d.write),
    to: d.write.to,
    chainId: d.cause.chainId,
    depth: d.cause.depth,
    proposalId: proposalId ?? null,
    sessionId:
      d.write.target.subjectType === "focus_session"
        ? d.write.target.subjectId
        : (t.sessionId ?? null),
    workspaceId: t.workspaceId ?? null,
  };
}

/**
 * A PERSON'S LATER MOVE WINS. The job may run long after its fact (an hour of
 * retries), and its plan reads the target as it stands now: when a person set
 * what the plan read after the fact happened, the rule is overtaken, for good.
 * An agent's or the system's later move is no such word: the plan acts on it.
 */
async function overtakenByAPerson(
  since: string,
  write: PlannedWrite
): Promise<boolean> {
  if (!isPlannedMove(write) || write.expectedFrom === null) return false;
  return personSetSince(db, {
    ...write.target,
    value: write.expectedFrom,
    since,
  });
}

/** Apply (or propose) one decided write; never throws for a refusal. */
async function applyOne(
  t: ReactionTrigger,
  d: DecidedWrite,
  attempt: ReactionJobAttempt | undefined
): Promise<
  ReactionEffectOutcome | { status: "needs_proposal" | "effect_unavailable" }
> {
  const effect = reactionEffectOf(d.reaction.do.effect);
  if (!effect) return { status: "effect_unavailable" };
  const ctx = {
    transition: t,
    reaction: d.reaction,
    cause: d.cause,
    ...(attempt ? { attempt } : {}),
  };
  if (d.mode === "propose") {
    if (!effect.propose) return { status: "needs_proposal" };
    return effect.propose(d.write, ctx);
  }
  return effect.apply(d.write, ctx);
}

/**
 * The job: one move (or one durable fact, R4), every rule that matches it.
 * A failed write throws after the others ran and were logged, so pg-boss
 * retries it; a write that already landed is then `unchanged` (its
 * compare-and-set no longer matches, or the act's own key holds), so a retry
 * never moves or sends anything twice, and a skip an earlier try logged is
 * not logged again. Past {@link REACTION_KEYS_HOLD_MS} those keys may be gone:
 * a retry then runs only what the log says is left. `attempt`: which try this
 * is, as pg-boss counts it (the worker passes its job's metadata); an effect
 * that must act on its LAST try reads it (`ReactionEffectContext.attempt`).
 */
export async function handleReactions(
  data: ReactionsJobData,
  attempt?: ReactionJobAttempt
): Promise<ReactionsJobResult> {
  const result: ReactionsJobResult = { applied: 0, proposed: 0, skipped: 0 };
  const heard: HeardTrigger | null = data.eventId
    ? await readFact(data.eventId)
    : data.bornProposalId
      ? await readBornReceipt(data.bornProposalId)
      : data.transitionId
        ? await readTransition(data.transitionId)
        : null;
  if (!heard) return result;
  const { t } = heard;
  const all = await listReactions();
  const left =
    attempt &&
    attempt.retryCount > 0 &&
    Date.now() - Date.parse(heard.at) >= REACTION_KEYS_HOLD_MS
      ? await reactionsLeftBy(db, t.transitionId, new Date(heard.at))
      : null;
  const matching = all.filter(
    (r) =>
      (isReactionFact(t) ? factReactionMatches(r, t) : reactionMatches(r, t)) &&
      (!left || left.rule(r.id))
  );
  if (matching.length === 0) return result;

  const log: ReactionLogEntry[] = [];
  const planned: Array<{
    reaction: ReactionDeclaration;
    writes: PlannedWrite[];
  }> = [];
  /** A rule with nothing planned: said once per move. */
  const unplanned = (
    reaction: ReactionDeclaration,
    code: "effect_unavailable" | "failed",
    detail: string
  ) =>
    log.push({
      reactionId: reaction.id,
      outcome: "skipped",
      code,
      reason: reactionReason(code, null),
      detail,
      userId: t.userId,
      sourceTransitionId: t.transitionId,
      source: subjectOf(t),
      target: null,
      to: null,
      chainId: t.cause?.chainId ?? t.transitionId,
      depth: (t.cause?.depth ?? 0) + 1,
      workspaceId: t.workspaceId ?? null,
    });
  const notRun = (effect: string) => {
    result.unavailable = [...(result.unavailable ?? []), effect];
  };
  // One rule's failure is its own: the others act, then the job fails so the
  // failed one is tried again (what already acted finds nothing to do).
  let failure: unknown = null;
  for (const reaction of matching) {
    const effect = reactionEffectOf(reaction.do.effect);
    if (!effect) {
      // Nothing can be planned without its door.
      if (reaction.enabled) notRun(reaction.do.effect);
      unplanned(
        reaction,
        "effect_unavailable",
        `effect ${reaction.do.effect} not registered`
      );
      continue;
    }
    if (isReactionFact(t) && !effect.planFact) {
      // A move's effect reads a move's statuses: a fact has none.
      if (reaction.enabled) notRun(reaction.do.effect);
      unplanned(
        reaction,
        "effect_unavailable",
        `effect ${reaction.do.effect} does not act on a fact`
      );
      continue;
    }
    try {
      const writes = isReactionFact(t)
        ? await effect.planFact!(t, reaction)
        : await effect.plan(t, reaction);
      planned.push({
        reaction,
        writes: left
          ? writes.filter((w) => left.write(reaction.id, targetOf(w)))
          : writes,
      });
    } catch (err) {
      failure = err;
      unplanned(
        reaction,
        "failed",
        err instanceof Error ? err.message : String(err)
      );
      logger.warn(
        { err, reactionId: reaction.id, transitionId: t.transitionId },
        "reaction could not be planned — the job is retried"
      );
    }
  }

  // Only a reaction's cause names a rule; an automation's names none here.
  const ruleId =
    t.cause && isReactionCause(t.cause) ? t.cause.reactionId : undefined;
  const causedBy = ruleId ? (all.find((r) => r.id === ruleId) ?? null) : null;
  // THE dispatcher, shared with the automation matcher (R2).
  const { decided, skipped } = decideDispatch({
    cause: t.cause ?? null,
    reactions: { source: t, planned, causedBy },
  }).reactions;
  for (const s of skipped) {
    log.push(logEntry(t, s, "skipped", s.code, s.reason, s.detail));
  }

  const unverified = isReactionFact(t) && t.unverified === true;
  for (const d of decided) {
    try {
      const out = (await overtakenByAPerson(heard.at, d.write))
        ? {
            status: "moved_meanwhile" as const,
            detail: `a person set it to ${d.write.expectedFrom} after this happened`,
          }
        : await applyOne(t, d, attempt);
      switch (out.status) {
        case "applied":
          result.applied++;
          log.push(
            logEntry(
              t,
              d,
              "applied",
              "applied",
              d.write.say.applied,
              `${subjectOf(t)} -> ${happenedOf(t)}`
            )
          );
          break;
        case "proposed":
          result.proposed++;
          log.push(
            logEntry(
              t,
              d,
              "proposed",
              "proposed",
              reactionReason("proposed", d.write.say.name, { unverified }),
              `-> ${d.write.to} (${d.write.toCategory})`,
              out.proposalId
            )
          );
          break;
        case "unchanged":
          break;
        case "moved_meanwhile":
        case "refused":
          log.push(
            logEntry(
              t,
              d,
              "skipped",
              out.status,
              reactionReason(out.status, d.write.say.name),
              out.detail
            )
          );
          break;
        case "needs_proposal":
        case "effect_unavailable":
          log.push(
            logEntry(
              t,
              d,
              "skipped",
              out.status,
              reactionReason(out.status, d.write.say.name, { unverified }),
              out.status === "needs_proposal"
                ? `-> ${d.write.to} (${d.write.toCategory}); effect ${d.reaction.do.effect} has no propose`
                : `effect ${d.reaction.do.effect} not registered`
            )
          );
          break;
      }
    } catch (err) {
      failure = err;
      log.push(
        logEntry(
          t,
          d,
          "skipped",
          "failed",
          reactionReason("failed", d.write.say.name),
          err instanceof Error ? err.message : String(err)
        )
      );
      logger.warn(
        { err, reactionId: d.reaction.id, transitionId: t.transitionId },
        "reaction failed — the job is retried"
      );
    }
  }
  result.skipped = log.filter((l) => l.outcome === "skipped").length;
  try {
    await recordReactionOutcomes(
      db,
      attempt && attempt.retryCount > 0
        ? await withoutLoggedSkips(db, t.transitionId, log)
        : log
    );
  } catch (err) {
    // The log is history: a failed append never undoes or repeats a move.
    logger.warn(
      { err, transitionId: t.transitionId },
      "reaction log append failed"
    );
  }
  if (failure) throw failure;
  return result;
}

/**
 * THE queue's handler. A rule whose effect this process does not hold fails
 * the job, once every other rule has acted: it is retried until the effect is
 * there, and one that never is ends as a failed job. Finished, the reaction
 * would be lost with one line in the log.
 */
export async function workReactionsJob(
  job: Pick<
    PgBoss.JobWithMetadata<ReactionsJobData>,
    "data" | "retryCount" | "retryLimit"
  >
): Promise<ReactionsJobResult> {
  const result = await handleReactions((job.data ?? {}) as ReactionsJobData, {
    retryCount: job.retryCount,
    retryLimit: job.retryLimit,
  });
  if (result.unavailable) {
    throw new Error(
      `reactions: no effect registered for ${result.unavailable.join(", ")}`
    );
  }
  return result;
}

/**
 * Does some rule listen to this move? The built-ins are matched exactly (their
 * WHEN is static); a declared rule by its subject type (a source listing `"*"`
 * hears every move). A move no rule hears queues no job: the retire rules
 * hear only the subject types that can retire (an entity, a slot).
 */
function someRuleListens(payload: {
  subjectType: string;
  data?: Record<string, unknown>;
}): boolean {
  const d = payload.data ?? {};
  if (typeof d.to !== "string" || typeof d.category !== "string") return false;
  const move = {
    subjectType: payload.subjectType as TransitionSubjectType,
    to: d.to,
    category: d.category as AnyTransitionPayload["category"],
    // The WHEN's kind, own-lifecycle and not-from filters, so another kind's
    // or a role's move, or one between two closed options, queues no job for
    // a rule that skips it.
    profileSlug: typeof d.profileSlug === "string" ? d.profileSlug : null,
    role: typeof d.role === "string" ? d.role : null,
    fromCategory:
      typeof d.fromCategory === "string"
        ? (d.fromCategory as AnyTransitionPayload["category"])
        : null,
  };
  return (
    BUILT_IN_REACTIONS.some((r) => reactionMatches(r, move)) ||
    someDeclaredRuleHears(move.subjectType)
  );
}

/** What a rule's WHEN reads of a fact on the emit path. */
const factOf = (payload: {
  subjectType: string;
  action: string;
  origin?: "sync" | "merge";
  observationType?: string;
  observationContext?: {
    podActs?: true;
    trust?: string | null;
    waitRef?: string | null;
  };
  data?: Record<string, unknown>;
}) => ({
  // An outside fact names its own type (`SideEffectPayload.observationType`).
  type:
    payload.observationType ??
    `${payload.subjectType}.${payload.action}.completed`,
  origin: payload.origin,
  podActs:
    payload.observationType !== undefined &&
    actedOnByPod(payload.observationType, {
      ...payload.observationContext,
      data: payload.data,
    })
      ? (true as const)
      : undefined,
  data: payload.data,
});

/** Each `onlyIf` a rule may name, and its ONE indexed read. */
const ONLY_IF: Record<
  NonNullable<ReactionFactWhen["onlyIf"]>,
  (subject: { subjectType: string; subjectId: string }) => Promise<boolean>
> = {
  named_in_a_room: async (subject) => {
    const item = namedItemOf(subject);
    return item !== null && isNamedInARoom(item);
  },
};

/**
 * Is there a job to queue: does some rule that hears the fact name no `onlyIf`,
 * or one that holds? A failed read throws: the fact stays owed and is retried.
 */
async function someRuleHasWork(
  payload: Parameters<typeof factOf>[0] & { subjectId: string },
  whens: readonly ReactionFactWhen[]
): Promise<boolean> {
  if (someDeclaredRuleHearsFact(factOf(payload).type)) return true;
  for (const w of whens) {
    if (!w.onlyIf || (await ONLY_IF[w.onlyIf](payload))) return true;
  }
  return false;
}

/**
 * A DURABLE fact some rule listens to (R4): THE outbox delivery of a fact
 * owed in full (`owedDelivery: "full"`, set only by that delivery; the
 * door's older emit carries `durable` and the same `eventId` but never it),
 * of a type the catalog lets a rule listen to, matched by a rule. A move is
 * never one (its own path above); a fact in shadow never reaches this
 * reactor, by either emit.
 */
function isHeardFact(
  payload: Parameters<typeof factOf>[0] & {
    durable?: boolean;
    owedDelivery?: "full" | "shadow" | "signal" | "log";
    eventId?: string | null;
  }
): boolean {
  return (
    payload.action !== "transition" &&
    payload.durable === true &&
    payload.owedDelivery === "full" &&
    typeof payload.eventId === "string" &&
    someRuleHearsFact(factOf(payload))
  );
}

/** THE one job of a fact: a second send of the same fact is no second job. */
export async function queueFactReactions(
  eventId: string,
  boss: Pick<ReturnType<typeof getBoss>, "send">,
  afterSeconds = 0
): Promise<void> {
  await boss.send(REACTIONS_QUEUE, { eventId } satisfies ReactionsJobData, {
    singletonKey: `reaction:fact:${eventId}`,
    singletonSeconds: REACTION_FACT_DEDUP_SECONDS,
    ...(afterSeconds > 0 ? { startAfter: afterSeconds } : {}),
  });
}

/**
 * Every move, and every durable fact (R4), some rule listens to: sent to the
 * queue (off the emit path), where the job decides. A redelivered move or
 * fact is one job, not two: the key is the move's id, or the fact's.
 */
export const reactionsReactor: Reactor = {
  id: "reactions",
  // Outside facts too: a rule names their family, and an unverified one only
  // proposes (`decideDispatch`).
  observations: true,
  match: (payload) =>
    (payload.action === "transition" && someRuleListens(payload)) ||
    isHeardFact(payload),
  async handler(payload, { boss }) {
    if (isHeardFact(payload)) {
      const eventId = payload.eventId!;
      const whens = builtInFactWhens(factOf(payload));
      if (!(await someRuleHasWork(payload, whens))) return;
      await queueFactReactions(
        eventId,
        boss,
        Math.max(0, ...whens.map((w) => w.afterSeconds ?? 0))
      );
      return;
    }
    // The move's own id (the outbox key; the event row's id is the same).
    const transitionId =
      typeof payload.data?.transitionId === "string"
        ? payload.data.transitionId
        : (payload.eventId ?? null);
    if (!transitionId) return;
    await boss.send(
      REACTIONS_QUEUE,
      { transitionId } satisfies ReactionsJobData,
      {
        singletonKey: `reaction:${transitionId}`,
        singletonSeconds: REACTION_FACT_DEDUP_SECONDS,
      }
    );
  },
};

/**
 * A receipt born `auto_approved` (an agent's write a rule let through, a
 * person's recorded write): its insert owes no transition, so its door calls
 * this after the insert, and the rules that listen to an `auto_approved`
 * proposal (pod default 3) run on it like on any approval. Delayed a little
 * (`startAfter`): a receipt is filed as the write is granted, and the job
 * reads it again, acting only while it still stands `auto_approved` (a write
 * that failed has moved it to `approval_failed`). Best-effort: never throws.
 */
export const RECEIPT_REACTIONS_DELAY_S = 15;

export async function queueReceiptReactions(proposalId: string): Promise<void> {
  if (
    !BUILT_IN_REACTIONS.some((r) =>
      reactionMatches(r, {
        subjectType: "proposal",
        to: "auto_approved",
        category: "done",
      })
    ) &&
    !someDeclaredRuleHears("proposal")
  ) {
    return;
  }
  try {
    await getBoss().send(
      REACTIONS_QUEUE,
      { bornProposalId: proposalId } satisfies ReactionsJobData,
      {
        singletonKey: `reaction:born:${proposalId}`,
        singletonSeconds: REACTION_FACT_DEDUP_SECONDS,
        startAfter: RECEIPT_REACTIONS_DELAY_S,
      }
    );
  } catch (err) {
    logger.warn(
      { err, proposalId },
      "receipt reactions not queued — its outcomes stay as they are"
    );
  }
}

let registered = false;

/**
 * Register the reactor. Called by apps/api's side-effect-reactors starter, in
 * EVERY process role: the reactor runs where the move is appended, and an
 * API-only process appends moves too. Idempotent.
 */
export function registerReactionsReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(reactionsReactor);
}
