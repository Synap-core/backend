/**
 * THE FACTS THAT CHANGE A NEEDS-YOU ROW (lane C, slice C2), and what each one
 * is about. Every type is in the fact catalog (`OperationalEventTypes`).
 *
 * `session` = the projector recomputes that session's rows. `pending` = the
 * fact changes rows no projector reads yet: listed so the gap is written down,
 * never enqueued.
 */
import { FOCUS_SESSION_CLOSED_EVENT_TYPE } from "../../focus-sessions/close-event.js";

export type AttentionSubjectKind = "session" | "pending";

export const ATTENTION_FACT_TYPES = {
  "focus_session.transition.completed": "session",
  "focus_session.stage_changed.completed": "session",
  [FOCUS_SESSION_CLOSED_EVENT_TYPE]: "session",
  "focus_session.slot_asked.completed": "session",
  "focus_session.slot_answered.completed": "session",
  "focus_session.question_withdrawn.completed": "session",
  "focus_session.slot_handed_back.completed": "session",
  "focus_session.slot_attested.completed": "session",
  "focus_session.relay_corrected.completed": "session",
  "focus_session.triage_accepted.completed": "session",
  "focus_session.triage_discarded.completed": "session",
  "focus_session.conversion_reverted.completed": "session",
  "focus_session.agent_handed.completed": "session",
  "focus_session.run_ended.completed": "session",
  // A session output or ask changed state.
  "slot.transition.completed": "session",
  // Its session's rows (an agent's proposal is evidence the class reads).
  "proposal.transition.completed": "session",
  "playbook_run.transition.completed": "session",
  // TODO(C3): the thing an ask holds up (`blocks`) moved.
  "entity.transition.completed": "pending",
  // TODO(C3): notification rows.
  "notification.created.completed": "pending",
  // TODO(C3): access-request rows.
  "apiKey.create.completed": "pending",
  "apiKey.update.completed": "pending",
  "apiKey.revoke.completed": "pending",
  "apiKey.rotate.completed": "pending",
} as const satisfies Record<string, AttentionSubjectKind>;

/** Does a projector read rows for this fact type? */
export function isProjectedFactType(type: string): boolean {
  return (
    (ATTENTION_FACT_TYPES as Record<string, AttentionSubjectKind>)[type] ===
    "session"
  );
}
