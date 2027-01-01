/**
 * THE EFFECTS a reaction applies: one per `ReactionDo` key, each planning its
 * writes (read only) and applying ONE write through the target's OWN door —
 * never a raw UPDATE (tripwire `reactions-apply-through-doors`). The worker
 * (`workers/reactions.ts`) runs the guards between the plan and the apply.
 *
 * An effect whose door lives in @synap/api (the done door of an outcome) is
 * registered at boot by apps/api (`registerReactionEffect`), the pattern of
 * `registerHoldResumeFollowUp`. Unfilled, the worker writes nothing, logs
 * `effect_unavailable` and fails the job, which is retried: never a guess.
 */
import {
  HoldRefusedError,
  db,
  eq,
  focusSessions,
  setSessionStatus,
} from "@synap/database";
import { dispatchLifecycleTransition } from "@synap/events";
import {
  deriveSlotKeys,
  isOwedByYouIn,
  newestOwedFirst,
  type SlotFacts,
} from "@synap-core/types/units";
import {
  TRANSITION_SUBJECT_TYPES,
  holdWaitMovesRef,
  type AnyTransitionPayload,
  type Hold,
  type TransitionCause,
  type TransitionSubjectType,
} from "@synap-core/types/lifecycle";
import type {
  PlannedWrite,
  ReactionDeclaration,
  ReactionDo,
  ReactionEffectKey,
  ReactionFact,
  ReactionTrigger,
} from "./reactions.js";

/** What applying (or proposing) one write did. */
export type ReactionEffectOutcome =
  | { status: "applied"; transitionIds: string[] }
  | { status: "proposed"; proposalId: string }
  /** Already where the write would put it: nothing to do, nothing logged. */
  | { status: "unchanged" }
  /** The compare-and-set found another status: a person's move wins. */
  | { status: "moved_meanwhile"; detail: string }
  /** The target's door refused it; `detail` is the door's own message. */
  | { status: "refused"; detail: string };

export interface ReactionEffectContext {
  /**
   * What fired the rule: a move, or a durable fact (R4). An effect reads
   * only what both carry (`transitionId`, the subject, `workspaceId`,
   * `occurredAt`, `cause`) unless it plans moves only.
   */
  transition: ReactionTrigger;
  reaction: ReactionDeclaration;
  cause: TransitionCause;
  /**
   * Which try of the reactions job this is, as pg-boss itself counts it
   * ({@link ReactionJobAttempt}). Absent: nothing retries this call (a
   * direct call, not the queue's worker), so it is the last try.
   */
  attempt?: ReactionJobAttempt;
}

/**
 * The reactions job's try, read off pg-boss's own job row (the worker works
 * the queue `includeMetadata`): `retryCount` retries already happened
 * (0 on the first try; pg-boss adds one each time it hands the job out again,
 * a crash's or an expiry's redelivery included), and pg-boss retries a failed
 * try while `retryCount < retryLimit`. THE one source for "is this the last
 * try": never a count of log rows, which a lost write or a crash leaves short.
 */
export interface ReactionJobAttempt {
  retryCount: number;
  retryLimit: number;
}

/** Is this the job's last try (pg-boss will not retry a failure)? Pure. */
export function isLastReactionTry(
  attempt: ReactionJobAttempt | undefined
): boolean {
  return !attempt || attempt.retryCount >= attempt.retryLimit;
}

export interface ReactionEffect {
  key: ReactionEffectKey;
  /** The writes this move asks for, read only. Empty: nothing to do. */
  plan(
    transition: AnyTransitionPayload,
    reaction: ReactionDeclaration
  ): Promise<PlannedWrite[]>;
  /**
   * The writes a durable fact asks for (R4), read only. Only an effect that
   * acts on an explicit target has it (`targetedReactionEffect`): a fact has
   * no `from` or `to` for a move's effect to read. Absent: a fact rule
   * naming this effect plans nothing, logged.
   */
  planFact?(
    fact: ReactionFact,
    reaction: ReactionDeclaration
  ): Promise<PlannedWrite[]>;
  /** Apply ONE write through the target's door, compare-and-set from `expectedFrom`. */
  apply(
    write: PlannedWrite,
    ctx: ReactionEffectContext
  ): Promise<ReactionEffectOutcome>;
  /**
   * File the write as a proposal (D3: a move into done or lost). Absent: such
   * a write is skipped `needs_proposal`, never applied.
   */
  propose?(
    write: PlannedWrite,
    ctx: ReactionEffectContext
  ): Promise<ReactionEffectOutcome>;
}

// ── Explicit targets (R3): one effect, shared by reactions and Waits ────

/**
 * What an effect acts on, named EXPLICITLY (R3): a reaction's via resolves it
 * ({@link targetsOfVia}), a Wait names it (`then.target`, else its subject).
 * The effect never derives it from the move that fired it, so the same
 * effect serves both.
 */
export type EffectTarget =
  | MovableTarget
  /** An automation: it can be told about, no status door moves it. */
  | { subjectType: "automation"; subjectId: string }
  /** An automation's run: it can be told about, no status door moves it. */
  | { subjectType: "automation_run"; subjectId: string }
  /** An API key: it can be told about, no status door moves it. */
  | { subjectType: "apiKey"; subjectId: string };

/** A target a status door moves. */
export interface MovableTarget {
  subjectType: TransitionSubjectType;
  subjectId: string;
}

/**
 * The targets a via names for this move, for the explicit-target effects.
 * Only `subject` (the thing that moved) is theirs: the other vias belong to
 * the effects that walk them (`outcome_ref`, `slot_stage`, `run_session`,
 * `relation`), so an explicit-target effect behind one of them has no
 * target. Pure.
 */
export function targetsOfVia(
  t: { subjectType: string; subjectId: string },
  via: ReactionDeclaration["via"]
): EffectTarget[] {
  if (
    via.link === "subject" &&
    (t.subjectType === "automation" ||
      t.subjectType === "automation_run" ||
      t.subjectType === "apiKey")
  )
    return t.subjectId
      ? [{ subjectType: t.subjectType, subjectId: t.subjectId }]
      : [];
  // A fact's subject may be something no door moves (a message): no target.
  const subjectType = (TRANSITION_SUBJECT_TYPES as readonly string[]).includes(
    t.subjectType
  )
    ? (t.subjectType as TransitionSubjectType)
    : null;
  return via.link === "subject" && t.subjectId && subjectType
    ? [{ subjectType, subjectId: t.subjectId }]
    : [];
}

/** The parameters of one explicit-target effect, read off its `do`. */
export type EffectParams<K extends ReactionEffectKey> = Omit<
  Extract<ReactionDo, { effect: K }>,
  "effect"
>;

/**
 * An explicit-target effect: what it would write for ONE target (read only;
 * `null` = nothing to do there), and how one write is applied through the
 * target's door. {@link targetedReactionEffect} makes it a reaction's
 * effect; the Waits evaluator calls the same plan and apply for a Wait's
 * `then` (registered through the Waits seam).
 */
export interface TargetedEffect<K extends ReactionEffectKey> {
  key: K;
  planFor(
    target: EffectTarget,
    params: EffectParams<K>,
    source: { reaction: ReactionDeclaration; transition: ReactionTrigger }
  ): Promise<PlannedWrite | null>;
  apply: ReactionEffect["apply"];
  propose?: ReactionEffect["propose"];
}

/**
 * A reaction's effect from an explicit-target one: the via names the
 * targets, each is planned on its own. A rule whose `do` is another effect,
 * or whose via names no target, plans nothing (logged by nobody: an empty
 * plan is "nothing to do").
 */
export function targetedReactionEffect<K extends ReactionEffectKey>(
  e: TargetedEffect<K>
): ReactionEffect {
  // A move and a durable fact (R4) plan the same way: the via names the
  // target, the effect reads it.
  async function planTargets(
    t: ReactionTrigger,
    reaction: ReactionDeclaration
  ): Promise<PlannedWrite[]> {
    if (reaction.do.effect !== e.key) return [];
    // The rule's own parameters: its `do` without the effect's name.
    const params: Record<string, unknown> = { ...reaction.do };
    delete params.effect;
    const writes: PlannedWrite[] = [];
    for (const target of targetsOfVia(t, reaction.via)) {
      const w = await e.planFor(target, params as unknown as EffectParams<K>, {
        reaction,
        transition: t,
      });
      if (w) writes.push(w);
    }
    return writes;
  }
  return {
    key: e.key,
    plan: planTargets,
    planFact: planTargets,
    apply: e.apply,
    ...(e.propose ? { propose: e.propose } : {}),
  };
}

const effects = new Map<ReactionEffectKey, ReactionEffect>();

/** Fill an effect's slot (apps/api at boot for the api-side doors). */
export function registerReactionEffect(effect: ReactionEffect): void {
  effects.set(effect.key, effect);
}

export function reactionEffectOf(
  key: ReactionEffectKey
): ReactionEffect | null {
  return effects.get(key) ?? null;
}

/** Tests only. */
export function resetReactionEffectsForTests(): void {
  effects.clear();
  registerReactionEffect(pauseSessionEffect);
}

// ── pause_session: default 4, "a run that stops early goes to Needs you" ──

type StoredSlot = SlotFacts & {
  key?: string | null;
  label?: string | null;
  owedSince?: string | null;
};

/**
 * The slot the session now waits on the person for: the newest one it owes
 * them (the run's "Continue at <stage>?" ask, a stage-end ask, a question).
 * Pure. Null when it owes them nothing: then nobody waits on the person.
 */
export function slotTheRunWaitsOn(
  slots: readonly StoredSlot[]
): { key: string; label: string } | null {
  const keys = deriveSlotKeys(slots);
  const [newest] = slots
    .map((slot, at) => ({ slot, key: keys[at] }))
    .filter(({ slot, key }) => key && slot && isOwedByYouIn(slot, slots))
    .sort((a, b) => newestOwedFirst(a.slot, b.slot));
  return newest
    ? { key: newest.key!, label: newest.slot.label || newest.key! }
    : null;
}

/**
 * Run → `waiting_on_you` ⇒ its session pauses, held on the person until they
 * answer the slot the run waits on (`answer:<session>/<slot>`): the session
 * then reads "waits on you", and the hold-resume reactor resumes it once the
 * answer lands (`waitHoldsMet`). The ask itself is already in Needs you (an
 * owed slot, `raiseRunAsk`); this adds the session's own state.
 */
export const pauseSessionEffect: ReactionEffect = {
  key: "pause_session",
  async plan(t) {
    if (t.subjectType !== "playbook_run" || !t.sessionId) return [];
    const [s] = await db
      .select({
        id: focusSessions.id,
        status: focusSessions.status,
        userId: focusSessions.userId,
        title: focusSessions.title,
        goal: focusSessions.goal,
        expectedOutputs: focusSessions.expectedOutputs,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, t.sessionId))
      .limit(1);
    // Only a session at work is paused: one already paused (a gate, another
    // hold), ended or not started is left where it stands.
    if (!s || s.status !== "active") return [];
    const slot = slotTheRunWaitsOn(
      Array.isArray(s.expectedOutputs) ? s.expectedOutputs : []
    );
    if (!slot) return [];
    const name = s.title || s.goal;
    const hold: Hold = {
      on: "person",
      reason: `The run stopped and waits on you: ${slot.label}.`,
      until: {
        moves: holdWaitMovesRef({
          kind: "answer",
          sessionId: s.id,
          slot: slot.key,
        }),
      },
    };
    return [
      {
        target: { subjectType: "focus_session", subjectId: s.id },
        to: "paused",
        toCategory: "paused",
        expectedFrom: s.status,
        ownerUserId: s.userId,
        detail: { slotKey: slot.key, hold },
        say: {
          name,
          applied: `Paused \u201c${name}\u201d: its run stopped and waits on your answer to \u201c${slot.label}\u201d.`,
        },
      },
    ];
  },
  async apply(write, ctx) {
    try {
      const { rows, transitions } = await setSessionStatus(db, {
        sessionId: write.target.subjectId,
        from: write.expectedFrom as "active",
        to: "paused",
        actor: { kind: "system" },
        reason: (write.detail.hold as Hold).reason ?? null,
        hold: write.detail.hold as Hold,
        cause: ctx.cause,
      });
      if (rows.length === 0) {
        return {
          status: "moved_meanwhile",
          detail: `focus_session no longer ${write.expectedFrom}`,
        };
      }
      for (const t of transitions) {
        await dispatchLifecycleTransition(t.transitionId);
      }
      return transitions.length > 0
        ? {
            status: "applied",
            transitionIds: transitions.map((t) => t.transitionId),
          }
        : { status: "unchanged" };
    } catch (err) {
      if (err instanceof HoldRefusedError) {
        return { status: "refused", detail: err.message };
      }
      throw err;
    }
  },
};

registerReactionEffect(pauseSessionEffect);
