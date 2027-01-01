/**
 * THE FACTS THAT CHANGE A NEEDS-YOU ROW (lane C, slice C2), and what each one
 * moves. Every type is in the fact catalog (`OperationalEventTypes`).
 *
 * `session` = the projector recomputes that session's rows; any other target is
 * a person family (`person-projector.ts`), recomputed for the people the fact
 * may move. An empty list is a gap written down: never enqueued.
 *
 * What moves with no fact at all is brought right by the 5-minute tick, and
 * named there (`no-event.ts`).
 */
import { FOCUS_SESSION_CLOSED_EVENT_TYPE } from "../../focus-sessions/close-event.js";
import type { PersonFamily } from "./kinds.js";

/** `thing` = the rows ABOUT the entity that moved (`targetsAbout`). */
export type AttentionTarget = "session" | "thing" | PersonFamily;

export const ATTENTION_FACT_TYPES = {
  // A session finishing or closing also settles its unfinished capture.
  "focus_session.transition.completed": ["session", "capture"],
  "focus_session.stage_changed.completed": ["session"],
  [FOCUS_SESSION_CLOSED_EVENT_TYPE]: ["session", "capture"],
  "focus_session.slot_asked.completed": ["session"],
  "focus_session.slot_answered.completed": ["session"],
  "focus_session.question_withdrawn.completed": ["session"],
  "focus_session.slot_handed_back.completed": ["session"],
  "focus_session.slot_attested.completed": ["session"],
  "focus_session.relay_corrected.completed": ["session"],
  "focus_session.triage_accepted.completed": ["session"],
  "focus_session.triage_discarded.completed": ["session"],
  "focus_session.conversion_reverted.completed": ["session"],
  "focus_session.agent_handed.completed": ["session"],
  "focus_session.run_ended.completed": ["session"],
  // A session output or ask changed state.
  "slot.transition.completed": ["session"],
  // Its session's rows (an agent's proposal is evidence the class reads), and
  // the clusters of the people who review it.
  "proposal.created.completed": ["session", "proposal"],
  // An approval may land something only the person can turn on.
  "proposal.transition.completed": ["session", "proposal", "access"],
  "playbook_run.transition.completed": ["session"],
  "capture.complete.completed": ["capture"],
  "notification.created.completed": ["notification"],
  // A key minted or widened settles the request that asked for it.
  "apiKey.create.completed": ["access"],
  "apiKey.update.completed": ["access"],
  "apiKey.revoke.completed": ["access"],
  "apiKey.rotate.completed": ["access"],
  "access_request.decided.completed": ["access"],
  // A proposed decision accepted, or the thing an ask holds up moved.
  "entity.transition.completed": ["thing"],
} as const satisfies Record<string, readonly AttentionTarget[]>;

/** What a fact of this type recomputes; empty = nothing. */
export function targetsOfFact(type: string): readonly AttentionTarget[] {
  return (
    (ATTENTION_FACT_TYPES as Record<string, readonly AttentionTarget[]>)[
      type
    ] ?? []
  );
}

/** Does a projector read rows for this fact type? */
export function isProjectedFactType(type: string): boolean {
  return targetsOfFact(type).length > 0;
}
