/**
 * The focus-session lifecycle event names OTHER than close.
 *
 * `close-event.ts` owns the close pair (and the shared subject type, imported
 * here rather than re-declared). This file owns the Wave B verbs: triage
 * accept/discard, the session→project spawn, the session→playbook promote, and
 * the conversion revert.
 *
 * SAME GRAMMAR, SAME REASON. `emitSideEffects` composes
 * `${subjectType}.${action}.completed`, so the action segment is what an
 * automation rule is authored against — and the matcher grammar wants the PAST
 * mood. A present-tense action here ("spawn_project") makes every rule written
 * against it unbuildable, which is the defect
 * `rule-compile-or-refuse-shipped-2026-09-04` records. Hence `spawned_project`,
 * `triage_accepted`, `triage_discarded`, `conversion_reverted`.
 *
 * Never inline these literals: producers and consumers both import from here so
 * the emitted type and the persisted type cannot diverge.
 */

import { FOCUS_SESSION_SUBJECT_TYPE } from "./close-event.js";

export { FOCUS_SESSION_SUBJECT_TYPE };

/** A person took an agent/automation-originated session out of the triage lens. */
export const FOCUS_SESSION_TRIAGE_ACCEPT_ACTION = "triage_accepted" as const;
export const FOCUS_SESSION_TRIAGE_ACCEPTED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_TRIAGE_ACCEPT_ACTION}.completed` as const;

/** A person threw one away (the session is cancelled, not deleted). */
export const FOCUS_SESSION_TRIAGE_DISCARD_ACTION = "triage_discarded" as const;
export const FOCUS_SESSION_TRIAGE_DISCARDED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_TRIAGE_DISCARD_ACTION}.completed` as const;

/** A session became a project (structure-only conversion). */
export const FOCUS_SESSION_SPAWN_PROJECT_ACTION = "spawned_project" as const;
export const FOCUS_SESSION_SPAWNED_PROJECT_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_SPAWN_PROJECT_ACTION}.completed` as const;

/**
 * A session became a playbook. The promote door has existed since the
 * capability substrate but emitted NOTHING — no history row, no reactor hop —
 * so nothing downstream could see a promotion happen. Same pair as the others.
 */
export const FOCUS_SESSION_PROMOTE_ACTION = "promoted_playbook" as const;
export const FOCUS_SESSION_PROMOTED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_PROMOTE_ACTION}.completed` as const;

/** The undo: the conversion was reverted inside its window. */
export const FOCUS_SESSION_REVERT_ACTION = "conversion_reverted" as const;
export const FOCUS_SESSION_CONVERSION_REVERTED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_REVERT_ACTION}.completed` as const;

/**
 * The person answered what an agent asked about one slot (`answer-slot.ts`) —
 * from the needs-you tray or by replying to the agent's question in the room.
 * An answer is INPUT, never a delivery: a reactor may wake the asking agent on
 * it, and nothing may treat it as the slot being done.
 */
export const FOCUS_SESSION_SLOT_ANSWER_ACTION = "slot_answered" as const;
export const FOCUS_SESSION_SLOT_ANSWERED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_SLOT_ANSWER_ACTION}.completed` as const;

/**
 * The person said "I did this" about a slot they owed (`attestExpectedOutput`).
 * Unlike an answer this IS a delivery — the slot is `done` — and it is emitted
 * so the agent that handed the work over can be woken and a rule can react.
 */
export const FOCUS_SESSION_SLOT_ATTEST_ACTION = "slot_attested" as const;
export const FOCUS_SESSION_SLOT_ATTESTED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_SLOT_ATTEST_ACTION}.completed` as const;

/**
 * An agent POSED an ask to the person on one slot — the slot was handed to
 * them (`owner: 'human'`) carrying a typed `ask` (`slot-asked-event.ts`).
 * History only: the answer clears the ask from the slot, so without this row
 * the question as posed survived only inside the answer's snapshot — and not
 * at all for an ask nobody ever answered.
 */
export const FOCUS_SESSION_SLOT_ASK_ACTION = "slot_asked" as const;
export const FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_SLOT_ASK_ACTION}.completed` as const;

/**
 * The person said "Not what I said" about an answer an agent RELAYED from a
 * chat (`session-answer.ts`): the relayed answer — or the relay
 * still waiting for their tap — is dropped and the question is theirs again.
 * Carries the relaying agent (`relayedBy`) so a rule or a scorecard can count
 * an agent's misrelays.
 */
export const FOCUS_SESSION_RELAY_CORRECT_ACTION = "relay_corrected" as const;
export const FOCUS_SESSION_RELAY_CORRECTED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_RELAY_CORRECT_ACTION}.completed` as const;

/**
 * An agent WITHDREW a question it asked the person (`synap_relay_answer`
 * `disposition: 'withdrawn'`): its need is gone, and the slot, if it was the
 * person's, is the agent's again. The history row is the record of WHY the
 * person's turn was taken back (`note`, `withdrawnBy`) — a slot addressed by
 * label has no room question to carry the note.
 */
export const FOCUS_SESSION_QUESTION_WITHDRAW_ACTION =
  "question_withdrawn" as const;
export const FOCUS_SESSION_QUESTION_WITHDRAWN_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_QUESTION_WITHDRAW_ACTION}.completed` as const;

/**
 * The person said "Not mine" about a slot an agent handed them
 * (`focusSessions.unblockOutput`, `notMineSessionSlot`): the slot is the
 * agent's again, unanswered. Before this row the door wrote nothing, so the
 * agent got back a bare slot with no record of why (finding 278a866a). It is
 * history and a room line, never a wake: the agent reads it on its next turn.
 */
export const FOCUS_SESSION_SLOT_HAND_BACK_ACTION = "slot_handed_back" as const;
export const FOCUS_SESSION_SLOT_HANDED_BACK_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_SLOT_HAND_BACK_ACTION}.completed` as const;

/**
 * The session was HANDED to an agent (`attachSessionAgent`, the one append
 * door of its agents): put on the list, or handed again in another role. A
 * lead, a reaction or a Wait acts on it instead of polling the list.
 */
export const FOCUS_SESSION_AGENT_HAND_ACTION = "agent_handed" as const;
export const FOCUS_SESSION_AGENT_HANDED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_AGENT_HAND_ACTION}.completed` as const;

/**
 * A worker's RUN on the session ended and said how (`reportRunnerState`:
 * its verdict, its reason, its exit), owed with the runner rows' end write.
 */
export const FOCUS_SESSION_RUN_END_ACTION = "run_ended" as const;
export const FOCUS_SESSION_RUN_ENDED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_RUN_END_ACTION}.completed` as const;

/** An agent handed the session's person something (`needs-you-raised.ts`). */
export const FOCUS_SESSION_NEEDS_YOU_RAISE_ACTION = "needs_you_raised" as const;

/**
 * Something stopped the session (THE blocked fact) and, later, stopped
 * holding it. Owed by one door only, `session-blocks.ts`.
 */
export const FOCUS_SESSION_BLOCKED_ACTION = "blocked" as const;
export const FOCUS_SESSION_BLOCKED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_BLOCKED_ACTION}.completed` as const;
export const FOCUS_SESSION_BLOCK_LIFT_ACTION = "block_lifted" as const;
export const FOCUS_SESSION_BLOCK_LIFTED_EVENT_TYPE =
  `${FOCUS_SESSION_SUBJECT_TYPE}.${FOCUS_SESSION_BLOCK_LIFT_ACTION}.completed` as const;
