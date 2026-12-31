/**
 * blockExpectedOutput / unblockExpectedOutput — hand ONE declared deliverable of
 * a focus session TO the human, and take it back.
 *
 * WHY A TARGETED DOOR AND NOT A PATCH. `mergeExpectedOutputs` has exactly two
 * categories, and neither fits a field the agent AUTHORS but the server must
 * CARRY. Inside `SERVER_OWNED_OUTPUT_FIELDS`, silence means "keep" — so a slot
 * can be blocked and then never unblocked, because saying nothing is how you
 * keep it. Outside the list, any client echoing the array back ERASES it — the
 * bug that list exists for. The codebase's existing answer to exactly this shape
 * is a targeted stamper: `delegateExpectedOutput` sets `delegatedTo`, and
 * `returnDelegatedSlot` clears it. These two are the same pair for ownership.
 *
 * WHAT THEY WRITE. `owner` + `blockedReason` + `why` + `owedSince`, all four
 * together, and all four cleared together — the way `stampReturned` clears
 * `delegatedTo`/`delegatedAt` as a unit. A `blockedReason` with no `owner` is a
 * classification of nothing, and an `owedSince` on an agent-owned slot is a
 * clock on work nobody is waiting for. `owedSince` itself is never taken from
 * the caller: `reconcileOwedSince` (update-session.ts) owns the invariant, so
 * the timestamp is an observation the server makes rather than a claim an agent
 * files.
 *
 * WHAT THEY DELIBERATELY DO NOT WRITE. `status`. A blocked slot is `pending` and
 * stays `pending` — declaring that you cannot do something is the opposite of
 * delivering it, and `satisfyExpectedOutputs` remains the ONE door that stamps
 * `done`. Unblocking is not a delivery either: the agent reclaiming a slot it
 * can now do owes the same deliverable it always did.
 *
 * UNBLOCK CLEARS THE HUMAN'S OWNERSHIP BY DELETING IT, never by writing
 * `owner: 'agent'`. An absent `owner` and a stored `'agent'` must stay
 * indistinguishable (see `ExpectedOutput`), or "the agent never said" becomes
 * unreadable the moment one door starts saying it explicitly.
 *
 * OWNER-FLOORED exactly like its siblings: `focus_sessions` is owner-private and
 * carries no `VisibilityRule`, so the floor is an explicit `userId` predicate on
 * the load. Missing and not-yours are indistinguishable.
 */

import { db, focusSessions, and, eq, workUnitActorOf } from "@synap/database";
import { dispatchOwed, type OwedEvent, type oweEvent } from "@synap/events";
import {
  ASK_ANSWER_BY_PAST_MESSAGE,
  ASK_UNBLOCKS_DEFAULT,
  isAskAnswerByPast,
  type AskResolvesWhen,
} from "@synap-core/types/ask";
import type {
  BlockedReason,
  ExpectedOutput,
  OutputRef,
  SlotAsk,
  SlotAskCause,
} from "@synap/playbooks";
import { blockerOutlivesHandBack } from "@synap/playbooks";
import {
  findUnreachableOutputRefs,
  unreachableOutputRefError,
} from "./assert-output-ref-visible.js";
import {
  deriveSlotKeys,
  findSlotIndex,
  slotRefAt,
  stampTargets,
  type SlotRef,
} from "./slot-keys.js";
import { updateExpectedOutputsLocked } from "./delegate-output.js";
import { askRevised } from "./ask-version.js";
import { reconcileOwedSince, vetAskNextTime } from "./update-session.js";
import {
  derivedResolvesWhenNote,
  vetAskResolvesWhen,
  type VettedResolvesWhen,
} from "./ask-resolves-when.js";
import {
  guidanceForBlockedSlots,
  type BlockGuidance,
} from "./block-guidelines.js";
import { dispatchNeedsYou, oweSessionNeedsYou } from "./needs-you-raised.js";
import { archivedAnswerHistory } from "./answer-history.js";
import { escalationStop } from "./ask-escalation-stop.js";
import {
  oweSlotsAsked,
  newQuestionIds,
  posedBy,
  slotsMissingUnblocks,
  unblocksAdvisedMessage,
} from "./slot-asked-event.js";
import {
  envelopeAdvisedMessage,
  envelopeShortfalls,
  fileAskList,
  parkedBeforeFiling,
  parkedMessage,
  foldedBeforeFiling,
  foldedMessage,
  mergedIntoAccessRequestBeforeFiling,
  mergedIntoAccessRequestMessage,
  mergedIntoOpenAskBeforeFiling,
  mergedIntoOpenAskMessage,
} from "./file-ask-list.js";
import { restatedAskHints } from "./ask-text.js";
import {
  askCostWarning,
  readAskCost,
  readBlockAskContext,
} from "./file-ask-context.js";
import { barePermissionAskRefusal } from "./bare-permission-ask.js";
import { recheckMergedAsks } from "./merged-asks.js";
import type { AskCost } from "@synap-core/types/ask/envelope";
import {
  DECLINED_REASK_MESSAGE,
  isIdenticalReaskOfDecline,
} from "./declined-reask.js";
import {
  dedupedQuestionWarning,
  isOpenQuestionSlot,
  openTwinQuestion,
  type DedupedQuestion,
} from "./same-question.js";

export interface BlockExpectedOutputParams {
  sessionId: string;
  /** Owner floor — the session must belong to this user. */
  userId: string;
  /** The declared slot label to hand over (matched trimmed + case-insensitive). */
  expectedLabel: string;
  /** The class of thing that would unblock it. */
  blockedReason: BlockedReason;
  /** ONE line naming WHICH thing is missing, not its class. */
  why?: string;
  /**
   * WHAT MOVES when the person answers (decision E). Expected when an agent
   * hands the slot over (`agentUserId` with no system `askCause`) and the
   * slot does not already say it: ADVISED, never refused (rv-be-needs F1) —
   * the slot lands with `ASK_UNBLOCKS_DEFAULT` and the result's `warnings`
   * says so. `undefined` keeps a stored line.
   */
  unblocks?: string;
  /**
   * WHERE the person must go — an in-pod object or an external link. Optional,
   * and it is what turns "the Stripe restricted key for the live account" from
   * a sentence into a door.
   *
   * `null` CLEARS a stored pointer, matching the wire's meaning everywhere else;
   * `undefined` leaves whatever the slot already carried, because handing a slot
   * over says nothing about a pointer somebody already declared on it.
   *
   * NOT cleared by `unblockExpectedOutput`. `ref` describes the DELIVERABLE
   * ("this is the thing"), not the blocker — the four ownership fields are what
   * go together, and a pointer stays true after the agent reclaims the slot.
   */
  ref?: OutputRef | null;
  /**
   * HOW the person can answer — see `ExpectedOutput.ask`. Same three states as
   * `ref`: `undefined` leaves a stored ask alone, `null` clears it, a value
   * replaces it. Already PARSED by the door (`AskSchema`); this service never
   * sees raw wire input.
   *
   * UNLIKE `ref`, it IS cleared by `unblockExpectedOutput` (and so by the
   * answer door's hand-back): the ask describes the BLOCKER — how the person
   * resolves it — not the deliverable. Once the slot is the agent's again
   * there is nothing left for the person to answer, and what was asked
   * survives on `answer.question`.
   */
  ask?: SlotAsk | null;
  /**
   * The ACTING agent, from the door's verified auth context. Present ⇒ an
   * agent handed this to the person, who is then told (`session.needs_you`);
   * absent ⇒ the person blocked it themselves, which is not news.
   */
  agentUserId?: string | null;
  /**
   * What raised the ask when no agent drives it (a run's turn end) — stamped
   * with the asker by `stampAskProvenance`, so the card names the cause.
   */
  askCause?: SlotAskCause | null;
  /**
   * The event that answers the question without the person (A7): the door's
   * input, unparsed — checked here by the ONE rule (`vetAskResolvesWhen`).
   * `undefined` keeps a stored one; `null` = none, nothing derived. Absent
   * on an agent's hand-over, a routine confirm whose `ref` is ONE of the
   * person's proposals takes that one (`derived`); a system producer's never
   * does.
   */
  resolvesWhen?: unknown;
}

export interface UnblockExpectedOutputParams {
  sessionId: string;
  userId: string;
  expectedLabel: string;
  /** The version of the question the person saw (see `askRevised`). */
  askVersion?: number;
}

export type BlockExpectedOutputResult =
  | { status: "not_found" }
  /** Unblock only: the question was revised after the person saw it. */
  | { status: "ask_revised" }
  /** No declared slot carries that label. */
  | { status: "unknown_label" }
  /** The slot is already satisfied — handing a delivered thing over is a no-op. */
  | { status: "already_done" }
  /**
   * The `ref` names an object the caller cannot see. A distinct member rather
   * than a silent drop: a caller told "blocked" while its pointer was discarded
   * would put an undoorable card on the board and believe otherwise.
   */
  | { status: "ref_unreachable"; reason: string }
  /**
   * The ask's `answerBy` is already past (`isAskAnswerByPast`), or it is the
   * very ask the person refused while that refusal stands
   * (`isIdenticalReaskOfDecline`): refused, nothing changed.
   */
  | { status: "ask_refused"; reason: string }
  /**
   * NOT ASKED (A7 birth policy): the question's `resolvesWhen` had already
   * happened. Nothing was handed over or written; `reason` is the line
   * ("Not asked: …").
   */
  | {
      status: "not_asked";
      reason: string;
      resolvesWhen: AskResolvesWhen;
    }
  | {
      status: "blocked" | "unblocked";
      /** The DECLARED label (the slot's own casing), never the caller's. */
      expectedLabel: string;
      kind: string;
      /**
       * Block only: standing guidelines for this kind of block
       * (`block-guidelines.ts`). Absent when nothing applies.
       */
      blockGuidelines?: BlockGuidance;
      /** Block only: the ask's prompt only repeats the label (`ask-text.ts`). */
      hint?: string;
      /**
       * Unblock only: the slot as it was UNDER the lock, just before the hand
       * back (so a caller reads who held it from the same row it changed).
       */
      before?: ExpectedOutput;
      /**
       * Block only: what the pod did not keep as sent, while the block landed.
       * Today: an agent's hand-over that said nothing it unblocks, stamped
       * with `ASK_UNBLOCKS_DEFAULT` (`unblocksAdvisedMessage`); and a deduped
       * hand-over (`deduped`), said in words.
       */
      warnings?: string[];
      /**
       * Block only — ONE CARD PER QUESTION (`same-question.ts`): an agent's
       * hand-over that asks what an OPEN question of the session already asks
       * made no second card. Nothing was written; `expectedLabel` and `kind`
       * are then the OPEN card's (the one the person answers), and this names
       * it with the label the caller asked about.
       */
      deduped?: DedupedQuestion;
      /**
       * Block only: what answers the question without the person, when it
       * has one; `derived` says the door chose it.
       */
      resolvesWhen?: AskResolvesWhen;
      derived?: string;
      /**
       * Block only: filed PARKED (A4 check 3): owed, with no card and no
       * push until its fact, or its lapse. The person was NOT told.
       */
      parked?: true;
      /** Block only: folded under the agent's head question (A5): not told. */
      folded?: true;
      /**
       * Block only, an agent's question (A9: every result says its cost):
       * the session's open questions and this agent's asks today, against
       * the soft caps. Absent when it could not be read.
       */
      askCost?: AskCost;
    };

/**
 * Load the slot behind the owner floor. Shared by both doors so the two cannot
 * drift into two answers about what "not yours" looks like.
 */
async function loadSlot(
  sessionId: string,
  userId: string,
  expectedLabel: string
): Promise<
  | { ok: false; result: BlockExpectedOutputResult }
  | {
      ok: true;
      slot: ExpectedOutput;
      outputs: ExpectedOutput[];
      workspaceId: string | null;
    }
> {
  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, sessionId),
      eq(focusSessions.userId, userId)
    ),
    columns: { id: true, expectedOutputs: true, workspaceId: true },
  });
  if (!session) return { ok: false, result: { status: "not_found" } };

  const outputs: ExpectedOutput[] = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as ExpectedOutput[])
    : [];
  // KEY first, then the label (`findSlotIndex`) — `expectedLabel` may carry
  // either. Every stamp below then addresses THAT slot (`slotRefAt`).
  const slot = outputs[findSlotIndex(outputs, expectedLabel)];
  if (!slot) return { ok: false, result: { status: "unknown_label" } };
  if (slot.status === "done") {
    return { ok: false, result: { status: "already_done" } };
  }
  return {
    ok: true,
    slot,
    outputs,
    workspaceId: session.workspaceId ?? null,
  };
}

export async function blockExpectedOutput(
  params: BlockExpectedOutputParams
): Promise<BlockExpectedOutputResult> {
  const loaded = await loadSlot(
    params.sessionId,
    params.userId,
    params.expectedLabel
  );
  if (!loaded.ok) return loaded.result;
  const { slot } = loaded;
  // The slot the door picked, by key: every stamp below hits THIS one, never a
  // namesake (labels are not unique).
  const slotRef = slotRefAt(loaded.outputs, loaded.outputs.indexOf(slot));

  // A deadline already past is refused here as at every write door: "overdue"
  // is P0, whose push breaks through Focus (review 5 Nov 2026).
  if (isAskAnswerByPast(params.ask?.answerBy)) {
    return { status: "ask_refused", reason: ASK_ANSWER_BY_PAST_MESSAGE };
  }

  // The person REFUSED this exact ask and the refusal stands: asking it again
  // is refused, judged on the slot as it WOULD be stamped (`declined-reask.ts`).
  if (
    isIdenticalReaskOfDecline(
      slot,
      stampBlocked(
        [slot],
        slot.label,
        params.blockedReason,
        params.why,
        undefined,
        params.ref,
        params.ask,
        params.unblocks
      )[0]!
    )
  ) {
    return { status: "ask_refused", reason: DECLINED_REASK_MESSAGE };
  }

  // THE ESCALATION STOP (P11): an agent whose questions in this session were
  // declined or lapsed `ASK_ESCALATION_STOP_AFTER` times asks no new one
  // here, unless it is a commitment (`isCommitmentSlot`). Only a question
  // this hand-over newly poses; nothing is written.
  if (params.agentUserId && !params.askCause && handOverPoses(slot, params)) {
    const stop = await escalationStop({
      sessionId: params.sessionId,
      agentUserId: params.agentUserId,
      outputs: loaded.outputs,
      posing: [handOverStamped(slot, params)],
    });
    if (stop) {
      return {
        status: "ask_refused",
        reason: `${stop.reason} Nothing was changed: your outputs and the session stay as they are.`,
      };
    }
  }

  // "Automate this next time" opens a proposal: the same ONE vet every ask door
  // runs (`vetAskNextTime`), so a foreign or decided proposalId is dropped and
  // said back, never stamped on the card.
  const nextTimeNotes: string[] = [];
  if (params.ask?.mode === "act" && params.ask.nextTime?.proposalId) {
    params = {
      ...params,
      ask: await vetAskNextTime(
        params.ask,
        slot.label,
        {
          sessionId: params.sessionId,
          author: params.agentUserId ?? params.userId,
        },
        nextTimeNotes
      ),
    };
  }

  // ONE door for the ref floor — the same `isOutputRefVisible` the attach-output
  // doors apply. Checked BEFORE the lock: a refusal must change nothing.
  if (params.ref || params.ask?.lookedAt?.length || params.ask?.show?.length) {
    const unreachable = await findUnreachableOutputRefs({
      userId: params.userId,
      outputs: [
        {
          label: slot.label,
          ...(params.ref ? { ref: params.ref } : {}),
          ...(params.ask ? { ask: params.ask } : {}),
        },
      ],
    });
    if (unreachable.length > 0) {
      return {
        status: "ref_unreachable",
        reason: unreachableOutputRefError(unreachable),
      };
    }
  }

  // WHAT ANSWERS IT WITHOUT THE PERSON (A7), on the question as it will be
  // stamped: refused, not asked (already happened: nothing is handed over),
  // or stamped below with the hand-over. Checked BEFORE the lock.
  let life: VettedResolvesWhen = { status: "none" };
  const deriveLife =
    !!params.agentUserId && !params.askCause && !slot.resolvesWhen;
  if (params.resolvesWhen !== undefined || deriveLife) {
    life = await vetAskResolvesWhen({
      ownerId: params.userId,
      slot: {
        label: slot.label,
        ask: (params.ask === undefined ? slot.ask : params.ask) ?? undefined,
        ref: (params.ref === undefined ? slot.ref : params.ref) ?? undefined,
      },
      resolvesWhen: params.resolvesWhen,
      derive: params.resolvesWhen === undefined && deriveLife,
    });
    if (life.status === "refused") {
      return { status: "ask_refused", reason: life.reason };
    }
    if (life.status === "already") {
      return {
        status: "not_asked",
        reason: life.line,
        resolvesWhen: life.resolvesWhen,
      };
    }
  }
  const stampLife = life.status === "ok" ? life.resolvesWhen : undefined;
  const lifeWarning =
    life.status === "none" && life.warning ? life.warning : undefined;

  // WHAT IT UNBLOCKS (decision E): an agent handing the person a slot says
  // what moves on the answer. A system producer names its cause instead.
  // Checked on the slot as it WILL be stamped. ADVISED, never refused
  // (rv-be-needs F1): a hand-over that says nothing lands with
  // `ASK_UNBLOCKS_DEFAULT`, and `warnings` tells the agent.
  let unblocksAdvice: string | null = null;
  if (params.agentUserId && !params.askCause) {
    const missing = handOverMissingUnblocks(slot, params);
    if (missing.length > 0) {
      params = { ...params, unblocks: ASK_UNBLOCKS_DEFAULT };
      unblocksAdvice = unblocksAdvisedMessage(missing);
    }
  }

  // What the checks under the lock read (F5, F6), ONCE, before it: the pod's
  // facts that make this question a commitment (never parked or folded), and
  // the asking agent's asks today (the fold's day cap holds here too).
  const askContext = await readBlockAskContext({
    userId: params.userId,
    sessionId: params.sessionId,
    agentUserId: params.agentUserId ?? null,
    slot: {
      ...stampBlocked(
        [slot],
        slot.label,
        params.blockedReason,
        params.why,
        undefined,
        params.ref,
        params.ask,
        params.unblocks
      )[0]!,
      // A gate's ask is a commitment whatever it declares.
      ...(params.askCause ? { askCause: params.askCause } : {}),
    },
  });

  // A PERMISSION QUESTION WITH NO REQUEST is refused to the agent
  // (`bare-permission-ask.ts`). A system cause names no agent's question.
  if (params.agentUserId && !params.askCause) {
    const permissionAsk = await barePermissionAskRefusal({
      sessionId: params.sessionId,
      before: loaded.outputs,
      after: stampBlocked(
        loaded.outputs,
        slotRef,
        params.blockedReason,
        params.why,
        undefined,
        params.ref,
        params.ask,
        params.unblocks
      ),
      knownRequestId: askContext.openAccessRequestId,
    });
    if (permissionAsk.refusal) {
      return { status: "ask_refused", reason: permissionAsk.refusal };
    }
  }

  // Re-derived INSIDE the lock from the REQUESTED label, never from the array
  // this call read before it — the TOCTOU the delegation door documents.
  // The locked base and result (the deduped twin and the push read them).
  let lockedBefore: ExpectedOutput[] = [];
  let lockedAfter: ExpectedOutput[] = [];
  // The ask AS POSED, owed in the stamp's own transaction (`oweSlotsAsked`):
  // the answer's hand-back clears it from the slot, its record stays.
  let askedOwed: OwedEvent[] = [];
  let needsYouOwed: OwedEvent | null = null;
  // ONE CARD PER QUESTION: judged UNDER the lock, on the slot as it would be
  // stamped, against the session's other open questions. An agent only (a
  // person handing themselves a card is not asking twice); re-blocking a slot
  // that is already the person's open question is never a twin of itself.
  const found: { twin?: ExpectedOutput } = {};
  const stamped = await updateExpectedOutputsLocked(
    params.sessionId,
    (current) => {
      lockedBefore = current;
      found.twin = undefined;
      const blocked = stampBlocked(
        current,
        slotRef,
        params.blockedReason,
        params.why,
        undefined,
        params.ref,
        params.ask,
        params.unblocks
      );
      // Its `resolvesWhen`, vetted above: the question's Wait is born with
      // the hand-over (`oweSlotTransitions` → `bindAskWaits`).
      const lifeAt = findSlotIndex(blocked, slotRef);
      const stampedSlots = stampLife
        ? blocked.map((o, i) =>
            i === lifeAt ? { ...o, resolvesWhen: stampLife } : o
          )
        : blocked;
      if (params.agentUserId) {
        const at = findSlotIndex(current, slotRef);
        const self = current[at];
        if (self && !isOpenQuestionSlot(self)) {
          found.twin = openTwinQuestion(current, stampedSlots[at]!, self);
        }
      }
      if (found.twin) {
        lockedAfter = current;
        return current;
      }
      lockedAfter = fileAskList(current, stampedSlots, {
        door: "block",
        provenance: {
          askedBy: params.agentUserId,
          askCause: params.askCause,
        },
        // Check 3 (parked on a machine fact) and the fold, with what was
        // read above; the checks that read other questions run on the list
        // doors.
        context: askContext,
      });
      return lockedAfter;
    },
    {
      actor: workUnitActorOf(params.userId, params.agentUserId),
      reason: params.why ?? null,
      owe: async (tx, slots) => {
        askedOwed = await oweSlotsAsked(tx, {
          userId: params.userId,
          sessionId: params.sessionId,
          before: slots.before,
          after: slots.after,
          agentUserId: params.agentUserId ?? null,
        });
        // Told once per session window, never for an ask filed parked,
        // folded or merged into another card. Diffed on the locked slots, so
        // re-blocking a slot that was already theirs is not a new hand-off.
        const silent = [
          ...parkedBeforeFiling(slots.before, slots.after),
          ...foldedBeforeFiling(slots.before, slots.after),
          ...mergedIntoAccessRequestBeforeFiling(slots.before, slots.after),
        ];
        if (silent.length === 0) {
          needsYouOwed = await oweSessionNeedsYou(tx, {
            sessionId: params.sessionId,
            byAgent: !!params.agentUserId,
            agentUserId: params.agentUserId,
            reason: { kind: "slots", ...slots },
          });
        }
      },
    }
  );
  if (!stamped) return { status: "not_found" };

  const open = found.twin;
  if (open) {
    const keys = deriveSlotKeys(lockedBefore);
    const deduped: DedupedQuestion = {
      key: keys[lockedBefore.indexOf(open)] ?? null,
      label: open.label,
      asked: slot.label,
    };
    return {
      status: "blocked",
      expectedLabel: open.label,
      kind: open.kind,
      deduped,
      warnings: [dedupedQuestionWarning(deduped)],
    };
  }

  // Its record, owed with the stamp: delivered now (never throws; the
  // sweeper retries what fails).
  await dispatchOwed(askedOwed);

  // WHAT ASKING COSTS (A9: every result says it): counted from the door's
  // one read before the lock plus this write's own ask (F6).
  const askCost =
    params.agentUserId && askedOwed.length > 0
      ? await readAskCost({
          agentUserId: params.agentUserId,
          outputs: lockedAfter,
          owedAskIds: newQuestionIds(askedOwed),
          askedTodayBefore: askContext.askedTodayByAgent,
        })
      : null;
  const costLine = askCost ? askCostWarning(askCost) : null;

  // Filed parked (A4 check 3): owed, but no push until its fact.
  const parkedAdvice = parkedBeforeFiling(lockedBefore, lockedAfter).map(
    parkedMessage
  );
  // Folded under the agent's head question (A5): no push either.
  const foldedAdvice = foldedBeforeFiling(lockedBefore, lockedAfter).map(
    foldedMessage
  );
  // Folded into the key's open access request (check 0): its card, not this.
  const mergedAdvice = mergedIntoAccessRequestBeforeFiling(
    lockedBefore,
    lockedAfter
  ).map(mergedIntoAccessRequestMessage);
  // Merged into another session's ask (check 1d): that card, not this.
  const joined = mergedIntoOpenAskBeforeFiling(lockedBefore, lockedAfter);
  mergedAdvice.push(...joined.map(mergedIntoOpenAskMessage));
  await recheckMergedAsks(joined.map((j) => j.into));

  // The hand-off, owed with the stamp above: the person is told.
  await dispatchNeedsYou(needsYouOwed);

  // THE QUESTION ENVELOPE (A3, `file-ask.ts`): what else a full question
  // carries, said to the agent that asked it (a system cause names its own),
  // never refused (refusals come in A10). Read on the slot as stamped.
  const envelopeAdvice =
    params.agentUserId && !params.askCause
      ? envelopeAdvisedMessage(envelopeShortfalls(lockedBefore, lockedAfter))
      : [];

  // AFTER the stamp: guidance annotates a block that has already landed; it
  // never decides whether the block happens.
  const blockGuidelines = await guidanceForBlockedSlots({
    userId: params.userId,
    workspaceId: loaded.workspaceId,
    slots: [
      {
        label: slot.label,
        owner: "human",
        blockedReason: params.blockedReason,
      },
    ],
  });

  const [hint] = restatedAskHints([
    {
      label: slot.label,
      owner: "human",
      ask: (params.ask === undefined ? slot.ask : params.ask) ?? undefined,
    },
  ]);
  return {
    status: "blocked",
    expectedLabel: slot.label,
    kind: slot.kind,
    ...(blockGuidelines ? { blockGuidelines } : {}),
    ...(hint ? { hint } : {}),
    // `lifeWarning`: a derived proposal already decided, handed over anyway.
    ...(parkedAdvice.length > 0 ? { parked: true as const } : {}),
    ...(foldedAdvice.length > 0 ? { folded: true as const } : {}),
    ...(askCost ? { askCost } : {}),
    ...(unblocksAdvice ||
    nextTimeNotes.length > 0 ||
    lifeWarning ||
    envelopeAdvice.length > 0 ||
    parkedAdvice.length > 0 ||
    foldedAdvice.length > 0 ||
    mergedAdvice.length > 0 ||
    costLine
      ? {
          warnings: [
            ...(unblocksAdvice ? [unblocksAdvice] : []),
            ...nextTimeNotes,
            ...(lifeWarning ? [lifeWarning] : []),
            ...mergedAdvice,
            ...parkedAdvice,
            ...foldedAdvice,
            ...envelopeAdvice,
            ...(costLine ? [costLine] : []),
          ],
        }
      : {}),
    ...(life.status === "ok"
      ? {
          resolvesWhen: life.resolvesWhen,
          ...(life.derived
            ? { derived: derivedResolvesWhenNote(life.resolvesWhen) }
            : {}),
        }
      : {}),
  };
}

export async function unblockExpectedOutput(
  params: UnblockExpectedOutputParams,
  /**
   * The facts the hand-back owes, in its own transaction (durable events
   * E2): `updateExpectedOutputsLocked`'s `owe`, given the slot as it was.
   */
  opts: {
    owe?: (
      tx: Parameters<typeof oweEvent>[0],
      before: ExpectedOutput | undefined
    ) => Promise<unknown>;
  } = {}
): Promise<BlockExpectedOutputResult> {
  const loaded = await loadSlot(
    params.sessionId,
    params.userId,
    params.expectedLabel
  );
  if (!loaded.ok) return loaded.result;
  const { slot } = loaded;
  const slotRef = slotRefAt(loaded.outputs, loaded.outputs.indexOf(slot));

  const locked: { before?: ExpectedOutput; revised?: boolean } = {};
  const stamped = await updateExpectedOutputsLocked(
    params.sessionId,
    (current) => {
      locked.before = current[findSlotIndex(current, slotRef)];
      if (askRevised(locked.before, params.askVersion)) {
        locked.revised = true;
        return null;
      }
      const at = findSlotIndex(current, slotRef);
      const next = stampUnblocked(current, slotRef);
      // The receipt the room projector stamps the slot's cards from.
      return locked.before?.owner === "human"
        ? next.map((o, i) =>
            i === at ? { ...o, handedBackAt: new Date().toISOString() } : o
          )
        : next;
    },
    {
      actor: workUnitActorOf(params.userId, null),
      reason: "Handed back.",
      ...(opts.owe ? { owe: (tx) => opts.owe!(tx, locked.before) } : {}),
    }
  );
  if (locked.revised) return { status: "ask_revised" };
  if (!stamped) return { status: "not_found" };
  // Converged now, as the answer and attest doors do: the room's card and a
  // thread at the passage read "handed back" when this returns.
  const { projectRoomAsksNow } = await import("./room-projector.js");
  await projectRoomAsksNow(params.sessionId);

  return {
    status: "unblocked",
    expectedLabel: slot.label,
    kind: slot.kind,
    ...(locked.before ? { before: locked.before } : {}),
  };
}

/**
 * The labels an agent's hand-over of `slot` would newly pose to the person
 * with nothing it unblocks (`slotsMissingUnblocks` over the slot as it WILL be
 * stamped); empty = the hand-over says it. Pure.
 */
function handOverMissingUnblocks(
  slot: ExpectedOutput,
  params: Pick<
    BlockExpectedOutputParams,
    "blockedReason" | "why" | "ref" | "ask" | "unblocks"
  >
): string[] {
  const stamped = stampBlocked(
    [slot],
    slot.label,
    params.blockedReason,
    params.why,
    undefined,
    params.ref,
    params.ask,
    params.unblocks
  );
  return slotsMissingUnblocks([slot], stamped);
}

/**
 * Does an agent's hand-over of `slot` newly pose a question (handed to the
 * person anew, or re-posed with a changed ask: `posedBy`, the provenance
 * stamp's own rule)? Pure: it writes nothing, so a door that only CHECKS a
 * question (the room's, `checkRoomQuestionSlot`) asks it here instead of
 * stamping a slot itself.
 */
export function handOverPoses(
  slot: ExpectedOutput,
  params: HandOverFields
): boolean {
  const stamped = [handOverStamped(slot, params)];
  return stamped.some(posedBy([slot], stamped));
}

type HandOverFields = Pick<
  BlockExpectedOutputParams,
  "blockedReason" | "why" | "ref" | "ask" | "unblocks"
>;

/**
 * The slot as an agent's hand-over would stamp it (`stampBlocked`): what the
 * question checks read its stakes on. Pure.
 */
export function handOverStamped(
  slot: ExpectedOutput,
  params: HandOverFields
): ExpectedOutput {
  return stampBlocked(
    [slot],
    slot.label,
    params.blockedReason,
    params.why,
    undefined,
    params.ref,
    params.ask,
    params.unblocks
  )[0]!;
}

/**
 * Hand the named slot to the human, every other slot untouched. Pure, so the
 * rule is testable without a database.
 */
export function stampBlocked(
  outputs: ExpectedOutput[],
  target: string | SlotRef,
  blockedReason: BlockedReason,
  why?: string | null,
  now: Date = new Date(),
  /**
   * `undefined` leaves a stored pointer alone; `null` clears it — the same
   * three-state contract the wire uses, so the targeted door and the wholesale
   * patch cannot mean two different things by the same value.
   */
  ref?: OutputRef | null,
  /** Same three-state contract as `ref`. */
  ask?: SlotAsk | null,
  /** What the answer unblocks; `undefined` keeps a stored line. */
  unblocks?: string
): ExpectedOutput[] {
  const hit = stampTargets(outputs, target);
  const trimmed = (why ?? "").trim();
  const unblocking = (unblocks ?? "").trim();
  return outputs.map((o, i) => {
    if (!hit.has(i)) return o;
    // Spread, never re-list: a field added to `ExpectedOutput` tomorrow rides
    // through here untouched instead of being silently dropped.
    const withRef: ExpectedOutput = { ...o };
    if (ref === null) delete withRef.ref;
    else if (ref !== undefined) withRef.ref = ref;
    if (ask === null) delete withRef.ask;
    else if (ask !== undefined) withRef.ask = ask;
    // (Re)blocking ASKS anew: an answer to an earlier ask must not survive, or
    // once this one comes back the agent reads the old answer as the new one
    // (continuation packet `aiCanDo[].answer`, the `answered` nudge). It is
    // ARCHIVED, never dropped: what the person decided before stays readable.
    const answerHistory = archivedAnswerHistory(withRef);
    if (answerHistory) withRef.answerHistory = answerHistory;
    delete withRef.answer;
    delete withRef.answerPickedUpAt;
    // A relay pre-filled the OLD ask; it must not confirm the new one.
    delete withRef.pendingRelay;
    // The person set the OLD ask aside ("Later"); the new ask is a new
    // question and lands in their headline, never in Review later.
    delete withRef.laterUntil;
    return reconcileOwedSince(
      {
        ...withRef,
        owner: "human",
        blockedReason,
        ...(trimmed ? { why: trimmed } : {}),
        ...(unblocking ? { unblocks: unblocking } : {}),
      },
      now
    );
  });
}

/**
 * The agent reclaiming a slot it can now do: all four ownership fields go
 * together — and the `ask` with who asked it, which describes how the PERSON resolves the
 * blocker and means nothing on an agent-owned slot (see
 * `BlockExpectedOutputParams.ask`), with any relay waiting on the person's tap
 * of that ask (`pendingRelay`). `ref` stays: it describes the deliverable.
 *
 * The blocker (`blocks`, `blockerKey`, `clearedBy`, plan e7f753db §9) goes
 * with the ownership when the person's answer was what cleared it; when an
 * agent's run clears it (`blockerOutlivesHandBack`) it STAYS: the slot is now
 * the agent's runnable blocker and the thing stays blocked until that run
 * delivers the slot.
 *
 * `keepBlocker`: the person REFUSED the ask (`{ type: "declined" }`). The
 * slot goes back to the agent, but nothing moved, so the blocker stays
 * whatever clears it: dropping `blocks` there would show the thing unblocked
 * (`deriveThingBlocker`) on a no.
 * Pure.
 */
export function stampUnblocked(
  outputs: ExpectedOutput[],
  target: string | SlotRef,
  opts: { keepBlocker?: boolean } = {}
): ExpectedOutput[] {
  const hit = stampTargets(outputs, target);
  return outputs.map((o, i) => {
    if (!hit.has(i)) return o;
    const {
      owner: _owner,
      blockedReason: _blockedReason,
      why: _why,
      unblocks: _unblocks,
      unblocksTarget: _unblocksTarget,
      owedSince: _owedSince,
      ask: _ask,
      askedBy: _askedBy,
      askCause: _askCause,
      pendingRelay: _pendingRelay,
      ...rest
    } = o;
    if (opts.keepBlocker || blockerOutlivesHandBack(o.clearedBy)) return rest;
    const {
      blocks: _blocks,
      blockerKey: _blockerKey,
      clearedBy: _clearedBy,
      ...unblocked
    } = rest;
    return unblocked;
  });
}
