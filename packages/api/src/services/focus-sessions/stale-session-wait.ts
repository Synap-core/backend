/**
 * THE RECONCILER STALES A STOPPED SESSION (`stale_session`, reconciler slice
 * 3): a Wait whose effect marks a session that stopped on its own asks
 * `stale`, through the SAME door the hourly reaper uses (`staleStoppedSession`,
 * which re-asserts `sessionStoppedOnItsAsksWhere` in the session's lock). It
 * only marks: a stale session reopens on the next write, and nothing is closed,
 * deleted or woken.
 *
 * Off until switched on, like every reconciler effect (`WAIT_COVERAGE`,
 * `focus_session`): off logs and writes nothing (the Wait stays); shadow
 * records what it would do (the Wait ends `shadow_would_stale`) and writes
 * nothing; on stales the session. OUTSIDE a transaction, under the Wait's
 * claim: the door opens its own.
 *
 * No coverage pass makes these Waits yet (a later slice picks their
 * condition); this is the effect, ready to be named by one.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  eq,
  focusSessions,
  sessionStoppedOnItsAsksWhere,
} from "@synap/database";
import {
  RECONCILER_WAIT_ORIGIN,
  waitCoverageMode,
} from "@synap-core/types/waits";
import type { WaitEffectOutside } from "@synap/jobs/workers/waits.js";
import { staleStoppedSession } from "./stale-stopped-session.js";

const logger = createLogger({ module: "stale-session-wait" });

export const SHADOW_WOULD_STALE = "shadow_would_stale";

export function makeStaleSessionWaitEffect(
  opts: {
    modeOf?: () => "off" | "shadow" | "on";
    stale?: typeof staleStoppedSession;
  } = {}
): WaitEffectOutside {
  const modeOf = opts.modeOf ?? (() => waitCoverageMode("focus_session"));
  const stale = opts.stale ?? staleStoppedSession;
  return {
    origins: [RECONCILER_WAIT_ORIGIN],
    leaseSeconds: 120,
    async run({ wait, target, now }) {
      if (target.subjectType !== "focus_session") {
        return { status: "lost", outcomeCode: "not_a_session" };
      }
      const mode = modeOf();
      if (mode === "off") {
        logger.info(
          { waitId: wait.id, sessionId: target.subjectId },
          "reconciler is off for sessions: nothing marked"
        );
        // Judged again on a later tick, once it is switched on.
        return { status: "again", afterSeconds: 3600 };
      }
      if (mode === "shadow") {
        const [match] = await db
          .select({ id: focusSessions.id })
          .from(focusSessions)
          .where(
            and(
              eq(focusSessions.id, target.subjectId),
              sessionStoppedOnItsAsksWhere(now)
            )
          )
          .limit(1);
        if (!match) return { status: "lost", outcomeCode: "not_stopped" };
        logger.info(
          { waitId: wait.id, sessionId: target.subjectId },
          "reconciler SHADOW: would mark this session stale (nothing marked)"
        );
        return { status: "applied", outcomeCode: SHADOW_WOULD_STALE };
      }
      const done = await stale({ sessionId: target.subjectId, now });
      return done
        ? { status: "applied" }
        : { status: "lost", outcomeCode: "not_stopped" };
    },
  };
}

export const staleSessionWaitEffect = makeStaleSessionWaitEffect();
