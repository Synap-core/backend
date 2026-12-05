/**
 * The population the WORK metrics count: the sessions people and agents work
 * in. ONE predicate, so every work metric counts the same sessions.
 *
 * WHY NOT `sessionKindWhere("work")` ALONE. That kind reads a session started
 * on a playbook (`origin: 'playbook'`, or any `playbook_id` it was not
 * FOLLOWED with) as a `run` (`session-kind.ts`: "a session a person or an
 * agent starts on a playbook is stamped `origin: 'playbook'` and reads
 * `run`"). Over it, "work sessions on a playbook" would count only followed
 * sessions, and an inherited binding (`boundBy.rung = 'parent'`) could never
 * show. So the population is the agent doors' default one (decision
 * 90897bca): every session but the machine's: not a receipt (the agent-write
 * container), not an automation session (`automationSessionWhere`), not an
 * intake analysis run (`metadata.intake`, the third run marker of
 * `session-kind.ts`). DEFAULT (INFER): change it here, once, for all seven.
 */

import { and, drizzleSql, focusSessions, type SQL } from "@synap/database";
import {
  notAutomationSessionWhere,
  notReceiptWhere,
} from "../../../focus-sessions/session-kind.js";
import { TERMINAL_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import type { MetricContext } from "../types.js";

/** SQL: the row is a session people or agents work in. */
export function workSessionWhere(): SQL {
  return and(
    notReceiptWhere(),
    notAutomationSessionWhere(),
    drizzleSql`${focusSessions.metadata} #>> '{intake}' IS NULL`
  ) as SQL;
}

/** SQL: a work session started inside the window. */
export function startedInWindow(ctx: MetricContext, days: number): SQL {
  const { since, until } = windowOf(ctx.now, days);
  return and(
    workSessionWhere(),
    drizzleSql`${focusSessions.startedAt} >= ${since}::timestamptz`,
    drizzleSql`${focusSessions.startedAt} < ${until}::timestamptz`
  ) as SQL;
}

/** The statuses a session ENDS in: the declaration's `done` and `lost`. */
export const ENDED_STATUSES = TERMINAL_SESSION_STATUSES;

/** `[now - days, now)` as ISO strings (bound as `::timestamptz`). */
export function windowOf(
  now: Date,
  days: number
): { since: string; until: string } {
  return {
    since: new Date(now.getTime() - days * 86_400_000).toISOString(),
    until: now.toISOString(),
  };
}

/** A session's name in the person's words: its title, else its goal's start. */
export function sessionLabelSql(): SQL {
  return drizzleSql`coalesce(nullif(${focusSessions.title}, ''), left(${focusSessions.goal}, 80))`;
}

/** A share as a whole percent, for a reason sentence. */
export function pct(n: number, d: number): string {
  return `${Math.round((n / d) * 100)}%`;
}
