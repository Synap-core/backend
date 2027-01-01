/**
 * THE REACTION LOG — what each rule did with each move it matched: applied it,
 * proposed it, or skipped it, and why. One `events` row per outcome, under the
 * rule (`subject_type = 'reaction'`, `subject_id` = the rule's id), owned by
 * the person whose thing moved.
 *
 * WHY `events`, written raw: it is the pod's history spine, and the history
 * rows the slot doors write (`focus_session.slot_asked`, `…slot_attested`) take the same path: an append with no fan-out. A reaction's
 * outcome is history, not a change: it must not reach webhooks, rules or Hub
 * SSE (a new external event type), and the moves it applied already carry
 * their own transition with a `cause`. `automation_runs` (the matcher's log)
 * cannot hold it: every row there names an automation, and a built-in rule
 * has none.
 *
 * Prior art (HubSpot's action log, Jira's per-rule audit): a skipped reaction
 * is logged WITH its reason (paused, loop guard, chain, conflict, moved
 * meanwhile), so "why did nothing happen" has an answer.
 */
import { randomUUID } from "node:crypto";
import {
  and,
  desc,
  eq,
  exists,
  inArray,
  not,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { DAY_MS } from "@synap-core/types/time";
import type * as schema from "../../schema/index.js";
import { readEvents } from "../../events/read-events.js";
import { events } from "../../schema/events.js";
import { proposals } from "../../schema/proposals.js";
import {
  personalRequestSql,
  personalRequestReadableWhere,
} from "../../utils/personal-proposal-targets.js";
import { uuidFromTextSql } from "../../utils/uuid-from-text.js";

type Db = PostgresJsDatabase<typeof schema>;

/** The `events.subject_type` of a reaction's log row. */
export const REACTION_LOG_SUBJECT_TYPE = "reaction";

/** What a rule did with one move it matched. */
export const REACTION_OUTCOMES = ["applied", "proposed", "skipped"] as const;
export type ReactionOutcome = (typeof REACTION_OUTCOMES)[number];

/** `reaction.applied` / `reaction.proposed` / `reaction.skipped`. */
export function reactionLogEventType(outcome: ReactionOutcome): string {
  return `reaction.${outcome}`;
}

export interface ReactionLogEntry {
  reactionId: string;
  outcome: ReactionOutcome;
  /** Why it was skipped (a stable code), or what it did. */
  code: string;
  /** In the person's words: the Rules list shows it (no ids, no internal words). */
  reason: string;
  /** The machine's detail (statuses, values, an error message), never shown as is. */
  detail?: string | null;
  /** The person whose thing moved (the log's owner). */
  userId: string;
  /**
   * The move that fired it (a receipt born decided: the receipt's id); null
   * when a fact fired it (a merged PR).
   */
  sourceTransitionId: string | null;
  /** What moved, for a reader: `<subjectType>:<subjectId>`, or the fact. */
  source: string;
  /** What it would move or moved: `<subjectType>:<subjectId>`. */
  target: string | null;
  /** The status it would move it to. */
  to: string | null;
  chainId: string | null;
  depth: number | null;
  proposalId?: string | null;
  sessionId?: string | null;
  workspaceId?: string | null;
}

/** Append the outcomes, one row each. Never fans out (see the header). */
export async function recordReactionOutcomes(
  db: Pick<Db, "insert">,
  entries: readonly ReactionLogEntry[]
): Promise<void> {
  if (entries.length === 0) return;
  await db.insert(events).values(
    entries.map((e) => ({
      id: randomUUID(),
      type: reactionLogEventType(e.outcome),
      subjectType: REACTION_LOG_SUBJECT_TYPE,
      subjectId: e.reactionId,
      userId: e.userId,
      source: "system",
      data: {
        reactionId: e.reactionId,
        outcome: e.outcome,
        code: e.code,
        reason: e.reason,
        detail: e.detail ?? null,
        sourceTransitionId: e.sourceTransitionId,
        source: e.source,
        target: e.target,
        to: e.to,
        chainId: e.chainId,
        depth: e.depth,
        ...(e.proposalId ? { proposalId: e.proposalId } : {}),
      },
      proposalId: e.proposalId ?? null,
      sessionId: e.sessionId ?? null,
      workspaceId: e.workspaceId ?? null,
    }))
  );
}

/** Longer than one job's tries last. */
const TRIES_WINDOW_MS = DAY_MS;

/**
 * What a RETRY of `sourceTransitionId`'s job still has to log: `entries` minus
 * the skips an earlier try logged (same rule, target and code), or a refusal
 * would show once per try because another rule keeps failing; and minus a skip
 * of what this rule already did to that target. A `failed` row
 * stays one per try: it counts the attempts.
 */
export async function withoutLoggedSkips(
  db: Pick<Db, "select">,
  sourceTransitionId: string,
  entries: readonly ReactionLogEntry[]
): Promise<ReactionLogEntry[]> {
  const said = (e: ReactionLogEntry) =>
    e.outcome === "skipped" && e.code !== "failed";
  const ids = [...new Set(entries.filter(said).map((e) => e.reactionId))];
  if (ids.length === 0) return [...entries];
  const since = new Date(Date.now() - TRIES_WINDOW_MS);
  const rows = await readEvents(
    { since, types: REACTION_OUTCOMES.map(reactionLogEventType) },
    (ev) =>
      db
        .select({ data: ev.c.data })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.subjectType, REACTION_LOG_SUBJECT_TYPE),
            inArray(ev.c.subjectId, ids),
            sql`${ev.c.data}->>'sourceTransitionId' = ${sourceTransitionId}`
          )
        )
  );
  const keyOf = (e: {
    reactionId?: unknown;
    target?: unknown;
    code?: unknown;
  }) => JSON.stringify([e.reactionId, e.target ?? null, e.code]);
  const logged = new Set(rows.map((r) => keyOf(r.data ?? {})));
  return entries.filter(
    (e) =>
      !said(e) ||
      ![e.code, "applied", "proposed"].some((code) =>
        logged.has(keyOf({ ...e, code }))
      )
  );
}

/** What a job sent again long after its fact still has to run. */
export interface ReactionsLeft {
  /** Does this rule run at all? */
  rule(reactionId: string): boolean;
  /** Is this write of a rule that runs still to be done? */
  write(reactionId: string, target: string): boolean;
}

/** The codes that end a rule's act on a target, whoever moved it. */
const ENDED_CODES: ReadonlySet<unknown> = new Set([
  "applied",
  "proposed",
  "moved_meanwhile",
]);

/**
 * What the last failed try of `sourceTransitionId`'s job left to do, read off
 * the log (`since`: when the fact happened). One try appends its rows in one
 * INSERT, so its `failed` rows share the newest time: those writes, and every
 * write not yet done of a rule whose plan failed (a row with no target).
 * No `failed` row at all (each try died before its append): everything the
 * log does not show as ended.
 */
export async function reactionsLeftBy(
  db: Pick<Db, "select">,
  sourceTransitionId: string,
  since: Date
): Promise<ReactionsLeft> {
  const rows = await readEvents(
    { since, types: REACTION_OUTCOMES.map(reactionLogEventType) },
    (ev) =>
      db
        .select({ data: ev.c.data, at: ev.c.timestamp })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.subjectType, REACTION_LOG_SUBJECT_TYPE),
            sql`${ev.c.data}->>'sourceTransitionId' = ${sourceTransitionId}`
          )
        )
  );
  const keyOf = (reactionId: unknown, target: unknown) =>
    JSON.stringify([reactionId, target ?? null]);
  const outcomes = rows.map(({ data, at }) => {
    const d = (data ?? {}) as Record<string, unknown>;
    return {
      reactionId: d.reactionId,
      code: d.code,
      key: keyOf(d.reactionId, d.target),
      at: new Date(at).getTime(),
    };
  });
  const ended = new Set(
    outcomes.filter((o) => ENDED_CODES.has(o.code)).map((o) => o.key)
  );
  const failures = outcomes.filter((o) => o.code === "failed");
  if (failures.length === 0) {
    return {
      rule: () => true,
      write: (id, target) => !ended.has(keyOf(id, target)),
    };
  }
  const lastTry = Math.max(...failures.map((o) => o.at));
  const left = failures.filter((o) => o.at === lastTry);
  const rules = new Set(left.map((o) => o.reactionId));
  const writes = new Set(left.map((o) => o.key));
  return {
    rule: (id) => rules.has(id),
    write: (id, target) =>
      writes.has(keyOf(id, target)) ||
      (writes.has(keyOf(id, null)) && !ended.has(keyOf(id, target))),
  };
}

/**
 * May `userId` read the log row whose `data` this is? What a rule did when a
 * personal request moved is that request's person's alone: the row names the
 * request as its source, its target or what the rule filed. `null`: a reader
 * of everybody's rows (pod health), who counts no personal request.
 */
export function reactionRequestVisibleWhere(
  data: AnyColumn | SQL,
  userId: string | null
): SQL {
  const refId = (key: "source" | "target") =>
    uuidFromTextSql(
      sql`substring(${data}->>${sql.raw(`'${key}'`)} from '^proposal:(.*)$')`
    );
  const readable =
    userId === null
      ? sql`NOT ${personalRequestSql()}`
      : personalRequestReadableWhere(userId);
  // Built as its own subquery: a relational read (`findMany`) moves every
  // column of its WHERE onto its own table, and would read `proposals.id` as
  // the log row's.
  return not(
    exists(
      new QueryBuilder()
        .select({ one: sql`1` })
        .from(proposals)
        .where(
          sql`${proposals.id} IN (${refId("source")}, ${refId("target")}, ${uuidFromTextSql(sql`${data}->>'proposalId'`)}) AND NOT (${readable})`
        )
    )
  );
}

/** One logged outcome, as a reader sees it (newest first). */
export interface ReactionLogRow extends Omit<ReactionLogEntry, "userId"> {
  at: string;
}

/**
 * A person's reaction log: what their rules did, newest first. Owner-floored
 * (`events.user_id`); narrowed to some rules when `reactionIds` is given.
 */
export async function listReactionOutcomes(
  db: Db,
  input: {
    userId: string;
    reactionIds?: readonly string[];
    /**
     * Only outcomes about this subject (`<subjectType>:<subjectId>`): it
     * moved (the source) or a rule moved, or would have moved, it (the target).
     */
    subject?: string;
    limit?: number;
  }
): Promise<ReactionLogRow[]> {
  const rows = await db
    .select({ data: events.data, at: events.timestamp })
    .from(events)
    .where(
      and(
        eq(events.subjectType, REACTION_LOG_SUBJECT_TYPE),
        eq(events.userId, input.userId),
        reactionRequestVisibleWhere(events.data, input.userId),
        input.reactionIds && input.reactionIds.length > 0
          ? inArray(events.subjectId, [...input.reactionIds])
          : undefined,
        input.subject
          ? or(
              sql`${events.data}->>'source' = ${input.subject}`,
              sql`${events.data}->>'target' = ${input.subject}`
            )
          : undefined
      )
    )
    .orderBy(desc(events.timestamp))
    .limit(Math.min(Math.max(input.limit ?? 50, 1), 200));
  return rows.map((r) => {
    const d = (r.data ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    return {
      reactionId: str(d.reactionId) ?? "",
      outcome: (str(d.outcome) ?? "skipped") as ReactionOutcome,
      code: str(d.code) ?? "",
      reason: str(d.reason) ?? "",
      detail: str(d.detail),
      sourceTransitionId: str(d.sourceTransitionId),
      source: str(d.source) ?? "",
      target: str(d.target),
      to: str(d.to),
      chainId: str(d.chainId),
      depth: typeof d.depth === "number" ? d.depth : null,
      proposalId: str(d.proposalId),
      at: (r.at instanceof Date ? r.at : new Date(r.at)).toISOString(),
    };
  });
}
