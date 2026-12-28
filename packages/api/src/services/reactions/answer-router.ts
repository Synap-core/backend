/**
 * THE QUESTION KINDS, THE ASK AND THE ANSWER ROUTER (reactions plan R5c).
 *
 * Before: four reactors on the answer's event, each recognizing "its"
 * question its own way (a slot kind, a label string compared by hand), and a
 * fifth on a run's move that asked one. Now ONE registry keyed on the
 * question KIND ({@link QUESTION_KINDS}): each kind says, in one place, which
 * answered slots are its questions, what it does with the answer, and (when a
 * rule asks it) whether to ask and how. Two built-in rules use it
 * (`@synap/jobs` reactions):
 *
 *   - `builtin:answer-reaches-its-question`: the `slot_answered` fact (owed in
 *     full by the answer door, `answer-slot.ts`) → `route_answer` → the kinds
 *     that recognize the answered slot act on it ({@link routeAnswer});
 *   - `builtin:blocked-run-asks-you`: a run moved to `blocked` → `ask` with
 *     `question: "run_blocked"` → that kind asks its person
 *     ({@link askQuestion}).
 *
 * Both are ACTS (`kind: "act"`): they move no status themselves; the kind's
 * own doors do (the run doors, the agent link, the pod-care runner).
 *
 * THE ANSWER STILL STANDS. The fact is a copy of the answer as it was given;
 * by the time its job runs the person may have answered again (a correction)
 * or the slot been retired. Before ANY kind acts, the router re-reads the
 * slot ({@link answerStillStands}) and acts only when its stored answer is
 * still THIS one (same `answeredAt`, the answer's identity, the same check
 * pod-care's `appliedAnswerAt` makes) and the slot is not retired. Anything
 * else is a terminal no-op (`moved_meanwhile`): the newer answer's own fact
 * carries it, and a retried or reordered job never applies a stale value to
 * the runs or agents of a card nobody answered that way.
 *
 * FAULTS. What the router sees fail (a kind, the stand-check, the read of
 * the session it plans on) is classified by THE refusal walk
 * (`refusalCodeInCause`, the code set the Hub maps to HTTP):
 *   - a kind's REFUSAL (a refusal code in its cause chain) is final: logged,
 *     and the rule's log says it could not act (`refused`), as before;
 *   - anything else is a PASSING fault (a database blip, a lost connection):
 *     the effect throws ({@link AnswerNotActedYetError}), so the reactions job
 *     fails and pg-boss retries it. A retry re-checks that the answer still
 *     stands and runs the kinds again: each kind is safe to run twice (its
 *     own compare-and-set: a run taken back only from `blocked` or `failed`,
 *     a template link only where there is none, pod-care's
 *     `appliedAnswerAt`), so a kind that already acted finds nothing to do
 *     (`unchanged`: no row, and the earlier `failed` row stays the log's
 *     word; nothing claims an act this try did not do);
 *   - on the LAST try, a passing fault is final too: logged, the rule's log
 *     says `refused`, and the session's owner gets ONE notice
 *     (`session.answer_not_acted`). "The last try" is pg-boss's own count,
 *     off the job's row (`ReactionEffectContext.attempt`:
 *     `retryCount >= retryLimit`), never the rule's `failed` log rows, which
 *     a lost append, an early throw or a redelivery leaves short.
 * NOT COVERED HERE (the effect-contract PR, approved to start after 23 Dec,
 * gives exhausted retries a pod signal): a fault the router never sees on
 * the last try (the reactions job's own reads before any effect plans:
 * `readFact`, `listReactions`; a crash or an expiry ON the last try), and
 * the notice write itself failing ({@link raiseAnswerNotActed} logs it and
 * goes on). In those cases pg-boss ends the job `failed` and the person is
 * not told.
 * An ask that throws (it could not reach the person) fails the job, which
 * pg-boss retries; one that was asked is never asked again for the same move
 * (`once-per-fact.ts`).
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import { createLogger } from "@synap-core/core";
import { db, eq, focusSessions } from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  isLastReactionTry,
  targetedReactionEffect,
  type EffectTarget,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import {
  isReactionFact,
  type ReactionFact,
  type ReactionTrigger,
} from "@synap/jobs/utils/reactions.js";
import { readEffectTarget } from "./effect-targets.js";
import { oncePerFact } from "./once-per-fact.js";
import { refusalCodeInCause } from "../../utils/trpc-cause-code.js";
import { NotificationService } from "../../notifications/NotificationService.js";
import { findSlotIndex } from "../focus-sessions/slot-keys.js";
import { runBlockedQuestion } from "../runs/run-blocked-ask.js";
import { chooseAgentQuestion } from "../agent-dispatch/redispatch-on-choice.js";
import { agentTemplateQuestion } from "../agent-templates/self-heal.js";
import { podCareQuestion } from "../pod-care/index.js";

const logger = createLogger({ module: "reactions/answer-router" });

/** An answered question, as the `slot_answered` fact carries it. */
export interface AnsweredQuestion {
  sessionId: string;
  /** The answered slot's label, as it was asked. */
  expectedLabel: string;
  /** The answered slot's kind; null when it has none. */
  kind: string | null;
  /**
   * The typed answer (`SlotAnswerValue`, already redacted at the parse), or
   * null for a plain free-text answer.
   */
  value: unknown;
  /** Who answered (`answeredBy`), else the fact's own user. */
  answeredBy: string | null;
  /**
   * When it was answered: the answer's identity. The router acts only while
   * the slot's stored answer still has it ({@link answerStillStands}); null
   * (a fact without it) never acts.
   */
  answeredAt: string | null;
}

/** One question kind: how it is recognized, answered and asked. */
export interface QuestionKind {
  /** The kind: the router's key, and an `ask` rule's `question`. */
  key: string;
  /**
   * Is this answered slot one of this kind's questions, with an answer it can
   * act on? Pure: THE one place the kind's question is recognized.
   */
  recognizes?(answered: AnsweredQuestion): boolean;
  /**
   * Act on the answer through the kind's own doors. `false`: nothing to do.
   * MUST be safe to run twice on the same answer: a passing fault (its own,
   * or a sibling kind's) retries the whole answer. A throw carrying a refusal
   * code is final; any other throw is retried (see the header).
   */
  answer?(answered: AnsweredQuestion): Promise<boolean>;
  /**
   * Is there anything to ask about this target now? Read only. Returns what
   * {@link QuestionKind.ask} needs, or null.
   */
  planAsk?(
    target: EffectTarget,
    trigger: ReactionTrigger
  ): Promise<Record<string, unknown> | null>;
  /**
   * Ask, through the kind's own ask door. `false`: nothing to ask. Throws when
   * the question could not be asked, so the job is retried.
   */
  ask?(input: Record<string, unknown>): Promise<boolean>;
}

/** THE registry of question kinds, by key. */
export const QUESTION_KINDS: readonly QuestionKind[] = [
  runBlockedQuestion,
  chooseAgentQuestion,
  agentTemplateQuestion,
  podCareQuestion,
];

/** The kind of this key, or null. */
export function questionKindNamed(key: string): QuestionKind | null {
  return QUESTION_KINDS.find((k) => k.key === key) ?? null;
}

/** The kinds that recognize this answered slot (most often one). Pure. */
export function questionKindsOf(answered: AnsweredQuestion): QuestionKind[] {
  return QUESTION_KINDS.filter(
    (k) => k.answer && k.recognizes?.(answered) === true
  );
}

/** The answered question a `slot_answered` fact carries, or null. Pure. */
export function answeredQuestionOf(
  fact: ReactionFact
): AnsweredQuestion | null {
  const d = fact.data;
  const sessionId =
    typeof d.sessionId === "string" ? d.sessionId : fact.subjectId;
  if (!sessionId || typeof d.expectedLabel !== "string") return null;
  return {
    sessionId,
    expectedLabel: d.expectedLabel,
    kind: typeof d.kind === "string" ? d.kind : null,
    value: d.value ?? null,
    answeredBy:
      typeof d.answeredBy === "string" && d.answeredBy
        ? d.answeredBy
        : fact.userId || null,
    answeredAt:
      typeof d.answeredAt === "string" && d.answeredAt ? d.answeredAt : null,
  };
}

/**
 * Is this the answer the slot holds NOW? Pure: the slot exists, is not
 * retired, and its stored answer has this `answeredAt` (pod-care's
 * applied-once check, `appliedAnswerAt === answer.answeredAt`, on the same
 * identity). A corrected answer, a withdrawn card or a retired slot: no.
 */
export function slotHoldsAnswer(
  slot: ExpectedOutput | null | undefined,
  answeredAt: string | null
): boolean {
  return (
    !!slot &&
    !!answeredAt &&
    slot.retiredAt == null &&
    slot.answer?.answeredAt === answeredAt
  );
}

/** {@link slotHoldsAnswer}, on the session's slot as it is stored now. */
export async function answerStillStands(
  answered: AnsweredQuestion
): Promise<boolean> {
  if (!answered.answeredAt) return false;
  const session = await db.query.focusSessions.findFirst({
    columns: { expectedOutputs: true },
    where: eq(focusSessions.id, answered.sessionId),
  });
  const outputs = (session?.expectedOutputs ?? []) as ExpectedOutput[];
  const slot =
    outputs[findSlotIndex(outputs, answered.expectedLabel, (o) => !!o)];
  return slotHoldsAnswer(slot, answered.answeredAt);
}

/** A kind's failure, as the router classifies it. */
export interface KindFailure {
  key: string;
  err: unknown;
}

/**
 * THE ANSWER ROUTER: hand the answer to each named kind's own code. Never
 * throws: a kind that fails is logged and classified by THE refusal walk
 * (`refusalCodeInCause`): a refusal in `refused` (final), any other fault in
 * `transient` (worth another try).
 */
export async function routeAnswer(
  answered: AnsweredQuestion,
  kinds: readonly string[]
): Promise<{ acted: string[]; refused: string[]; transient: KindFailure[] }> {
  const acted: string[] = [];
  const refused: string[] = [];
  const transient: KindFailure[] = [];
  for (const key of kinds) {
    const kind = questionKindNamed(key);
    if (!kind?.answer) continue;
    try {
      if (await kind.answer(answered)) acted.push(key);
    } catch (err) {
      const refusal = refusalCodeInCause(err);
      if (refusal) refused.push(key);
      else transient.push({ key, err });
      logger.error(
        { err, sessionId: answered.sessionId, question: key, refusal },
        refusal
          ? "acting on the person's answer was REFUSED: the answer is recorded, nothing more runs"
          : "acting on the person's answer FAILED (a passing fault): it is tried again"
      );
    }
  }
  return { acted, refused, transient };
}

/**
 * A passing fault stopped some kind acting on the answer: thrown by the
 * effect so the reactions job fails and pg-boss tries it again.
 */
export class AnswerNotActedYetError extends Error {
  constructor(
    readonly kinds: readonly string[],
    cause: unknown
  ) {
    super(
      `could not act on the answer yet (${kinds.join(", ")}): it is tried again`,
      { cause }
    );
    this.name = "AnswerNotActedYetError";
  }
}

/**
 * The notice an answer not fully acted on raises: one per answer. Written as
 * `type: "…"` on purpose: the producer tripwire
 * (`notifications/notification-producer-allowlist.test.ts`) finds a registry
 * type's producer by its literal next to `type:` or `notificationType`.
 */
const answerNotActedNotice = { type: "session.answer_not_acted" } as const;
export const ANSWER_NOT_ACTED_NOTIFICATION_TYPE = answerNotActedNotice.type;

/** One notice per answer: its session and its time. Pure. */
function answerNotActedGroupKey(answered: AnsweredQuestion): string {
  return `${ANSWER_NOT_ACTED_NOTIFICATION_TYPE}:${answered.sessionId}:${answered.answeredAt ?? ""}`;
}

/** Tell the session's owner their answer was not fully acted on. Never throws. */
async function raiseAnswerNotActed(
  answered: AnsweredQuestion,
  ownerUserId: string,
  workspaceId: string | null,
  tries: number
): Promise<void> {
  try {
    await NotificationService.create({
      type: ANSWER_NOT_ACTED_NOTIFICATION_TYPE,
      userId: ownerUserId,
      workspaceId,
      sourceType: "session",
      sourceId: answered.sessionId,
      groupKey: answerNotActedGroupKey(answered),
      data: { expectedLabel: answered.expectedLabel, tries },
    });
  } catch (err) {
    logger.error(
      { err, sessionId: answered.sessionId },
      "the answer-not-acted notice could not be raised"
    );
  }
}

/** THE ASK of a question kind, through its own ask door. */
export async function askQuestion(
  key: string,
  input: Record<string, unknown>
): Promise<boolean> {
  const kind = questionKindNamed(key);
  if (!kind?.ask) return false;
  return kind.ask(input);
}

export const routeAnswerEffect: TargetedEffect<"route_answer"> = {
  key: "route_answer",
  async planFor(target, _params, { transition }) {
    // Only an answer: the fact of an answered slot, about its session.
    if (target.subjectType !== "focus_session") return null;
    if (!isReactionFact(transition)) return null;
    const answered = answeredQuestionOf(transition);
    if (!answered) return null;
    const kinds = questionKindsOf(answered).map((k) => k.key);
    if (kinds.length === 0) return null;
    const write = {
      kind: "act" as const,
      target,
      to: `route_answer:${kinds.join(",")}`,
      toCategory: "active" as const,
      expectedFrom: null,
      say: {
        name: "",
        applied: `Acted on your answer to “${answered.expectedLabel}”.`,
      },
    };
    let facts: Awaited<ReturnType<typeof readEffectTarget>>;
    try {
      facts = await readEffectTarget(target);
    } catch (planFault) {
      // A passing fault in the plan's read: planned anyway, so the apply
      // classifies it with the rest (retried, or on the last try given up and
      // the owner told). The owner is the fact's user: the answer door
      // answers only its session's owner's slots (`answer-slot.ts`).
      return {
        ...write,
        ownerUserId: transition.userId,
        detail: { answered, kinds, planFault },
      };
    }
    if (!facts) return null;
    return {
      ...write,
      ownerUserId: facts.ownerUserId,
      detail: { answered, kinds },
      say: { ...write.say, name: facts.name ?? "" },
    };
  },
  async apply(write, { transition, attempt }) {
    const { answered, kinds, planFault } = write.detail as {
      answered: AnsweredQuestion;
      kinds: string[];
      planFault?: unknown;
    };
    /**
     * A passing fault (see the header): thrown so pg-boss tries again, or on
     * the last try (pg-boss's own count) final, said, and the owner told.
     */
    const passingFault = async (
      failedKeys: readonly string[],
      err: unknown,
      refusedKeys: readonly string[] = []
    ) => {
      if (!isLastReactionTry(attempt)) {
        throw new AnswerNotActedYetError(failedKeys, err);
      }
      const tries = (attempt?.retryCount ?? 0) + 1;
      logger.error(
        {
          err,
          sessionId: answered.sessionId,
          expectedLabel: answered.expectedLabel,
          kinds: failedKeys,
          tries,
        },
        "acting on the person's answer FAILED on every try: given up, the owner is told"
      );
      await raiseAnswerNotActed(
        answered,
        write.ownerUserId,
        transition.workspaceId ?? null,
        tries
      );
      return {
        status: "refused" as const,
        detail: `could not act on the answer after ${tries} tries: ${[...refusedKeys, ...failedKeys].join(", ")}`,
      };
    };
    if (planFault !== undefined) return passingFault(kinds, planFault);
    // Before ANY kind acts: is this still the slot's answer? (See the header.)
    let stands: boolean;
    try {
      stands = await answerStillStands(answered);
    } catch (err) {
      return passingFault(kinds, err);
    }
    if (!stands) {
      return {
        status: "moved_meanwhile",
        detail: `the answer to “${answered.expectedLabel}” was changed or withdrawn since: not acted on`,
      };
    }
    const out = await routeAnswer(answered, kinds);
    if (out.transient.length > 0) {
      return passingFault(
        out.transient.map((f) => f.key),
        out.transient[0]!.err,
        out.refused
      );
    }
    if (out.refused.length > 0) {
      return {
        status: "refused",
        detail: `could not act on the answer: ${out.refused.join(", ")}`,
      };
    }
    // Nothing acted this try (a retry after an earlier try acted, or nothing
    // to do): `unchanged`, no row; see the header.
    return out.acted.length > 0
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const askEffect: TargetedEffect<"ask"> = {
  key: "ask",
  async planFor(target, { question }, { transition }) {
    const kind = questionKindNamed(question);
    if (!kind?.planAsk || !kind.ask) return null;
    const input = await kind.planAsk(target, transition);
    if (!input) return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    const it = facts.name ? `“${facts.name}”` : "it";
    return {
      kind: "act",
      target,
      to: `ask:${question}`,
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: { question, input },
      say: { name: facts.name ?? "", applied: `Asked you about ${it}.` },
    };
  },
  // Once per fact: asking again would replace the card, and an answer the
  // person gave while its own job still waits.
  async apply(write, ctx) {
    return oncePerFact(write, ctx, async () =>
      (await askQuestion(
        String(write.detail.question),
        write.detail.input as Record<string, unknown>
      ))
        ? { status: "applied", transitionIds: [] }
        : { status: "unchanged" }
    );
  },
};

export const routeAnswerReactionEffect =
  targetedReactionEffect(routeAnswerEffect);
export const askReactionEffect = targetedReactionEffect(askEffect);
