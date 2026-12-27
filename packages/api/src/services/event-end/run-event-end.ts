/**
 * Event end: a session bound to an event (event mode) moves to its `post` step
 * when the event is over.
 *
 * "Event mode" time-boxes a capture channel to an event through a focus session
 * whose `subjectEntityId` is the event; captures during the window link to it
 * through the `session --produced--> entity` edge. The end is a Wait
 * (`armEventEndWait`, @synap/database), and its effect here moves the session:
 *   updateFocusSession({ currentStage: 'post' })  →
 *   `focus_session.stage_changed`  →  the built-in rule
 *   `builtin:ended-event-gets-its-recap` enqueues the `session-recap` worker.
 *
 * It moves as the SESSION OWNER (no agentUserId) so it auto-applies: a system
 * mechanic, not an agent write; governance lives on the recap's follow-up
 * proposal, not here.
 */

import {
  and,
  armEventEndWait,
  db,
  drizzleSql,
  entities,
  eq,
  focusSessions,
  inArray,
  isNull,
  waits,
} from "@synap/database";
import { judgeWaitNow } from "@synap/jobs/workers/waits-wake.js";
import type { WaitEffectOutside } from "@synap/jobs/workers/waits.js";
import { createLogger } from "@synap-core/core";
import { DAY_MS } from "@synap-core/types/time";
import { EVENT_END_WAIT_ORIGIN } from "@synap-core/types/waits";
import { updateFocusSession } from "../focus-sessions/update-session.js";

const logger = createLogger({ module: "event-end" });

const POST_STAGE = "post";

/** How long one move holds its Wait; a runner that died is re-sent after it. */
const LEASE_SECONDS = 120;

/**
 * How long after its end an event is still caught up by the coverage pass (the
 * pod was off): an older one is left alone, its session is a stale one.
 */
const LOOKBACK_DAYS = 7;

/** Built on call: an import-time column read breaks suites that stub the db. */
const endDateOf = () =>
  drizzleSql<string | null>`${entities.properties}->>'endDate'`;

/**
 * The stamp the previous release put on an event whose end it had handled, in
 * place of a fired Wait. Goes with `PREVIOUS_RELEASE_QUEUES` (@synap/jobs
 * `previous-release.ts`), once no event of that time is within the lookback.
 */
const endAlreadyFired = () =>
  drizzleSql<boolean>`coalesce(${entities.systemData}->>'eventEndFired', 'false') = 'true'`;

/** The `advance_stage` effect of an event's end (`registerWaitEffect`, apps/api). */
export const eventEndWaitEffect: WaitEffectOutside = {
  origins: [EVENT_END_WAIT_ORIGIN],
  leaseSeconds: LEASE_SECONDS,
  async run({ wait, effect, now }) {
    const eventId = wait.subjectId;
    const [event] = await db
      .select({ endDate: endDateOf() })
      .from(entities)
      .where(and(eq(entities.id, eventId), isNull(entities.deletedAt)))
      .limit(1);
    if (!event) return { status: "lost", outcomeCode: "event_gone" };
    if (event.endDate !== effect.params?.endDate) {
      await armEventEndWait(db, eventId, now, now);
      return { status: "lost", outcomeCode: "end_moved" };
    }

    const session = await db.query.focusSessions.findFirst({
      where: and(
        eq(focusSessions.subjectEntityId, eventId),
        eq(focusSessions.status, "active")
      ),
      columns: { id: true, userId: true, currentStage: true },
    });
    if (!session) return { status: "applied", outcomeCode: "no_session" };
    if (session.currentStage === POST_STAGE) {
      return { status: "applied", outcomeCode: "already_there" };
    }
    // A throw leaves the Wait waiting: tried again once the claim ran out.
    const res = await updateFocusSession({
      sessionId: session.id,
      userId: session.userId,
      currentStage: POST_STAGE,
    });
    if (res.status === "updated") return { status: "applied" };
    logger.warn(
      { sessionId: session.id, status: res.status },
      "event-end: session stage move did not apply"
    );
    return { status: "lost", outcomeCode: "not_moved" };
  },
};

/**
 * THE `event_end` COVERAGE PASS (the waits tick, every 5 minutes), the net
 * under an end that moved or a lost Wait: every event an active session is bound
 * to, not in its `post` step, gets the Wait of the end it has now, unless that
 * end already has one waiting or fired. An end that passed since the session
 * was opened is judged at once. Reads active sessions, never the events.
 */
export async function coverEventEndWaits(
  now: Date = new Date()
): Promise<{ checked: number; armed: number }> {
  // Compared as text: a value that is no date is skipped, never cast.
  const from = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const bound = await db
    .selectDistinctOn([entities.id], {
      eventId: entities.id,
      endDate: endDateOf(),
      boundAt: focusSessions.createdAt,
      alreadyFired: endAlreadyFired(),
    })
    .from(focusSessions)
    .innerJoin(entities, eq(entities.id, focusSessions.subjectEntityId))
    .where(
      and(
        eq(focusSessions.status, "active"),
        drizzleSql`${focusSessions.currentStage} IS DISTINCT FROM ${POST_STAGE}`,
        eq(entities.type, "event"),
        isNull(entities.deletedAt),
        drizzleSql`${endDateOf()} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'`,
        drizzleSql`left(${endDateOf()}, 10) >= ${from}`
      )
    )
    .orderBy(entities.id, focusSessions.createdAt);
  if (bound.length === 0) return { checked: 0, armed: 0 };

  const known = await db
    .select({ eventId: waits.subjectId, then: waits.then })
    .from(waits)
    .where(
      and(
        eq(waits.subjectType, "entity"),
        inArray(
          waits.subjectId,
          bound.map((b) => b.eventId)
        ),
        eq(waits.origin, EVENT_END_WAIT_ORIGIN),
        inArray(waits.state, ["waiting", "fired"])
      )
    );
  const has = new Set(
    known.map((w) => `${w.eventId} ${String(w.then.params?.endDate)}`)
  );
  let armed = 0;
  for (const b of bound) {
    if (has.has(`${b.eventId} ${b.endDate}`)) continue;
    // Its session was moved then: one a person took back stays where it is. An
    // end moved to a later date is a new one.
    if (b.alreadyFired && Date.parse(String(b.endDate)) <= now.getTime()) {
      continue;
    }
    const r = await armEventEndWait(db, b.eventId, b.boundAt, now);
    if (r?.status !== "created") continue;
    armed += 1;
    if (r.wait.untilAt && r.wait.untilAt.getTime() <= now.getTime()) {
      await judgeWaitNow(r.wait.id);
    }
  }
  return { checked: bound.length, armed };
}
