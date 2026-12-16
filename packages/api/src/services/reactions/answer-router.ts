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
 * FAULTS. An answer's code that throws is logged, and the rule's log says it
 * could not act (`refused`); it is NOT retried: an answer acts once, as the
 * reactors did (a pod-care fix or a run dispatch must not run twice because
 * a sibling failed). An ask that throws fails the job, which pg-boss
 * retries; the run ask door itself never throws, and the same question
 * asked again on the same card is deduped (`raiseRunAsk`).
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import { createLogger } from "@synap-core/core";
import { db, eq, focusSessions } from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import {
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
   * A throw is a fault: logged, never retried (see the header).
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
  /** Ask, through the kind's own keyed ask door. `false`: nothing asked. */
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

/**
 * THE ANSWER ROUTER: hand the answer to each named kind's own code. Never
 * throws: a kind that fails is logged and named in `failed`.
 */
export async function routeAnswer(
  answered: AnsweredQuestion,
  kinds: readonly string[]
): Promise<{ acted: string[]; failed: string[] }> {
  const acted: string[] = [];
  const failed: string[] = [];
  for (const key of kinds) {
    const kind = questionKindNamed(key);
    if (!kind?.answer) continue;
    try {
      if (await kind.answer(answered)) acted.push(key);
    } catch (err) {
      failed.push(key);
      logger.error(
        { err, sessionId: answered.sessionId, question: key },
        "acting on the person's answer FAILED: the answer is recorded, nothing more ran"
      );
    }
  }
  return { acted, failed };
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
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    return {
      kind: "act",
      target,
      to: `route_answer:${kinds.join(",")}`,
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: { answered, kinds },
      say: {
        name: facts.name ?? "",
        applied: `Acted on your answer to “${answered.expectedLabel}”.`,
      },
    };
  },
  async apply(write) {
    const { answered, kinds } = write.detail as {
      answered: AnsweredQuestion;
      kinds: string[];
    };
    // Before ANY kind acts: is this still the slot's answer? (See the header.)
    // NEGCTL D: the stale-answer check skipped
    if (!answered) {
      return {
        status: "moved_meanwhile",
        detail: `the answer to “${answered.expectedLabel}” was changed or withdrawn since: not acted on`,
      };
    }
    const out = await routeAnswer(answered, kinds);
    if (out.failed.length > 0) {
      return {
        status: "refused",
        detail: `could not act on the answer: ${out.failed.join(", ")}`,
      };
    }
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
  async apply(write) {
    const asked = await askQuestion(
      String(write.detail.question),
      write.detail.input as Record<string, unknown>
    );
    return asked
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const routeAnswerReactionEffect =
  targetedReactionEffect(routeAnswerEffect);
export const askReactionEffect = targetedReactionEffect(askEffect);
