/**
 * Pod health, REACTIONS: the ONE grouped read of the reaction log that the
 * rule metrics share (`rule_outcomes`, `chain_depth`, `dead_rules`).
 *
 * Source: the reaction log (`@synap/database`
 * `services/lifecycle/reaction-log.ts`): one `events` row per outcome,
 * `subject_type = 'reaction'`, `subject_id` = the rule's id,
 * `data.outcome` applied / proposed / skipped, `data.code` the skip code
 * (`failed`, `chain_depth`, `paused`... `@synap/jobs/utils/reactions.ts`
 * `ReactionSkipCode`), `data.depth` the chain depth.
 *
 * Population: POD-WIDE (every person's rules; no owner floor, unlike the
 * person's own reader `listReactionOutcomes`). Window: `[since, until)` with a
 * constant lower bound on `events.timestamp` (a TimescaleDB hypertable),
 * served by `idx_events_subject (subject_type, subject_id, timestamp)`. One
 * read, `GROUP BY subject_id, outcome, code`: never a row download.
 */

import {
  db,
  and,
  eq,
  drizzleSql,
  REACTION_LOG_SUBJECT_TYPE,
  reactionRequestVisibleWhere,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import type { ReactionDeclaration } from "@synap/jobs/utils/reactions.js";

/** One group of the log: a rule's outcomes of one kind, with one code. */
export interface ReactionLogCount {
  reactionId: string;
  /** `applied` / `proposed` / `skipped` (as logged). */
  outcome: string;
  /** The skip code, or what it did; `""` when the row carried none. */
  code: string;
  n: number;
  /** The deepest chain among these rows; null when none carried a depth. */
  maxDepth: number | null;
}

/** At most this many objects in a reading's sample (the contract's cap). */
export const MAX_SAMPLE = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

/** PURE: the start of a window of `days` ending at `now`. */
export function windowStart(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/**
 * The reaction log, grouped per rule, outcome and code, over `[since,
 * until)`. THROWS on a failed read (the registry reports it).
 */
export async function readReactionLogCounts(
  since: Date,
  until: Date
): Promise<ReactionLogCount[]> {
  const rows = await readEvents({ since, until }, (ev) => {
    const outcome = drizzleSql<string>`${ev.c.data}->>'outcome'`;
    const code = drizzleSql<string>`coalesce(${ev.c.data}->>'code', '')`;
    return db
      .select({
        reactionId: ev.c.subjectId,
        outcome,
        code,
        n: drizzleSql<number>`count(*)::int`,
        maxDepth: drizzleSql<
          number | string | null
        >`max(case when jsonb_typeof(${ev.c.data}->'depth') = 'number' then (${ev.c.data}->>'depth')::numeric end)`,
      })
      .from(ev.from)
      .where(
        and(
          ev.where,
          eq(ev.c.subjectType, REACTION_LOG_SUBJECT_TYPE),
          reactionRequestVisibleWhere(ev.c.data, null)
        )
      )
      .groupBy(ev.c.subjectId, outcome, code);
  });
  return rows.map((r) => ({
    reactionId: r.reactionId,
    outcome: r.outcome ?? "",
    code: r.code ?? "",
    n: Number(r.n),
    maxDepth: r.maxDepth === null ? null : Number(r.maxDepth),
  }));
}

/** PURE: rule id → its plain title, from the one rules read. */
export function ruleTitles(
  rules: readonly Pick<ReactionDeclaration, "id" | "title">[]
): Map<string, string> {
  return new Map(rules.map((r) => [r.id, r.title]));
}

/** PURE: a rule's name in the person's words (never its id). */
export function ruleLabel(
  id: string,
  titles: ReadonlyMap<string, string>
): string {
  return titles.get(id) ?? "A rule that is no longer declared";
}

/** PURE: a share as a percent a person reads ("4.5%"). */
export function percent(share: number): string {
  return `${Math.round(share * 1000) / 10}%`;
}
