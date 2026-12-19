/**
 * work.asks_per_day — how many questions agents put to the person each day
 * (plan b4e8769a §11.4 A5, friction: "a pod health metric tracks asks per
 * day").
 *
 * Measures: the asks POSED by an agent in the window, from their durable
 *   record (`focus_session.slot_asked.completed`: one fact per newly posed
 *   ask, owed in the write's transaction by `oweSlotsAsked` and appended to
 *   `events` when `dispatchOwed` delivers it; re-sending the same ask is not
 *   a second one, nor is re-wording one still open, `repose`), with an
 *   agent named (`askedByAgentUserId`). A person handing themselves a
 *   card is not an agent's question. Value = per day, one decimal.
 * Population: the whole pod.
 * Window: 7 days. Cadence: daily.
 * Marks: neutral; attention at {@link ASKS_PER_DAY_ATTENTION} a day or more
 *   (a DEFAULT: the founder may change it), the soft caps (3 open per
 *   session, 8 per agent per day) being per agent.
 * Breakdown: `asked` (the window's total), `agents` (how many asked),
 *   `topAgent` (the busiest agent's count).
 */

import { db, and, drizzleSql } from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE } from "../../../focus-sessions/lifecycle-events.js";
import type { MetricDefinition, MetricValue } from "../types.js";

export const ASKS_PER_DAY_WINDOW_DAYS = 7;
/** DEFAULT (named): this many agent asks a day reads attention. */
export const ASKS_PER_DAY_ATTENTION = 20;
const DAY_MS = 86_400_000;

/** PURE: the reading of the window's asks, per agent. */
export function shapeAsksPerDay(input: {
  /** Asks per agent in the window (agent user id → count). */
  byAgent: ReadonlyMap<string, number>;
  days: number;
}): MetricValue {
  const counts = [...input.byAgent.values()];
  const asked = counts.reduce((a, b) => a + b, 0);
  const perDay = Math.round((asked / input.days) * 10) / 10;
  const attention = perDay >= ASKS_PER_DAY_ATTENTION;
  return {
    value: perDay,
    mark: attention ? "attention" : "neutral",
    reason:
      `Agents asked the person ${asked} ${asked === 1 ? "question" : "questions"} in ${input.days} days, ${perDay} a day` +
      (attention ? `, ${ASKS_PER_DAY_ATTENTION} a day or more.` : "."),
    breakdown: {
      asked,
      agents: counts.length,
      topAgent: counts.length ? Math.max(...counts) : 0,
    },
  };
}

export const asksPerDayMetric: MetricDefinition = {
  key: "work.asks_per_day",
  section: "work",
  label: "Questions asked a day",
  unit: "count",
  cadence: "daily",
  windowDays: ASKS_PER_DAY_WINDOW_DAYS,
  subject: "event",
  async read(ctx) {
    const since = new Date(
      ctx.now.getTime() - ASKS_PER_DAY_WINDOW_DAYS * DAY_MS
    );
    const rows = await readEvents(
      { types: [FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE], since },
      (ev) => {
        const agent = drizzleSql<string>`${ev.c.data} ->> 'askedByAgentUserId'`;
        return db
          .select({ agent, n: drizzleSql<number>`count(*)::int` })
          .from(ev.from)
          .where(
            and(
              ev.where,
              drizzleSql`${agent} IS NOT NULL`,
              // A re-pose (new words on a question already open) is not a question.
              drizzleSql`${ev.c.data} ->> 'repose' IS DISTINCT FROM 'true'`
            )
          )
          .groupBy(agent);
      }
    );
    return shapeAsksPerDay({
      byAgent: new Map(rows.map((r) => [String(r.agent), Number(r.n)])),
      days: ASKS_PER_DAY_WINDOW_DAYS,
    });
  },
};
