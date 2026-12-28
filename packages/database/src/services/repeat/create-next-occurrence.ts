/**
 * createNextOccurrence — THE door that makes a repeating item's next item
 * (time plan slice 11, founder 14 Dec 2026: "create the next one when due";
 * design proposal e4268207, session 9c36edea).
 *
 * Two WHENs call it, nothing else writes a next item:
 *   - closed:   the item moved into a `done` or `lost` category (the
 *               built-in reaction `builtin:closed-repeat-makes-next`, its
 *               `create_next_occurrence` effect, api; jobs already queued on
 *               `REPEAT_NEXT_QUEUE` before it are drained by that worker);
 *   - past_due: the item is still open after it fell due in its owner's
 *               zone: a date once its day has ended there, a timestamp once
 *               that instant passed (THE due rule, `isPastDueIn`; the
 *               hourly `REPEAT_PAST_DUE_SCAN_QUEUE` sweep, jobs).
 *
 * EXACTLY ONE NEXT ITEM. The next item carries `system_data.repeat =
 * {seriesId, previousId, slot, reason}`, and the unique partial index
 * `entities_repeat_previous_uq` (0523) refuses a second live row with the same
 * `previousId`. A double close, a close racing the sweep, a redelivered
 * transition or two workers all reach the insert; the loser's unique
 * violation is read as `exists`. There is no read-then-write guard: a read
 * first only saves the work of computing the date.
 *
 * WHO ACTS. The next item is the OWNER's (the item's `user_id`), written by
 * the system (`createdByKind: 'system'`). Setting the rule was the governed
 * act: an agent that writes `repeat` goes through `checkPermissionOrPropose`
 * like any property write, and the person's approval is the consent. So each
 * occurrence is not proposed again (the scheduled-sessions reasoning: "the
 * cron is the executor, not the author").
 *
 * LATE ITEMS follow ONE setting, `REPEAT_LATE_POLICY` (@synap-core/types/
 * repeat): `keep_and_one_more`, the founder's pick (14 Dec 2026, ask
 * `repeat-late-items` on session 9c36edea). A late item stays open and gets
 * one next item; none is made while the series already holds
 * `REPEAT_MAX_OPEN_PER_SERIES` (2) open items.
 *
 * AT MOST 2 OPEN PER SERIES, as a database fact. Only the past-due path can
 * grow a series' open count (a close removes one open item as it adds one).
 * So that path counts the series' open items and inserts in ONE transaction
 * holding a transaction-scoped advisory lock on the series: two sweeps (or a
 * sweep racing a reopen-then-late) can never both see room for one more. The
 * count reads the series through the expression index of 0527. A cheap first
 * check (the item it came from still open) spares the lock in the common
 * case; the locked count is the guarantee. The two other policies stay
 * refused (`policy_not_built`): the founder did not pick them.
 *
 * WHAT CARRIES OVER: kind, title, space, owner, every property (assignee,
 * priority, tags, inline content…) except the lifecycle status (the next item
 * is born in the kind's initial status) and completion stamps; the dates move
 * (due to the next slot, start/end/at by the same number of days); the rule
 * is carried pinned and counted down; project filings are carried. NOT
 * carried: a stored body document (its bytes live in object storage; the
 * inline `content` property is carried), comments, files, roles, history.
 *
 * THE NEXT ITEM'S FACT (`entity.create`) is owed in the transaction that
 * inserts it, whoever calls: the item and its event commit together or not at
 * all, and a call that makes nothing owes nothing. The owe is INJECTED, as the
 * proposal and Wait facts' are (`registerNextItemFactDoor`): this package
 * cannot import @synap/events. The caller delivers it (`factId`); if it does
 * not, the outbox does.
 *
 * Framework-free (@synap/database only) so the jobs worker calls it directly.
 * Dependencies are injected so a test can run the door on PGlite.
 */

import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createLogger } from "@synap-core/core";
import {
  REPEAT_LATE_POLICY,
  REPEAT_MAX_OPEN_PER_SERIES,
  REPEAT_PROPERTY,
  REPEAT_SYSTEM_DATA_KEY,
  formatRepeat,
  nextOccurrence,
  parseRepeat,
  shiftDateValue,
  type RepeatLatePolicy,
  type RepeatStamp,
} from "@synap-core/types/repeat";
import { isPastDueIn } from "@synap-core/types/time";
import { entities } from "../../schema/entities.js";
import { isUniqueViolation } from "../../utils/pg-errors.js";
import { holdNoticesUntilCommit } from "../../utils/request-write-context.js";
import type { EchoReceipt } from "../../repositories/base-repository.js";
import type { MessageFactTx } from "../../utils/emit-message-event.js";

const logger = createLogger({ module: "create-next-occurrence" });

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx / pglite)
type AnyDb = any;

/** A kind's dated fields by temporal role, and its lifecycle's property. */
export interface RepeatKindFields {
  due?: string;
  start?: string;
  end?: string;
  at?: string;
  /** The lifecycle's property slug (left out of the next item). */
  lifecycleSlug?: string | null;
}

export interface RepeatCreateInput {
  profileId: string | null;
  profileSlug: string;
  title: string;
  properties: Record<string, unknown>;
  systemData: Record<string, unknown>;
  workspaceId: string | null;
  homeWorkspaceId: string | null;
  userId: string;
  projectIds: string[];
}

/** The fact of a next item just inserted. */
export interface NextItemFact {
  /** The id and time its log row is appended under. */
  echo: EchoReceipt;
  entityId: string;
  userId: string;
  workspaceId: string | null;
  profileSlug: string;
  propertyKeys: string[];
}

/** The outbox door, injected by @synap/events (`NEXT_ITEM_FACT_DOOR`). */
export interface NextItemFactDoor {
  /** Owe the fact in `tx`. Throws on failure: the next item rolls back with it. */
  owe(tx: MessageFactTx, fact: NextItemFact): Promise<unknown>;
}

let factDoor: NextItemFactDoor | null = null;

/** Wired at module load by @synap/events (`owed-events.ts`). Last one wins. */
export function registerNextItemFactDoor(next: NextItemFactDoor | null): void {
  factDoor = next;
}

export interface RepeatNextDeps {
  db: AnyDb;
  /** The kind's dated fields and lifecycle property. */
  kindFields(
    profileId: string | null,
    workspaceId: string | null
  ): Promise<RepeatKindFields>;
  /** The owner's IANA zone (`personTimeZone`). */
  timeZoneOf(userId: string): Promise<string>;
  /** The projects the item is filed into (carried to the next item). */
  projectsOf(entityId: string): Promise<string[]>;
  /**
   * Create the row (`materializeEntity` + project links in production), inside
   * `tx`, its log row appended under `echo`.
   */
  create(
    input: RepeatCreateInput,
    tx: AnyDb,
    echo: EchoReceipt
  ): Promise<{ id: string }>;
}

export interface CreateNextOccurrenceInput {
  entityId: string;
  reason: RepeatStamp["reason"];
  /** Now (tests pin it). */
  now?: Date;
  /** When it was closed (X-FROM=DONE); defaults to now. */
  closedAt?: Date;
  /** Defaults to THE setting; a test may pass another. */
  policy?: RepeatLatePolicy;
}

export type CreateNextOccurrenceResult =
  | {
      status: "created";
      nextId: string;
      due: string;
      /** The fact owed with it: the caller delivers it (`dispatchOwed`). */
      factId: string;
    }
  | { status: "exists"; nextId: string | null }
  | {
      status: "skipped";
      reason:
        | "not_found"
        | "no_repeat"
        | "invalid_repeat"
        | "no_due_date"
        | "not_closed"
        | "not_late"
        | "previous_still_open"
        | "series_full"
        | "series_ended"
        | "policy_not_built";
      detail?: string;
    };

const CLOSED = new Set(["done", "lost"]);

/** Completion stamps a next item must not inherit. */
const COMPLETION_KEYS = ["completedAt", "closedAt", "doneAt", "completed"];

/** The live next item already made from `entityId`, if any. */
export async function findNextOccurrence(
  db: AnyDb,
  entityId: string
): Promise<string | null> {
  const [row] = (await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        sql`(${entities.systemData} #>> '{repeat,previousId}') = ${entityId}`,
        isNull(entities.deletedAt)
      )
    )
    .limit(1)) as Array<{ id: string }>;
  return row?.id ?? null;
}

function readStamp(systemData: unknown): RepeatStamp | null {
  const bag = (systemData ?? {}) as Record<string, unknown>;
  const stamp = bag[REPEAT_SYSTEM_DATA_KEY] as Partial<RepeatStamp> | undefined;
  return stamp &&
    typeof stamp.seriesId === "string" &&
    typeof stamp.previousId === "string"
    ? (stamp as RepeatStamp)
    : null;
}

function dateText(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value instanceof Date && !Number.isNaN(value.getTime()))
    return value.toISOString();
  return null;
}

export async function createNextOccurrence(
  input: CreateNextOccurrenceInput,
  deps: RepeatNextDeps
): Promise<CreateNextOccurrenceResult> {
  const now = input.now ?? new Date();
  const policy = input.policy ?? REPEAT_LATE_POLICY;
  const { db } = deps;

  const [item] = (await db
    .select({
      id: entities.id,
      userId: entities.userId,
      profileId: entities.profileId,
      type: entities.type,
      title: entities.title,
      properties: entities.properties,
      systemData: entities.systemData,
      statusCategory: entities.statusCategory,
      workspaceId: entities.workspaceId,
      homeWorkspaceId: entities.homeWorkspaceId,
    })
    .from(entities)
    .where(and(eq(entities.id, input.entityId), isNull(entities.deletedAt)))
    .limit(1)) as Array<{
    id: string;
    userId: string;
    profileId: string | null;
    type: string;
    title: string | null;
    properties: Record<string, unknown> | null;
    systemData: Record<string, unknown> | null;
    statusCategory: string | null;
    workspaceId: string | null;
    homeWorkspaceId: string | null;
  }>;
  if (!item) return { status: "skipped", reason: "not_found" };

  const properties = item.properties ?? {};
  const raw = properties[REPEAT_PROPERTY];
  if (raw === undefined || raw === null || raw === "")
    return { status: "skipped", reason: "no_repeat" };
  const parsed = parseRepeat(raw);
  if (!parsed.ok) {
    logger.warn(
      { entityId: item.id, reason: parsed.reason },
      "repeat: invalid rule, no next item"
    );
    return {
      status: "skipped",
      reason: "invalid_repeat",
      detail: parsed.reason,
    };
  }

  const isClosed =
    item.statusCategory !== null && CLOSED.has(item.statusCategory);
  if (input.reason === "closed" && !isClosed)
    return { status: "skipped", reason: "not_closed" };

  // Cheap read first (the unique index is the guarantee, not this).
  const already = await findNextOccurrence(db, item.id);
  if (already) return { status: "exists", nextId: already };

  const fields = await deps.kindFields(item.profileId, item.workspaceId);
  const dueSlug = fields.due ?? fields.start ?? fields.at;
  const due = dueSlug ? dateText(properties[dueSlug]) : null;
  if (!dueSlug || !due) return { status: "skipped", reason: "no_due_date" };

  const timeZone = await deps.timeZoneOf(item.userId);
  const stamp = readStamp(item.systemData);

  if (input.reason === "past_due") {
    if (isClosed) return { status: "skipped", reason: "not_late" };
    if (!isLate(due, timeZone, now))
      return { status: "skipped", reason: "not_late" };
    if (policy !== "keep_and_one_more")
      return { status: "skipped", reason: "policy_not_built", detail: policy };
    // The common case, without the lock: the item this one was made from is
    // still open, so the series already holds 2.
    if (stamp && (await isOpen(db, stamp.previousId)))
      return { status: "skipped", reason: "previous_still_open" };
  }

  const next = nextOccurrence({
    rule: parsed.rule,
    due,
    timeZone,
    now,
    closedAt: input.closedAt,
  });
  if (next.status === "ended")
    return { status: "skipped", reason: "series_ended", detail: next.reason };
  if (next.status === "invalid")
    return { status: "skipped", reason: "invalid_repeat", detail: next.reason };

  // The next item's properties: everything but the status and completion
  // stamps; the rule pinned and counted down; the dates moved.
  const carried: Record<string, unknown> = { ...properties };
  if (fields.lifecycleSlug) delete carried[fields.lifecycleSlug];
  for (const key of COMPLETION_KEYS) delete carried[key];
  carried[REPEAT_PROPERTY] = formatRepeat(next.rule);
  carried[dueSlug] = next.due;
  for (const slug of [fields.start, fields.end, fields.at]) {
    if (!slug || slug === dueSlug) continue;
    const value = dateText(properties[slug]);
    if (!value) continue;
    const moved = shiftDateValue(value, next.dayShift, timeZone);
    if (moved) carried[slug] = moved;
  }

  const nextStamp: RepeatStamp = {
    seriesId: stamp?.seriesId ?? item.id,
    previousId: item.id,
    slot: next.due,
    reason: input.reason,
  };

  try {
    const projectIds = await deps.projectsOf(item.id);
    const createInput: RepeatCreateInput = {
      profileId: item.profileId,
      profileSlug: item.type,
      title: item.title ?? "",
      properties: carried,
      systemData: { [REPEAT_SYSTEM_DATA_KEY]: nextStamp },
      workspaceId: item.workspaceId,
      homeWorkspaceId: item.homeWorkspaceId,
      userId: item.userId,
      projectIds,
    };
    const echo = {
      id: randomUUID(),
      at: new Date(),
      workspaceId: item.workspaceId,
    };
    const write = async (
      tx: AnyDb
    ): Promise<{ full: number } | { created: { id: string } }> => {
      // A close needs no lock (it cannot grow the open count); a past-due
      // next item is counted and inserted under the series lock.
      if (input.reason === "past_due") {
        await lockSeries(tx, nextStamp.seriesId);
        const open = await countOpenInSeries(tx, nextStamp.seriesId);
        if (open >= REPEAT_MAX_OPEN_PER_SERIES) return { full: open };
      }
      const created = await deps.create(createInput, tx, echo);
      if (!factDoor) {
        logger.warn(
          { nextId: created.id },
          "no next-item fact door registered (@synap/events never loaded): this item owes no entity.create"
        );
      }
      await factDoor?.owe(tx, {
        echo,
        entityId: created.id,
        userId: item.userId,
        workspaceId: item.workspaceId,
        profileSlug: item.type,
        propertyKeys: Object.keys(carried),
      });
      return { created };
    };
    const { result: outcome, release } = await holdNoticesUntilCommit<
      Awaited<ReturnType<typeof write>>
    >(() => db.transaction(write));
    await release().catch((err: unknown) =>
      logger.warn(
        { err, entityId: item.id },
        "a next item's held notice failed after its commit"
      )
    );
    if ("full" in outcome) {
      return {
        status: "skipped",
        reason: "series_full",
        detail: `${outcome.full} open`,
      };
    }
    return {
      status: "created",
      nextId: outcome.created.id,
      due: next.due,
      factId: echo.id,
    };
  } catch (err) {
    if (isUniqueViolation(err)) {
      // Someone made it first: exactly one next item, as the index says.
      return {
        status: "exists",
        nextId: await findNextOccurrence(db, item.id),
      };
    }
    throw err;
  }
}

/**
 * True when the item has fallen due in its owner's `timeZone`: THE due rule
 * (`isPastDueIn`, `@synap-core/types/time`), the one the status watcher's
 * "late" asks too. A date is due at the end of that day in the zone; a
 * timestamp at its instant.
 */
export function isLate(due: string, timeZone: string, now: Date): boolean {
  return isPastDueIn(due, timeZone, now);
}

/** The series' transaction-scoped lock: one past-due creation at a time. */
async function lockSeries(tx: AnyDb, seriesId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`repeat-series:${seriesId}`}))`
  );
}

/**
 * The series' open items (a category other than done or lost): its first
 * item (by primary key) and every item stamped with its seriesId (the 0527
 * expression index). A kind with no lifecycle has no "open" and counts none.
 */
export async function countOpenInSeries(
  db: AnyDb,
  seriesId: string
): Promise<number> {
  const res = await db.execute(sql`
    SELECT count(*)::int AS open
      FROM entities
     WHERE deleted_at IS NULL
       AND status_category IS NOT NULL
       AND status_category NOT IN ('done', 'lost')
       AND (id = ${seriesId}::uuid
            OR (system_data #>> '{repeat,seriesId}') = ${seriesId})`);
  const rows = Array.isArray(res)
    ? res
    : ((res as { rows?: unknown[] }).rows ?? []);
  return Number((rows[0] as { open?: unknown } | undefined)?.open ?? 0);
}

async function isOpen(db: AnyDb, entityId: string): Promise<boolean> {
  const [row] = (await db
    .select({ statusCategory: entities.statusCategory })
    .from(entities)
    .where(and(eq(entities.id, entityId), isNull(entities.deletedAt)))
    .limit(1)) as Array<{ statusCategory: string | null }>;
  // A kind with no lifecycle has no "open": it never holds its series back.
  if (!row || row.statusCategory === null) return false;
  return !CLOSED.has(row.statusCategory);
}
