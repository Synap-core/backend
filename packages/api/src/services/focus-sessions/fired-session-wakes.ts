/**
 * THE POD'S WAKES of a session, as one predicate on `waits`: each of the
 * session's own `wake_session` Waits that FIRED, i.e. the pod woke its holder
 * through the one wake door (`wake-session-wait.ts`): a lane's run ended or
 * the lane ended, a blocker delivered, the answer to a run that ended
 * blocked, a pause that asked to wake and that the pod resumed.
 *
 * Read by BOTH readers of a pod wake, so they cannot drift (plan ee2121e6
 * §E): `signalAt`'s fifth source (`session-signal-at.ts`, the CLI worker and
 * waker) and the change feed's `session_woken` (`session-changes.ts`: the
 * bridge, the CLI hook, `synap_wait_for_answer`, the computer long-poll).
 *
 * A Wait that ended any other way woke nobody (`resumed_by_hand`, `lost`,
 * `superseded`...). Each fired Wait is one wake: a news fact delivered again
 * after its Wait fired binds none (`bindSessionWake`). Both reads walk the
 * subject index (`idx_waits_subject`).
 */
import { and, drizzleSql, eq, inArray, waits } from "@synap/database";

export function firedSessionWakeWhere(sessionIds: readonly string[]) {
  return and(
    eq(waits.subjectType, "focus_session"),
    inArray(waits.subjectId, [...sessionIds]),
    eq(waits.state, "fired"),
    drizzleSql`${waits.then}->>'kind' = 'wake_session'`
  )!;
}
