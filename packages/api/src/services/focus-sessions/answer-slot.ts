/**
 * answerExpectedOutput — the ONE door that records the PERSON'S ANSWER on a
 * session slot.
 *
 * WHY (research brief 2026-09-25, M5). An agent that needed a decision could
 * hand the slot to the person (`blockExpectedOutput`) or ask in the room
 * (`post_message kind:'question'`), and the person could reply on Relay — but
 * nothing linked the reply to what was asked. "Unblock" was a manual second
 * step nobody took, the slot sat owed forever, and the agent never learned it
 * had an answer. Two entrances now reach THIS function, so the tray and the
 * room cannot answer the same question two different ways:
 *   - the direct door (tRPC `focusSessions.answerOutput`, Hub
 *     `POST /focus-sessions/:id/outputs/answer`) → `answerSessionSlot`;
 *   - the owner's reply to an agent question → `recordOwnerRoomReply`
 *   (both in `session-answer.ts`).
 *
 * WHAT "ANSWERED" MEANS — the state decision. An answer is INPUT, not a
 * delivery, so `status` is never touched (`satisfyExpectedOutputs` and
 * `attestExpectedOutput` stay the only `done` doors). On a HUMAN-owned slot the
 * answer hands the slot BACK to the agent with exactly the clearing
 * `stampUnblocked` performs — `owner`, `blockedReason`, `why`, `owedSince`
 * removed together, `owner` DELETED rather than written as `'agent'` (see
 * block-output.ts). That is the one thing the existing state rules can already
 * express without a new status: the owed predicate (`isOwedSlot`) drops it, so
 * the needs-you tray/count clear on their own, and the agent's open-slot read
 * (`isOpenAgentSlot`) picks it up with `answer` attached — "answered but not
 * yet acted on" is DERIVED (answer present ∧ open agent slot), never stored.
 * The question survives on `answer.question`, because the hand-back deletes
 * `why`. An AGENT-owned slot (the agent asked about its own work) just gets the
 * answer stamped; nothing else changes.
 *
 * WHO. Owner-floored like every sibling (`focus_sessions` is owner-private, no
 * `VisibilityRule`): the session's owner is the only person whose answer is
 * recorded. v1 deliberately does not let a second human in the room answer for
 * the owner — whose principal an answer from a co-member speaks for is an OPEN
 * founder decision (AI principal), not something this door decides.
 *
 * ONE EVENT. `focus_session.slot_answered.completed` — the history row is
 * appended INSIDE the stamping transaction (it commits iff the answer does);
 * the reactor hop fires after commit.
 *
 * A REFUSAL (`value.type === "declined"`, `@synap-core/types/ask`
 * `declined.ts`) is an answer like any other here (stamp, event, hand-back,
 * and the caller's room line and wake), with four differences, each so a no
 * never reads as a yes: the hand-back KEEPS the slot's blocker (nothing
 * moved), the answer records the refused ask's fingerprint (the re-ask guard,
 * `declined-reask.ts`), and it writes no run param, takes on no draft and
 * files no decision.
 */

import {
  db,
  focusSessions,
  and,
  eq,
  oweSlotTransitions,
  workUnitActorOf,
} from "@synap/database";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import type {
  ExpectedOutput,
  OutputRetiredReason,
  SlotAnswer,
  SlotAnswerProvenance,
  SlotAnswerValue,
} from "@synap/playbooks";
import {
  askPromptOf,
  askFingerprint,
  askOptionKey,
  buildAskSnapshot,
  effectiveSlotAsk,
  isDeclinedValue,
} from "@synap-core/types/ask";
import { archivedAnswerHistory } from "./answer-history.js";
import { askRevised } from "./ask-version.js";
import {
  fileAnswerDecision,
  type DecisionFilingOutcome,
} from "../decisions/file-answer-decision.js";
import { normalizeExpectedLabel } from "./expected-label.js";
import { findSlotIndex, slotRefAt } from "./slot-keys.js";
import { stampUnblocked } from "./block-output.js";
import { acceptDraftOnEngagement } from "./accept-on-engagement.js";
import { sendWaitHoldCheck } from "../lifecycle/wait-hold-check.js";
import { ORCHESTRATOR_APPROVAL_SLOT } from "@synap/jobs/utils/orchestrator-hold.js";
import {
  paramValueFromAnswer,
  retireSuppliedParamSlots,
} from "./param-slots.js";
import { RUN_PARAMS_METADATA_KEY } from "../playbooks/playbook-lifecycle.js";
import {
  FOCUS_SESSION_SUBJECT_TYPE,
  FOCUS_SESSION_SLOT_ANSWER_ACTION,
} from "./lifecycle-events.js";

/** Bound on an answer's text — a reply, not a document. */
export const SLOT_ANSWER_TEXT_MAX = 4000;

export interface AnswerExpectedOutputParams {
  sessionId: string;
  /**
   * The move that caused this answer (a reaction, a Wait): recorded on its
   * slot transitions AND on its owed `slot_answered` fact, so a rule that
   * hears the fact counts one link deeper. Absent: a person's answer starts
   * a chain.
   */
  cause?: TransitionCause | null;
  /** Owner floor AND the answering identity — they are the same person. */
  userId: string;
  expectedLabel: string;
  text: string;
  /** The room message carrying the answer; `null` when there is no room. */
  messageId: string | null;
  /** Fallback question text when the slot carries no `why` (the agent's post). */
  question?: string;
  /**
   * The TYPED answer, already validated against the slot's ask by the caller
   * (`answerSessionSlot`) and already redacted (`AskAnswerValueSchema`).
   * Stored on `answer.value`. Absent on the room-reply entrance: a plain
   * reply is words, not a pick.
   */
  value?: SlotAnswerValue;
  /**
   * `askFingerprint(slot.ask)` of the ask the caller validated `value` (or
   * the text) AGAINST. Re-checked under the row lock: an agent that re-asked
   * between the caller's read and this write gets `ask_changed` instead of an
   * answer to a question the person was never shown. Absent ⇒ not checked
   * (the room-reply entrance, which answers in words whatever the ask).
   */
  askFingerprint?: string;
  /**
   * `false` keeps a human-owned slot the PERSON'S after the answer — used
   * only for a criterion slot, whose answer is a grade: the grade door then
   * discharges the slot (`done`, attested), so handing it to an agent first
   * would make that discharge impossible. Default `true`.
   */
  handBack?: boolean;
  /**
   * WHERE the answer came from (`@synap-core/types/ask` `AnswerProvenance`),
   * stamped on `answer` as given. Set by the relay door (`via: 'relayed'`) and
   * by the person's Confirm of a relay (`via: 'tap'` + `confirmedAt`); absent
   * on every plain tap, which reads `tap`.
   */
  provenance?: SlotAnswerProvenance;
  /**
   * A RELAY speaks only to a question still open: the slot owed to the
   * person, unanswered, with no relay waiting for their tap. Re-checked under
   * the lock, so a tap landing between the relay door's read and this write
   * wins (`not_open`) instead of being archived under the agent's words.
   */
  requireOpenAsk?: boolean;
  /**
   * Exactly once: refused (`not_open`) when the slot already carries an
   * answer, whoever owns it. The owner's room reply asks it; unlike
   * `requireOpenAsk`, their own words still settle a waiting relay.
   */
  requireUnanswered?: boolean;
  /**
   * The slot's `askVersion` the person saw (absent on a slot = 1). Another
   * version under the lock refuses (`ask_revised`), writing nothing.
   */
  askVersion?: number;
  /**
   * The person's Confirm of a relay: the `relayedAt` of the relay they were
   * shown. Under the lock the slot must still carry THAT relay — a "Not what
   * I said" or a re-ask in between refuses (`no_pending_relay`).
   */
  confirmsRelayAt?: string;
  now?: Date;
}

export type AnswerExpectedOutputResult =
  | { status: "not_found" }
  | { status: "unknown_label" }
  | { status: "already_done" }
  /** `said`: why it is closed, and where the same question stands now. */
  | { status: "retired"; said?: string }
  | { status: "empty_answer" }
  /** The slot's ask is no longer the one the answer was given against. */
  | { status: "ask_changed" }
  /** `askVersion`: the question was revised after the person saw it. */
  | { status: "ask_revised" }
  /** `requireOpenAsk`: the person answered it, or it is no longer theirs. */
  | { status: "not_open" }
  /** `confirmsRelayAt`: the relay the person confirmed is no longer there. */
  | { status: "no_pending_relay" }
  | {
      status: "answered";
      /** The DECLARED label (the slot's own casing). */
      expectedLabel: string;
      kind: string;
      answer: SlotAnswer;
      /** `true` ⇒ the slot was the person's and is now back with the agent. */
      handedBack: boolean;
      /** The slot as it stood BEFORE the answer — who it was delegated to, etc. */
      before: ExpectedOutput;
      session: {
        id: string;
        workspaceId: string | null;
        projectId: string | null;
        channelId: string | null;
        agentIds: string[];
      };
      /**
       * The `decision` entity an answered confirm/choose filed or updated
       * (`services/decisions/`). `failed` is a LOUD outcome — the answer is
       * recorded, the decision is not. Absent for asks that file no decision.
       */
      decision?: DecisionFilingOutcome;
      /**
       * A NO to an orchestrator's `plan-approval` (decision D-O2): the
       * orchestrator was closed (`cancelled`, "Plan declined") through the
       * one close door, or why not. The held sessions resume either way (the
       * answer ends their wait). Absent for every other answer.
       */
      planDeclined?: { closed: true } | { closed: false; error: string };
    };

/**
 * WHICH slot an answer may land on, or WHY not. Pure.
 *
 * Refused: an undeclared label, a DELIVERED slot (an answer after the fact is
 * not input to anything), and a RETIRED one (the session was cancelled — the
 * question is moot, and a stamp would read as live). Deliberately NOT refused:
 * an agent-owned slot — an agent may ask about its own work, and the answer is
 * still the input it needed.
 */
export function selectSlotToAnswer(
  outputs: ExpectedOutput[],
  expectedLabel: string | null | undefined
):
  | { index: number }
  | { refused: "unknown_label" | "already_done" | "retired" } {
  // KEY first, then the label (`findSlotIndex`) — `expectedLabel` may carry
  // either.
  if (!expectedLabel?.trim()) return { refused: "unknown_label" };
  const index = findSlotIndex(outputs, expectedLabel, (o) => !!o);
  if (index === -1) return { refused: "unknown_label" };
  const slot = outputs[index]!;
  if (slot.status === "done") return { refused: "already_done" };
  if (slot.retiredAt != null) return { refused: "retired" };
  return { index };
}

const RETIRED_SAID: Partial<Record<OutputRetiredReason, string>> = {
  session_cancelled: "its session was cancelled.",
  session_ended: "its session ended.",
  withdrawn: "the agent took this question back.",
  lapsed: "nobody answered it in time.",
  resolved: "what it waited for happened.",
  merged: "it was joined to another question.",
  superseded: "a newer question replaced it.",
};

/**
 * Why a closed question takes no answer, said to the person who still has its
 * card. A question of the session with the same choices is named, as that: it may
 * be the one asked again.
 */
export function retiredQuestionSaid(
  outputs: readonly ExpectedOutput[],
  expectedLabel: string | null | undefined
): string | undefined {
  if (!expectedLabel?.trim()) return undefined;
  const slot = outputs[findSlotIndex([...outputs], expectedLabel, (o) => !!o)];
  if (!slot) return undefined;
  const optionsOf = (o: ExpectedOutput): string | null => {
    const ask = effectiveSlotAsk(o);
    // An answered question keeps its options in the answer's snapshot.
    const options =
      ask?.mode === "choose" ? ask.options : o.answer?.askSnapshot?.options;
    return options?.length
      ? JSON.stringify(options.map(askOptionKey).sort())
      : null;
  };
  const options = optionsOf(slot);
  const same = options
    ? outputs.find(
        (o) => o !== slot && !o.retiredAt && optionsOf(o) === options
      )
    : undefined;
  const why = slot.retiredReason && RETIRED_SAID[slot.retiredReason];
  // The same choices are not the same question: "Yes / No" fits many.
  const what =
    same &&
    normalizeExpectedLabel(same.label) === normalizeExpectedLabel(slot.label)
      ? "The same question"
      : "A question with the same choices";
  const where = same
    ? `${what} ${same.answer ? "was answered" : "stands"} at "${same.label}".`
    : "";
  return [why, where].filter(Boolean).join(" ") || undefined;
}

/**
 * The answer stamp. Pure. A human-owned slot is handed back through
 * `stampUnblocked` (the ONE clearing of the ownership quartet) and then gets
 * the answer; any other slot only gets the answer. Every other slot untouched.
 */
export function stampAnswered(
  outputs: ExpectedOutput[],
  index: number,
  answer: SlotAnswer,
  handBack = true
): ExpectedOutput[] {
  const slot = outputs[index]!;
  // A refusal moved nothing: the thing the slot holds up stays blocked.
  const keepBlocker = isDeclinedValue(answer.value);
  const handedBack =
    slot.owner === "human" && handBack
      ? stampUnblocked(outputs, slotRefAt(outputs, index), { keepBlocker })[
          index
        ]!
      : { ...slot };
  // A new answer has not been picked up yet — the prior receipt was about the
  // prior answer (`answer-pickup.ts`).
  const { answerPickedUpAt: _stale, ...fresh } = handedBack;
  // A SECOND answer archives the first instead of overwriting it.
  // …and a recorded answer settles any relay that waited for the person's
  // tap: confirmed, or overtaken by their own words.
  const { pendingRelay: _settled, ...unpended } = fresh;
  const answerHistory = archivedAnswerHistory(slot);
  return outputs.map((o, i) =>
    i === index
      ? { ...unpended, ...(answerHistory ? { answerHistory } : {}), answer }
      : o
  );
}

export async function answerExpectedOutput(
  params: AnswerExpectedOutputParams
): Promise<AnswerExpectedOutputResult> {
  const text = params.text.trim().slice(0, SLOT_ANSWER_TEXT_MAX);
  if (!text) return { status: "empty_answer" };
  const now = params.now ?? new Date();
  // The answer's owed event (plan E2), set only when the answer commits.
  let owed: OwedEvent | undefined;

  const result = await db.transaction(
    async (tx): Promise<AnswerExpectedOutputResult> => {
      const [locked] = await tx
        .select({
          id: focusSessions.id,
          expectedOutputs: focusSessions.expectedOutputs,
          workspaceId: focusSessions.workspaceId,
          projectId: focusSessions.projectId,
          channelId: focusSessions.channelId,
          agentIds: focusSessions.agentIds,
          metadata: focusSessions.metadata,
        })
        .from(focusSessions)
        .where(
          and(
            eq(focusSessions.id, params.sessionId),
            eq(focusSessions.userId, params.userId)
          )
        )
        .for("update");
      if (!locked) return { status: "not_found" };

      const current: ExpectedOutput[] = Array.isArray(locked.expectedOutputs)
        ? (locked.expectedOutputs as ExpectedOutput[])
        : [];
      const chosen = selectSlotToAnswer(current, params.expectedLabel);
      if ("refused" in chosen) return { status: chosen.refused };
      // The slot as the person ANSWERED it: a typed answer to a decision slot
      // stored without an ask answered its derived confirm (`effectiveSlotAsk`),
      // so the fingerprint, the snapshot and the decision filed below all see
      // that confirm. Words from the room (no value) stay a legacy answer.
      const stored = current[chosen.index]!;
      if (params.requireUnanswered && !!stored.answer) {
        return { status: "not_open" };
      }
      if (
        params.requireOpenAsk &&
        (stored.owner !== "human" || !!stored.answer || !!stored.pendingRelay)
      ) {
        return { status: "not_open" };
      }
      if (
        params.confirmsRelayAt !== undefined &&
        stored.pendingRelay?.relayedAt !== params.confirmsRelayAt
      ) {
        return { status: "no_pending_relay" };
      }
      if (askRevised(stored, params.askVersion)) {
        return { status: "ask_revised" };
      }
      const shownAsk = params.value ? effectiveSlotAsk(stored) : stored.ask;
      const before: ExpectedOutput = shownAsk
        ? { ...stored, ask: shownAsk }
        : stored;
      if (
        params.askFingerprint !== undefined &&
        askFingerprint(before.ask ?? null) !== params.askFingerprint
      ) {
        return { status: "ask_changed" };
      }

      // The question the person was SHOWN: the ask's own prompt outranks the
      // slot's `why` (the reason it is owed), which is only the fallback.
      const prompt = askPromptOf(before.ask);
      const question = prompt || before.why?.trim() || params.question?.trim();
      const declined = isDeclinedValue(params.value);
      const answer: SlotAnswer = {
        text,
        messageId: params.messageId,
        answeredBy: params.userId,
        answeredAt: now.toISOString(),
        ...(question
          ? { question: question.slice(0, SLOT_ANSWER_TEXT_MAX) }
          : {}),
        ...(params.value ? { value: params.value } : {}),
        ...params.provenance,
        // The ask AS POSED — the hand-back below clears `ask`/`why`, and with
        // them the options, the recommendation and what the agent looked at.
        ...(before.ask
          ? {
              askSnapshot: buildAskSnapshot(
                before.ask,
                params.value,
                before.why
              ),
            }
          : {}),
        // WHICH ask was refused: the hand-back clears the ask itself.
        ...(declined
          ? { askFingerprint: askFingerprint(before.ask ?? null) }
          : {}),
      };
      const handBack = params.handBack !== false;
      const answered = stampAnswered(current, chosen.index, answer, handBack);
      // A PARAM slot's answer IS the param's value: it lands in the run's
      // params (`RUN_PARAMS_METADATA_KEY`) in the same write, under the same
      // lock, so the answer and the value can never disagree. A value that
      // does not read as the param's type is refused by the direct door
      // before this point; from a room reply (words, whatever the ask) it is
      // recorded as the answer and writes no param.
      // (`paramValueFromAnswer` reads a refusal as no value at all.)
      const param = paramValueFromAnswer(before, params.value, text);
      // Another slot still asking for the SAME param (a goal's and a
      // playbook's question on one value) is moot now: retired, in this write
      // (decision a93a7086 Q4). The answered slot carries its answer and is
      // never touched.
      const next =
        (param.status === "value"
          ? retireSuppliedParamSlots(answered, Object.keys(param.values), now)
          : null) ?? answered;
      const metadata =
        param.status === "value"
          ? Object.entries(param.values).reduce<
              Record<string, unknown> | undefined
            >(
              (bag, [name, value]) =>
                withRunParam(bag ?? locked.metadata, name, value),
              undefined
            )
          : undefined;
      await tx
        .update(focusSessions)
        .set({
          expectedOutputs: next,
          ...(metadata ? { metadata } : {}),
          updatedAt: now,
        })
        .where(eq(focusSessions.id, locked.id));
      // The slot's derived status moved (owed → answered, or done when the
      // answer decides it): owed in the same transaction. Not a wake: the
      // `slot_answered` event below stays the one.
      await oweSlotTransitions(tx, {
        sessionId: locked.id,
        before: current,
        after: next,
        actor: workUnitActorOf(params.userId, null),
        reason: "The person answered.",
        occurredAt: now,
        cause: params.cause ?? null,
      });

      // The answer's event is OWED in its transaction (durable-events plan
      // E2, FULL delivery): it commits iff the answer does. Its delivery
      // after commit appends the ONE `events` history row, then reaches
      // every reactor once; the sweeper delivers it if that is lost.
      owed = await oweEvent(tx, {
        subjectType: FOCUS_SESSION_SUBJECT_TYPE,
        action: FOCUS_SESSION_SLOT_ANSWER_ACTION,
        subjectId: locked.id,
        userId: params.userId,
        workspaceId: locked.workspaceId ?? null,
        sessionId: locked.id,
        source: "api",
        data: slotAnsweredEventData(
          locked.id,
          before,
          answer,
          before.owner === "human" && handBack
        ),
        at: now,
        cause: params.cause ?? null,
        delivery: "full",
      });

      return {
        status: "answered",
        expectedLabel: before.label,
        kind: before.kind,
        answer,
        handedBack: before.owner === "human" && handBack,
        before,
        session: {
          id: locked.id,
          workspaceId: locked.workspaceId ?? null,
          projectId: locked.projectId ?? null,
          channelId: locked.channelId ?? null,
          agentIds: Array.isArray(locked.agentIds) ? locked.agentIds : [],
        },
      };
    }
  );

  if (result.status === "answered") {
    const declined = isDeclinedValue(result.answer.value);
    // The reactor hop — after commit, so a rule never fires on a rolled-back
    // answer: the owed fact's delivery (history row, then every reactor).
    // Never throws; what fails stays owed and the sweeper retries it.
    if (owed) await dispatchOwed(owed);
    // A stage-end ask's "go" answer moves the run to its next stage — here,
    // before any caller wakes the run, so the woken turn stands on that stage.
    const { advanceOnStageAskAnswer } =
      await import("../runs/stage-end-advance.js");
    await advanceOnStageAskAnswer({
      sessionId: result.session.id,
      userId: params.userId,
      slotLabel: result.before.label,
      value: result.answer.value,
    });
    // Answering an ask on an undecided agent draft takes the draft on — the
    // ONE acceptance door, after commit, idempotent (accept-on-engagement.ts).
    // Never on a refusal: saying no to its ask is not taking the draft on.
    if (!declined) {
      await acceptDraftOnEngagement({
        sessionId: result.session.id,
        userId: params.userId,
      });
    }
    // A pause may wait on this answer (`until.moves: answer:<session>/<slot>`):
    // it resumes now, not at the hourly sweep (plan 07f8a997 W1).
    await sendWaitHoldCheck(
      { sessionId: result.session.id },
      `answer:${result.session.id}:${result.answer.answeredAt}`
    );
    // A NO to an orchestrator's plan (D-O2): the sessions it held resume as
    // they were (the wake above), and the orchestrator closes — its plan will
    // not be carried out. After commit; a failed close never loses the answer.
    if (result.before.key === ORCHESTRATOR_APPROVAL_SLOT) {
      const { closeOrchestratorOnDeclinedPlan } =
        await import("./start-orchestrator.js");
      const planDeclined = await closeOrchestratorOnDeclinedPlan({
        sessionId: result.session.id,
        userId: params.userId,
        slot: result.before,
        answer: result.answer,
      });
      if (planDeclined) result.planDeclined = planDeclined;
    }
    // Every answered confirm/choose IS a decision — filed (or, for a slot
    // opened for one, updated) as the person's own act; a relayed one is
    // proposed for them to confirm (founder, 4 Dec 2026). After commit, never
    // inside it: a failed filing must not lose the answer, and it is
    // returned as `failed`, never swallowed (`file-answer-decision.ts`).
    // A refusal decides nothing: no decision is filed or updated (a decision
    // the ask was opened for stays proposed).
    if (declined) return result;
    const decision = await fileAnswerDecision({
      userId: params.userId,
      slot: result.before,
      answer: result.answer,
      session: result.session,
    });
    if (decision) return { ...result, decision };
  }
  return result;
}

/** The metadata bag with one run param set, every other key untouched. Pure. */
export function withRunParam(
  metadata: unknown,
  name: string,
  value: unknown
): Record<string, unknown> {
  const bag =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  const stored = bag[RUN_PARAMS_METADATA_KEY];
  const runParams =
    stored && typeof stored === "object" && !Array.isArray(stored)
      ? (stored as Record<string, unknown>)
      : {};
  return {
    ...bag,
    [RUN_PARAMS_METADATA_KEY]: { ...runParams, [name]: value },
  };
}

function slotAnsweredEventData(
  sessionId: string,
  slot: ExpectedOutput,
  answer: SlotAnswer,
  handedBack: boolean
): Record<string, unknown> {
  return {
    sessionId,
    expectedLabel: slot.label,
    kind: slot.kind,
    handedBack,
    messageId: answer.messageId,
    answeredBy: answer.answeredBy,
    answeredAt: answer.answeredAt,
    // The TYPED answer, for a rule to branch on ("when they pick Ship…").
    // Already redacted at the parse (`AskAnswerValueSchema`) — a form's secret
    // never reaches an event row. `null` for a plain free-text answer.
    value: answer.value ?? null,
    // The ask as posed + whether the pick followed the recommendation — the
    // durable record of "the AI said X, the person chose Y". `null` when the
    // slot carried no ask.
    askSnapshot: answer.askSnapshot ?? null,
    // A relayed answer says so in its history row (`via` absent = a tap).
    ...(answer.via ? { via: answer.via } : {}),
    ...(answer.relayedBy ? { relayedBy: answer.relayedBy } : {}),
    ...(answer.confirmedAt ? { confirmedAt: answer.confirmedAt } : {}),
    ...(slot.decisionId ? { decisionId: slot.decisionId } : {}),
    // What the answer moves, as data (`SlotUnblocksTarget`), read from the
    // slot as it was asked: the hand-back clears it from the stored slot.
    ...(slot.unblocksTarget ? { unblocksTarget: slot.unblocksTarget } : {}),
    // Who asked: the grade card the answer brings is theirs.
    ...(slot.askedBy ? { askedBy: slot.askedBy } : {}),
  };
}
