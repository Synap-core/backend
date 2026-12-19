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
 * `superseded`...). A Wait that fired under a wake key an EARLIER fired Wait
 * of the session already carried (the same news delivered again after its
 * wake ran: the door answered `already`) woke nobody either, and is left out.
 * Both reads walk the subject index (`idx_waits_subject`), the probe too.
 */
import { and, drizzleSql, eq, inArray, waits } from "@synap/database";

export function firedSessionWakeWhere(sessionIds: readonly string[]) {
  return and(
    eq(waits.subjectType, "focus_session"),
    inArray(waits.subjectId, [...sessionIds]),
    eq(waits.state, "fired"),
    drizzleSql`${waits.then}->>'kind' = 'wake_session'`,
    drizzleSql`not exists (
      select 1 from waits earlier
       where earlier.subject_type = 'focus_session'
         and earlier.subject_id = ${waits.subjectId}
         and earlier.state = 'fired'
         and earlier."then"->>'kind' = 'wake_session'
         and earlier."then"->'params'->>'idempotencyKey' = ${waits.then}->'params'->>'idempotencyKey'
         and (earlier.settled_at, earlier.id) < (${waits.settledAt}, ${waits.id})
    )`
  )!;
}
