/**
 * THE TIMEOUT ARM of a decision (founder decision P5; lead default C,
 * 23 Nov 2026): a `proposed` decision may carry `answerBy` (when it is due)
 * and `defaultOption` (the option key, `value ?? label`, taken if nobody
 * answers). Past `answerBy`, the hourly lifecycle sweep
 * ({@link sweepDecisionTimeouts}):
 *
 *   · APPLIES the default only when the PERSON set it: the decision is
 *     accepted with that option through THE decision door
 *     (`updateDecisionEntity`, as the owner, like an answer), with a
 *     rationale line, a `systemData.decidedByTimeout` record, and one notice
 *     (`decision.decided_by_timeout`). Accepting it is what settles its arms
 *     (`decision-arms.ts`, through the unblock reactor);
 *   · otherwise only REMINDS: an agent's default, no default, or a default
 *     the decision does not list never decides for the person. One notice
 *     per due date (`decision.overdue`), "N steps wait".
 *
 * WHEN (Waits plan W5c): ON TIME, through a Wait. The hourly sweep binds, for
 * every `proposed` decision due within its 24-hour horizon, one Wait
 * at the moment `answerBy` falls due ({@link answerByWaitUntil}: a deadline
 * day's END in the owner's zone), `then: settle_arms` (origin
 * `decision_timeout`, {@link bindDecisionTimeoutWait}); the Waits' minute
 * tick fires it within a minute of that moment, and its effect
 * ({@link decisionTimeoutWaitEffect}) runs the SAME settle under the Wait's
 * claim. The sweep stays the net (a decision due before its first sweep, or
 * one with no Wait), and claims the decision's Wait before it settles, so the
 * two never act twice on one due date.
 *
 * WHO SET THE DEFAULT is the pod's fact, never the caller's: the rule about a
 * decision's writes stamps `systemData.defaultOptionBy` ({@link stampDefaultOptionAuthor})
 * from the write's own `events` row (`agent_user_id` / `is_agent`). No entity
 * door writes `systemData`. A missing or unreadable stamp, or one for another
 * value, reads as NOT the person's: it reminds, never decides (fail closed).
 */
import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  claimWait,
  createWait,
  eq,
  fireWait,
  isNull,
  notInArray,
  drizzleSql,
  entities,
  events,
  focusSessions,
  links,
  liveLinkWhere,
  personTimeZone,
  profileSlugScopeCondition,
  safeCalendarDaySql,
  safeTimestamptzSql,
  supersedeWait,
  waits,
  uuidFromTextSql,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { isUuid } from "@synap-core/types/property-render";
import {
  addCalendarDays,
  dueAtIn,
  instantIn,
  wholeDayOf,
  windowMs,
} from "@synap-core/types/time";
import { waitUntilOf } from "@synap-core/types/waits";
import type {
  WaitEffectOutside,
  WaitRunResult,
} from "@synap/jobs/workers/waits.js";
import { decisionRecordView } from "@synap-core/types/ask";
import { DEPENDENCY_LINK_TYPE } from "@synap-core/types/connections";
import { TERMINAL_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { NotificationService } from "../../notifications/NotificationService.js";
import {
  DecisionUpdateNotLandedError,
  updateDecisionEntity,
} from "./decision-entity-door.js";
// Read at call time only: the reactor imports this module back.
import { DECISION_PROFILE_SLUG } from "./decision-ask-reactor.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";

const logger = createLogger({ module: "decision-timeout" });

/** `systemData` key: who set the current `defaultOption`. */
export const DEFAULT_OPTION_BY_KEY = "defaultOptionBy" as const;
/** `systemData` key: the decision was accepted by its timeout. */
export const DECIDED_BY_TIMEOUT_KEY = "decidedByTimeout" as const;
/** `systemData` key: the due date the overdue notice was sent for. */
const OVERDUE_NOTIFIED_KEY = "overdueNotifiedFor" as const;

// `type:` keys so the registry's source-scan producer check sees them.
const DECIDED = { type: "decision.decided_by_timeout" } as const;
const OVERDUE = { type: "decision.overdue" } as const;
export const DECIDED_BY_TIMEOUT_NOTIFICATION_TYPE = DECIDED.type;
export const DECISION_OVERDUE_NOTIFICATION_TYPE = OVERDUE.type;

/** Most decisions the sweep settles per tick. */
export const DECISION_TIMEOUT_SWEEP_LIMIT = 200;
/** How far ahead the sweep binds a decision's Wait. */
const DECISION_TIMEOUT_HORIZON_MS = windowMs("decisionTimeoutHorizon");

/** The owner's zone, read once per sweep per owner (a cache the caller holds). */
async function ownerTimeZone(
  userId: string,
  cache?: Map<string, string>
): Promise<string> {
  const known = cache?.get(userId);
  if (known) return known;
  const zone = await personTimeZone(db, userId);
  cache?.set(userId, zone);
  return zone;
}

export interface DefaultOptionAuthor {
  /** The `defaultOption` value this stamp attests. */
  option: string;
  kind: "person" | "agent" | "unknown";
  userId: string | null;
  /** When the write that set it happened (its event's time). */
  at: string;
}

export type DecisionTimeoutPlan =
  | { action: "wait" }
  | { action: "apply"; option: string }
  | {
      action: "remind";
      reason: "no_default" | "agent_default" | "unknown_option";
    };

/**
 * What the timeout does to ONE decision now. Pure. Only a `proposed`
 * decision past a valid `answerBy` acts; it applies only a default the
 * person set (the stamp attests THIS value) that the decision lists.
 */
export function planDecisionTimeout(input: {
  status: string | null;
  answerBy: unknown;
  defaultOption: unknown;
  defaultOptionBy: unknown;
  optionKeys: readonly string[];
  now: Date;
  /** The owner's zone: a date-only `answerBy` is due at that day's start in it. */
  timeZone?: string | null;
}): DecisionTimeoutPlan {
  if (input.status !== "proposed") return { action: "wait" };
  const due = answerByDueAt(input.answerBy, input.timeZone);
  if (!due || due.getTime() > input.now.getTime()) return { action: "wait" };
  const option =
    typeof input.defaultOption === "string" && input.defaultOption.trim()
      ? input.defaultOption
      : null;
  if (!option) return { action: "remind", reason: "no_default" };
  if (!input.optionKeys.includes(option)) {
    return { action: "remind", reason: "unknown_option" };
  }
  const by = input.defaultOptionBy as Partial<DefaultOptionAuthor> | null;
  return by && by.kind === "person" && by.option === option
    ? { action: "apply", option }
    : { action: "remind", reason: "agent_default" };
}

/**
 * WHEN a decision's `answerBy` is due, or null when it names no date. An
 * `answerBy` is a DEADLINE (THE ONE DATE RULE, `dueAtIn`,
 * `@synap-core/types/time`): a whole day (`2026-12-20`, or that day at
 * midnight UTC) falls due at the END of that day in the owner's zone (UTC
 * when none is known), never at midnight UTC; a time with no offset
 * (`2026-12-20T09:00`) is read in the owner's zone, never the server's; an
 * instant is due at that instant. The sweep, the plan and the decision's
 * Wait ({@link answerByWaitUntil}) all read this one rule.
 */
export function answerByDueAt(
  answerBy: unknown,
  timeZone?: string | null
): Date | null {
  const at = dueAtIn(answerBy, timeZone || undefined);
  return at === null ? null : new Date(at);
}

/**
 * The `until` of a decision's timeout Wait: the moment {@link answerByDueAt}
 * names, as a Wait spells it. A Wait on a date is a TRIGGER (it fires at the
 * START of its day), so a deadline day stays a day and its Wait waits on the
 * NEXT day (`answerBy: 2026-12-20` waits on `date:2026-12-21`, the end of
 * the 20th in the owner's zone); a time is its instant, read in the owner's
 * zone when it has no offset. Null when `answerBy` names no date.
 */
export function answerByWaitUntil(
  answerBy: unknown,
  timeZone?: string | null
): { date: string } | null {
  if (typeof answerBy !== "string") return null;
  const day = wholeDayOf(answerBy);
  if (day) return { date: addCalendarDays(day, 1) };
  const at = instantIn(answerBy, timeZone || undefined);
  return at === null ? null : { date: new Date(at).toISOString() };
}

/**
 * The sweep's net, in SQL: a stored `answerBy` read as the EARLIEST moment it
 * can be due, or NULL when it is neither an instant nor a calendar day: the
 * value less 14 hours (UTC+14, the earliest zone, is that far ahead), so no
 * owner is missed. A day falls due at its END in the owner's zone, later
 * than its UTC start; a time with no offset is read as its day's UTC start
 * (it falls due in the owner's zone no earlier than that less 14 hours); an
 * instant with its offset is read up to 14 hours early, which only binds its
 * Wait sooner. Read as a
 * time, never compared as text
 * (`2026-12-18T09:00:00+10:00` is before `2026-12-17T23:30:00.000Z`, though
 * it sorts after it). The exact moment is the plan's, per owner.
 * Never throws on a bad value ({@link safeTimestamptzSql}).
 */
const ANSWER_BY_TEXT = drizzleSql`(${entities.properties} ->> 'answerBy')`;
/** A time with NO offset (`2026-12-20T09:00`): its day is the net's floor. */
const ANSWER_BY_LOCAL_PATTERN =
  "^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\\.[0-9]{1,6})?)?$";
const ANSWER_BY_LOCAL_DAY_SQL = drizzleSql`(CASE WHEN ${ANSWER_BY_TEXT} ~ ${ANSWER_BY_LOCAL_PATTERN}::text THEN ${safeCalendarDaySql(drizzleSql`left(${ANSWER_BY_TEXT}, 10)`)} END)`;
const ANSWER_BY_EARLIEST_SQL = drizzleSql`(coalesce(${safeTimestamptzSql(ANSWER_BY_TEXT)}, ${safeCalendarDaySql(ANSWER_BY_TEXT)}, ${ANSWER_BY_LOCAL_DAY_SQL}) - interval '14 hours')`;

/** The author kind an `events` row names: an agent identity = an agent. */
export function authorKindOfEvent(
  row: { agentUserId: string | null; isAgent: boolean | null } | undefined
): DefaultOptionAuthor["kind"] {
  if (!row) return "unknown";
  return row.agentUserId || row.isAgent ? "agent" : "person";
}

/**
 * Stamp who set a decision's `defaultOption`, from the write's own `events`
 * row (`eventId`). Called by the rule about a decision's writes, on a create or
 * an update that changed `defaultOption`. A cleared default drops the stamp.
 * Either way the "already reminded" mark goes: a new default is looked at again
 * on the next tick.
 *
 * A write already stamped, or older than the one stamped, changes nothing: the
 * rule's jobs may run twice or out of order, and the person must never be made
 * the author of a default an agent set after them. A failure throws: the job
 * retries it.
 */
export async function stampDefaultOptionAuthor(
  decisionId: string,
  eventId: string | null | undefined
): Promise<void> {
  const [row] = await db
    .select({
      type: entities.type,
      properties: entities.properties,
      systemData: entities.systemData,
    })
    .from(entities)
    .where(eq(entities.id, decisionId))
    .limit(1);
  if (!row || row.type !== DECISION_PROFILE_SLUG) return;
  const value = (row.properties as Record<string, unknown> | null)
    ?.defaultOption;
  if (typeof value !== "string" || !value.trim()) {
    await db
      .update(entities)
      .set({
        systemData: drizzleSql`${entities.systemData} - ${DEFAULT_OPTION_BY_KEY}::text - ${OVERDUE_NOTIFIED_KEY}::text`,
      })
      .where(eq(entities.id, decisionId));
    return;
  }
  const [event] = eventId
    ? await db
        .select({
          agentUserId: events.agentUserId,
          isAgent: events.isAgent,
          userId: events.userId,
          timestamp: events.timestamp,
        })
        .from(events)
        .where(eq(events.id, eventId))
        .limit(1)
    : [];
  const at = new Date(event?.timestamp ?? Date.now()).toISOString();
  const stamped = (row.systemData as Record<string, unknown> | null)?.[
    DEFAULT_OPTION_BY_KEY
  ] as Partial<DefaultOptionAuthor> | undefined;
  if (event && stamped?.at && stamped.at >= at) return;
  const stamp: DefaultOptionAuthor = {
    option: value,
    kind: authorKindOfEvent(event),
    userId: event?.agentUserId ?? event?.userId ?? null,
    at,
  };
  await db
    .update(entities)
    .set({
      systemData: drizzleSql`(coalesce(${entities.systemData}, '{}'::jsonb) - ${OVERDUE_NOTIFIED_KEY}::text) || jsonb_build_object(${DEFAULT_OPTION_BY_KEY}::text, ${JSON.stringify(stamp)}::jsonb)`,
    })
    .where(eq(entities.id, decisionId));
}

/**
 * The hourly net: every `proposed` decision whose `answerBy` passed, read
 * owner by owner through the kind door, each owner's oldest due first; one
 * already reminded for this due date is left out (so the batch never fills
 * with the same ones). Returns how many it decided.
 */
export async function sweepDecisionTimeouts(
  now: Date = new Date()
): Promise<number> {
  const started = Date.now();
  // Read as a time (never as text); the exact moment, in the owner's zone,
  // is checked by the plan.
  const horizon = new Date(now.getTime() + DECISION_TIMEOUT_HORIZON_MS);
  const due = and(
    isNull(entities.deletedAt),
    drizzleSql`coalesce(${entities.status}, ${entities.properties} ->> 'decisionStatus') = 'proposed'`,
    drizzleSql`${ANSWER_BY_EARLIEST_SQL} < ${horizon.toISOString()}::timestamptz`,
    drizzleSql`(${entities.systemData} ->> ${OVERDUE_NOTIFIED_KEY}) is distinct from (${entities.properties} ->> 'answerBy')`
  );
  // The owners with something due, then each owner's decisions through THE
  // kind door (`profileSlugScopeCondition`, under that owner's facet scope).
  const owners = await db
    .selectDistinct({ userId: entities.userId })
    .from(entities)
    .where(due);
  const rows: DecisionRow[] = [];
  for (const { userId } of owners) {
    if (rows.length >= DECISION_TIMEOUT_SWEEP_LIMIT) break;
    const isDecision = await profileSlugScopeCondition(
      db,
      DECISION_PROFILE_SLUG,
      await resolveFacetVisibilityScope(userId, undefined)
    );
    rows.push(
      ...(await db
        .select({
          id: entities.id,
          userId: entities.userId,
          workspaceId: entities.workspaceId,
          title: entities.title,
          status: entities.status,
          properties: entities.properties,
          systemData: entities.systemData,
        })
        .from(entities)
        .where(and(eq(entities.userId, userId), isDecision, due))
        .orderBy(drizzleSql`${ANSWER_BY_EARLIEST_SQL} asc`)
        .limit(DECISION_TIMEOUT_SWEEP_LIMIT - rows.length))
    );
  }

  let decided = 0;
  const zones = new Map<string, string>();
  for (const row of rows) {
    try {
      const answerBy = (row.properties as Record<string, unknown> | null)
        ?.answerBy;
      const timeZone = await ownerTimeZone(row.userId, zones);
      const dueAt = answerByDueAt(answerBy, timeZone);
      if (!dueAt || dueAt.getTime() > now.getTime()) {
        // Due within the horizon: its Wait settles it on time.
        await bindDecisionTimeoutWait(row, timeZone);
        continue;
      }
      // One runner per due date: the decision's Wait, when it has one, is
      // claimed first (its effect claims it too). Only the claim's WINNER
      // acts: `leased` (the Wait's run holds it), `conflict` (it ended
      // between the lookup and the claim) and `not_found` are left alone.
      // The lease runs from this row's own time (the sweep's clock plus the
      // time the batch has taken so far), not the sweep's start.
      const at = new Date(now.getTime() + (Date.now() - started));
      const waitId = await timeoutWaitIdOf(row, timeZone);
      if (waitId) {
        const claim = await claimWait(
          db,
          {
            id: waitId,
            until: new Date(at.getTime() + DECISION_TIMEOUT_CLAIM_S * 1000),
          },
          at
        );
        if (claim.status !== "claimed") continue;
      }
      // The batch was read before the loop: a Wait that fired since (and
      // ended, so no claim found it) already settled it. Settle from the
      // decision as it is NOW; the decision's own mark covers the rest.
      const fresh = await readDecision(row.id);
      const out = fresh
        ? await settleDecisionTimeout(fresh, now, timeZone)
        : "gone";
      // The sweep acted in the Wait's place: it ends as its own run would.
      if (waitId) await endTimeoutWait(waitId, out, at);
      if (out === "decided") decided++;
    } catch (err) {
      logger.error(
        { err, decisionId: row.id },
        "decision timeout failed — next tick"
      );
    }
  }
  return decided;
}

type DecisionRow = {
  id: string;
  userId: string;
  workspaceId: string | null;
  title: string | null;
  status: string | null;
  properties: unknown;
  systemData: unknown;
};

/**
 * What one settle did. `decided_first`: the decision was answered, or
 * taken by another timeout runner, meanwhile (its mark: nothing written). `refused`: the door refused
 * for good (gone, forbidden, filed as a proposal): never retried. `gone`:
 * the decision is no more.
 */
type DecisionTimeoutOutcome =
  "decided" | "reminded" | "waiting" | "decided_first" | "refused" | "gone";

/** The columns a settle reads. */
async function readDecision(id: string): Promise<DecisionRow | null> {
  const [row] = await db
    .select({
      id: entities.id,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
      title: entities.title,
      status: entities.status,
      properties: entities.properties,
      systemData: entities.systemData,
    })
    .from(entities)
    .where(and(eq(entities.id, id), isNull(entities.deletedAt)))
    .limit(1);
  return row ?? null;
}

/**
 * A refusal of the decision door that the same call meets again (the Waits
 * rule: an ANSWER, never a throw): its code. `null` = a transient fault (a
 * lost connection, a timeout, an internal error): thrown, retried.
 */
const PERMANENT_REFUSALS = new Set<TRPCError["code"]>([
  "BAD_REQUEST",
  "CONFLICT",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "PRECONDITION_FAILED",
  "UNPROCESSABLE_CONTENT",
]);
function doorRefusal(err: unknown): string | null {
  if (err instanceof DecisionUpdateNotLandedError) return err.status;
  if (err instanceof TRPCError && PERMANENT_REFUSALS.has(err.code)) {
    return err.code;
  }
  return null;
}

async function settleDecisionTimeout(
  row: DecisionRow,
  now: Date,
  timeZone: string
): Promise<DecisionTimeoutOutcome> {
  const props = (row.properties ?? {}) as Record<string, unknown>;
  const system = (row.systemData ?? {}) as Record<string, unknown>;
  const view = decisionRecordView(props);
  const plan = planDecisionTimeout({
    status:
      row.status ??
      (typeof props.decisionStatus === "string" ? props.decisionStatus : null),
    answerBy: props.answerBy,
    defaultOption: props.defaultOption,
    defaultOptionBy: system[DEFAULT_OPTION_BY_KEY],
    optionKeys: view.options.map((o) => o.key),
    now,
    timeZone,
  });
  if (plan.action === "wait") return "waiting";
  const title = row.title ?? "A decision";
  const waiting = await countWaitingSteps(row.id);

  if (plan.action === "apply") {
    const label =
      view.options.find((o) => o.key === plan.option)?.label ?? plan.option;
    const before =
      typeof props.rationale === "string" ? props.rationale.trim() : "";
    // ONE timeout decides it: the record is taken FIRST, by a
    // compare-and-set on the decision row (still `proposed`, not yet decided
    // by a timeout for this date). A second runner (the sweep and the Wait),
    // or one holding a stale copy, finds it taken and writes nothing.
    const mark = {
      option: plan.option,
      answerBy: String(props.answerBy),
      at: now.toISOString(),
    };
    if (!(await markDecidedByTimeout(row.id, mark))) return "decided_first";
    try {
      await updateDecisionEntity(
        { userId: row.userId, workspaceId: row.workspaceId },
        row.id,
        {
          decisionStatus: "accepted",
          chosenOption: plan.option,
          decidedAt: now.toISOString(),
          rationale: [
            before,
            `Decided by timeout: no answer by ${String(props.answerBy)}, so the default you set ("${label}") applied.`,
          ]
            .filter(Boolean)
            .join("\n\n"),
        }
      );
    } catch (err) {
      // Not decided: the mark goes back (a retry, or the next tick, may).
      await unmarkDecidedByTimeout(row.id, mark.at).catch((e) =>
        logger.warn({ err: e, decisionId: row.id }, "timeout mark not returned")
      );
      const refusal = doorRefusal(err);
      if (refusal === null) throw err;
      logger.warn(
        { decisionId: row.id, refusal },
        "decision timeout: the decision door refused — not retried"
      );
      return "refused";
    }
    await notify(DECIDED.type, row, {
      decisionId: row.id,
      decisionTitle: title,
      chosenOption: label,
      waitingSteps: waiting,
    });
    return "decided";
  }
  // Reminded once per due date (the sweep and the Wait alike): the mark is
  // taken FIRST, by a compare-and-set, so a second runner sends nothing; a
  // notice that fails gives the mark back, so the next run sends it.
  const answerBy = String(props.answerBy);
  if (!(await markOverdueNotified(row.id, answerBy))) return "reminded";
  try {
    await notify(OVERDUE.type, row, {
      decisionId: row.id,
      decisionTitle: title,
      waitingSteps: waiting,
      answerBy,
    });
  } catch (err) {
    await unmarkOverdueNotified(row.id, answerBy).catch((e) =>
      logger.warn({ err: e, decisionId: row.id }, "overdue mark not returned")
    );
    throw err;
  }
  return "reminded";
}

/**
 * Take the "decided by timeout" record of a decision still `proposed` and
 * not yet decided by a timeout for this due date; false if it was not.
 */
async function markDecidedByTimeout(
  id: string,
  mark: { option: string; answerBy: string; at: string }
): Promise<boolean> {
  const rows = await db
    .update(entities)
    .set({
      systemData: drizzleSql`coalesce(${entities.systemData}, '{}'::jsonb) || jsonb_build_object(${DECIDED_BY_TIMEOUT_KEY}::text, ${JSON.stringify(mark)}::jsonb)`,
    })
    .where(
      and(
        eq(entities.id, id),
        isNull(entities.deletedAt),
        drizzleSql`coalesce(${entities.status}, ${entities.properties} ->> 'decisionStatus') = 'proposed'`,
        drizzleSql`(${entities.systemData} -> ${DECIDED_BY_TIMEOUT_KEY}::text ->> 'answerBy') is distinct from ${mark.answerBy}::text`
      )
    )
    .returning({ id: entities.id });
  return rows.length > 0;
}

/** Give the record back (the door did not decide), only if it is ours. */
async function unmarkDecidedByTimeout(id: string, at: string): Promise<void> {
  await db
    .update(entities)
    .set({
      systemData: drizzleSql`${entities.systemData} - ${DECIDED_BY_TIMEOUT_KEY}::text`,
    })
    .where(
      and(
        eq(entities.id, id),
        drizzleSql`(${entities.systemData} -> ${DECIDED_BY_TIMEOUT_KEY}::text ->> 'at') = ${at}::text`
      )
    );
}

/** Take the "reminded for this due date" mark; false if it was taken. */
async function markOverdueNotified(
  id: string,
  answerBy: string
): Promise<boolean> {
  const rows = await db
    .update(entities)
    .set({
      systemData: drizzleSql`coalesce(${entities.systemData}, '{}'::jsonb) || jsonb_build_object(${OVERDUE_NOTIFIED_KEY}::text, ${answerBy}::text)`,
    })
    .where(
      and(
        eq(entities.id, id),
        drizzleSql`(${entities.systemData} ->> ${OVERDUE_NOTIFIED_KEY}) is distinct from ${answerBy}::text`
      )
    )
    .returning({ id: entities.id });
  return rows.length > 0;
}

/** Give the mark back (its notice failed), only if it is still this date's. */
async function unmarkOverdueNotified(
  id: string,
  answerBy: string
): Promise<void> {
  await db
    .update(entities)
    .set({
      systemData: drizzleSql`${entities.systemData} - ${OVERDUE_NOTIFIED_KEY}::text`,
    })
    .where(
      and(
        eq(entities.id, id),
        drizzleSql`(${entities.systemData} ->> ${OVERDUE_NOTIFIED_KEY}) = ${answerBy}::text`
      )
    );
}

// ── The Wait (W5c) ────────────────────────────────────────────────────────

/** The `origin` of a decision's timeout Wait. */
export const DECISION_TIMEOUT_WAIT_ORIGIN = "decision_timeout";
/** How long a runner's claim on a decision's Wait holds. */
const DECISION_TIMEOUT_CLAIM_S = 300;

/**
 * Bind a decision's timeout Wait at its `answerBy` (idempotent: the one
 * already waiting on that date stands). A decision whose date moved gets a
 * Wait for the new date; the old one finds it not due and ends. Never
 * throws: the sweep stays the net.
 */
export async function bindDecisionTimeoutWait(
  row: Pick<DecisionRow, "id" | "userId" | "workspaceId" | "properties">,
  /** The owner's zone (read when omitted): a calendar day is due at its start there. */
  timeZone?: string
): Promise<void> {
  const answerBy = (row.properties as Record<string, unknown> | null)?.answerBy;
  if (!answerByDueAt(answerBy)) return;
  try {
    const zone = timeZone ?? (await ownerTimeZone(row.userId));
    const until = answerByWaitUntil(answerBy, zone);
    if (!until) return;
    // Already bound for this date: nothing to write (the hourly sweep sees
    // the same decision every hour until its date). The door's unique index
    // makes a racing second bind a no-op as well.
    if (await timeoutWaitIdOf(row, zone)) return;
    const r = await createWait(db, {
      userId: row.userId,
      workspaceId:
        row.workspaceId && isUuid(row.workspaceId) ? row.workspaceId : null,
      subjectType: "entity",
      subjectId: row.id,
      // A deadline day stays a day: the Wait waits on the NEXT day's start
      // in the owner's zone (`answerByWaitUntil`), the ref the effect and
      // `timeoutWaitIdOf` compare. Never re-spelled as midnight UTC.
      until,
      timeZone: zone,
      then: { kind: "settle_arms", params: { answerBy } },
      origin: DECISION_TIMEOUT_WAIT_ORIGIN,
    });
    if (r.status === "invalid") {
      logger.warn(
        { decisionId: row.id, message: r.message },
        "decision timeout: its Wait could not be stored — the sweep settles it"
      );
    }
  } catch (err) {
    logger.warn(
      { err, decisionId: row.id },
      "decision timeout: binding its Wait failed — the sweep settles it"
    );
  }
}

/** The decision's waiting timeout Wait for its CURRENT answerBy, or null. */
async function timeoutWaitIdOf(
  row: Pick<DecisionRow, "id" | "properties">,
  timeZone: string
): Promise<string | null> {
  const answerBy = (row.properties as Record<string, unknown> | null)?.answerBy;
  const until = waitUntilOf(answerByWaitUntil(answerBy, timeZone), {
    timeZone,
  });
  if (!until) return null;
  const [w] = await db
    .select({ id: waits.id })
    .from(waits)
    .where(
      and(
        eq(waits.subjectType, "entity"),
        eq(waits.subjectId, row.id),
        eq(waits.origin, DECISION_TIMEOUT_WAIT_ORIGIN),
        eq(waits.untilRef, until.ref),
        eq(waits.state, "waiting")
      )
    )
    .limit(1);
  return w?.id ?? null;
}

/**
 * THE TIMEOUT AS A WAIT'S EFFECT (`settle_arms`, origin `decision_timeout`):
 * the same settle the sweep runs ({@link settleDecisionTimeout}: only the
 * person's default decides, anything else reminds), outside a transaction
 * under the Wait's claim (it writes through the decision door and sends a
 * notice). A decision no longer due on this Wait's date (decided, its date
 * moved, gone), or one the decision door refuses for good, ends the Wait
 * superseded with that code ({@link waitAnswerOf}); only a transient fault
 * throws (the Wait stays waiting). Registered at boot by apps/api.
 */
export const decisionTimeoutWaitEffect: WaitEffectOutside = {
  origins: [DECISION_TIMEOUT_WAIT_ORIGIN],
  leaseSeconds: DECISION_TIMEOUT_CLAIM_S,
  async run({ wait, now }) {
    const row = await readDecision(wait.subjectId);
    if (!row) return { status: "lost", outcomeCode: "gone" };
    const answerBy = (row.properties as Record<string, unknown> | null)
      ?.answerBy;
    // A failed zone read throws: a transient fault, the Wait stays waiting.
    const timeZone = await personTimeZone(db, row.userId);
    // Its date moved: the Wait of the new date (bound by the sweep) acts.
    if (
      waitUntilOf(answerByWaitUntil(answerBy, timeZone), { timeZone })?.ref !==
      wait.untilRef
    ) {
      return { status: "lost", outcomeCode: "answer_by_moved" };
    }
    return waitAnswerOf(await settleDecisionTimeout(row, now, timeZone));
  },
};

/**
 * How a settle ends the decision's Wait (the Waits rule, waits.ts): done
 * (decided or reminded) fires it; anything else is an ANSWER that ends it
 * superseded with its code (`not_due`: decided or answered already;
 * `decided_first`; `refused`; `gone`). A transient fault never gets here: it
 * throws, and the Wait stays waiting.
 */
function waitAnswerOf(out: DecisionTimeoutOutcome): WaitRunResult {
  switch (out) {
    case "decided":
    case "reminded":
      return { status: "applied" };
    case "waiting":
      return { status: "lost", outcomeCode: "not_due" };
    default:
      return { status: "lost", outcomeCode: out };
  }
}

/** The sweep settled under the Wait's claim: end the Wait as its run would. */
async function endTimeoutWait(
  waitId: string,
  out: DecisionTimeoutOutcome,
  at: Date
): Promise<void> {
  const answer = waitAnswerOf(out);
  try {
    if (answer.status === "applied") await fireWait(db, { id: waitId }, at);
    else if (answer.status === "lost") {
      await supersedeWait(
        db,
        { id: waitId, outcomeCode: answer.outcomeCode },
        at
      );
    }
  } catch (err) {
    // Left claimed: once the claim runs out its own run finds nothing due.
    logger.warn({ err, waitId }, "decision timeout: ending its Wait failed");
  }
}

/** Open steps that wait on the decision (any `blocked_by`, arm or not). */
async function countWaitingSteps(decisionId: string): Promise<number> {
  const [r] = await db
    .select({ n: drizzleSql<number>`count(distinct ${links.fromId})::int` })
    .from(links)
    .innerJoin(
      focusSessions,
      eq(focusSessions.id, uuidFromTextSql(drizzleSql`${links.fromId}`))
    )
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, DEPENDENCY_LINK_TYPE),
        eq(links.fromType, "session"),
        eq(links.toType, "entity"),
        eq(links.toId, decisionId),
        // SESSION-KIND-LENS-EXEMPT: the pod's own count of steps waiting.
        notInArray(focusSessions.status, [...TERMINAL_SESSION_STATUSES])
      )
    );
  return r?.n ?? 0;
}

async function notify(
  type: typeof DECIDED.type | typeof OVERDUE.type,
  row: DecisionRow,
  data: Record<string, unknown>
): Promise<void> {
  await NotificationService.create({
    type,
    userId: row.userId,
    workspaceId: row.workspaceId,
    sourceType: "system",
    sourceId: row.id,
    groupKey: `${type}:${row.id}:${String((row.properties as Record<string, unknown> | null)?.answerBy ?? "")}`,
    data,
  });
}
