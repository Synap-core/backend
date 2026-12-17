/**
 * An agent took back its OWN question with `retireOutput` (`isOwnAsk`, applied
 * without a proposal): what the withdrawal settles beside the slot, in the
 * slot write's own transaction.
 *
 * Live 17 Dec 2026 (session 433f512b): the slot was retired, but the room
 * question filed on it stayed `open`, so the session still waited on the
 * person (`focusSessionWaitsOnPersonWhere`) and its `session.needs_you`
 * pointer surfaced in their headline (0 → 1) until the session closed; and
 * the withdrawal left no fact in the session's history. The relay door's
 * withdraw (`withdrawRelayedQuestion`) already closed its question and owed
 * `focus_session.question_withdrawn`; this is the same pair for the slot
 * door, so the two withdrawals read the same afterwards.
 *
 *   1. the agent's open room questions on that slot are closed `withdrawn`
 *      (`closeOpenRoomQuestions`, the one writer of that stamp);
 *   2. one `focus_session.question_withdrawn` fact is OWED in `tx`, so it
 *      commits iff the withdrawal does. The caller delivers it after commit
 *      (`dispatchOwed`) and settles the session's pointer rows
 *      (`settleSessionNeedsYou`).
 *
 * The slot is RETIRED (`retiredReason: "withdrawn"`), never handed back: the
 * agent declared it no longer needed (`handedBack: false`).
 */
import { closeOpenRoomQuestions } from "@synap/database";
import { oweEvent, type OweExecutor, type OwedEvent } from "@synap/events";
import {
  FOCUS_SESSION_QUESTION_WITHDRAW_ACTION,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "./lifecycle-events.js";

/** The note the fact carries: `retireOutput` takes none from the agent. */
export const OWN_ASK_RETIRED_NOTE =
  "The agent withdrew its own question (retireOutput): it no longer needs the answer.";

export async function oweOwnAskWithdrawn(
  tx: OweExecutor,
  p: {
    sessionId: string;
    /** The session's owner: the fact is theirs, as every slot fact is. */
    userId: string;
    workspaceId: string | null;
    channelId: string | null;
    agentUserId: string;
    /** The retired slot's label. */
    label: string;
    now: Date;
  }
): Promise<{ closedQuestionIds: string[]; event: OwedEvent }> {
  const withdrawnAt = p.now.toISOString();
  const closedQuestionIds = p.channelId
    ? await closeOpenRoomQuestions(
        tx as Parameters<typeof closeOpenRoomQuestions>[0],
        {
          channelId: p.channelId,
          askedBy: p.agentUserId,
          slotLabel: p.label,
          closed: {
            reason: "withdrawn",
            at: withdrawnAt,
            by: p.agentUserId,
            note: OWN_ASK_RETIRED_NOTE,
          },
        }
      )
    : [];
  const event = await oweEvent(tx, {
    subjectType: FOCUS_SESSION_SUBJECT_TYPE,
    action: FOCUS_SESSION_QUESTION_WITHDRAW_ACTION,
    subjectId: p.sessionId,
    userId: p.userId,
    workspaceId: p.workspaceId,
    sessionId: p.sessionId,
    agentUserId: p.agentUserId,
    source: "api",
    data: {
      sessionId: p.sessionId,
      expectedLabel: p.label,
      // The declared field names one question (the relay withdraw closes
      // exactly one); this door can close several on the slot, so every id
      // rides too. The payload is loose (`QuestionWithdrawnPayload`): the
      // extra key needs no catalog change.
      questionId: closedQuestionIds[0] ?? null,
      questionIds: closedQuestionIds,
      withdrawnBy: p.agentUserId,
      note: OWN_ASK_RETIRED_NOTE,
      handedBack: false,
      withdrawnAt,
    },
    delivery: "full",
  });
  return { closedQuestionIds, event };
}
