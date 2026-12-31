/**
 * `measure.check`'s READ: run one cell-bridge read op server-side, through the
 * SAME tRPC procedure each page host maps it to (pod-admin
 * `html-bridge-reads.ts`, the desktop's Hub REST twins), and compare the one
 * number it yields with the criterion's bar. Never a second query engine.
 *
 * WHO READS: `ctx.userId` in a person context (no agent, not the hub door),
 * exactly like `lens.page`. In an evaluation that is the session OWNER
 * (`evaluate.ts` passes the owner as the run's user), so a measure sees what
 * the owner sees and never more. THE SPACE is the run's (`ctx.workspaceId`:
 * the session's), stamped here; a measure's params never carry it
 * (`pickBridgeParams` drops it). A pod-wide run reads the owner's floor.
 *
 * A check that names a GOAL (`trackId`) has no space: it reads the goal's
 * project across every space the owner may read. A run sits in the project's
 * home space while the records live in their kinds' spaces, so the run's space
 * counted 0 there: "two invoices are paid" never passed, "none is overdue"
 * always did. When the project holds things the owner may not read and they
 * could turn the result around, the check is refused: unmeasured, never met.
 *
 * Every refusal is a thrown error, so the evaluator records the criterion as
 * UNMEASURED with the reason, never as a failure (`capabilityVerdict`).
 */

import { TRPCError } from "@trpc/server";
import { db, eq, personTimeZone } from "@synap/database";
import { projectTracks } from "@synap/database/schema";
import {
  TIME_READ_CAPS,
  cellBridgeListKeys,
  pickBridgeParams,
  type EntityAggregateFn,
} from "@synap-core/types/cell-bridge";
import {
  nounInSentence,
  resolveRecordKind,
} from "@synap-core/types/vocabulary";
import { periodStartIn, todayInTimeZone } from "@synap-core/types/time";
import type { ViewFilter } from "@synap-core/types";
import type { Context } from "../../context.js";
import type { BoardColumn } from "../tracks/goal-not-filed.js";
import type { BuiltinVerbContext } from "./builtin-verbs.js";
import {
  MEASURE_CHECK_VERB,
  compareMeasure,
  measureCheckParams,
  measureValue,
  moreCouldChange,
  type MeasureDetail,
  type MeasureLabels,
  type MeasureOp,
  type MeasureReduce,
} from "./measure-check.js";

type Params = Record<string, string | number | boolean>;

const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;
const bool = (v: unknown): boolean | undefined =>
  typeof v === "boolean" ? v : undefined;
function int(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}
function defined<T extends Record<string, unknown>>(input: T): T {
  return Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== undefined)
  ) as T;
}

/** The read ran and no number can be trusted from it: never a failed read. */
export class NotMeasurable extends Error {}

/** It was counted, and things the reader may not see could change the result. */
export class NotAllSeen extends NotMeasurable {}

/** It was counted, and records of the goal's job not filed there could change it. */
export class NotAllFiled extends NotAllSeen {}

/** What a goal's check says while its project holds nothing of that kind. */
export const nothingToCountYet = (profileSlug: string): string =>
  `Nothing to count yet: this goal's project holds no ${nounInSentence(resolveRecordKind(profileSlug))}. File each one into this project, and the check counts them.`;

/** The same of a check narrowed by its own period, statuses or filters. */
export const nothingMatchesYet = (profileSlug: string): string =>
  `Nothing to count yet: no ${nounInSentence(resolveRecordKind(profileSlug))} in this goal's project matches this check.`;

/**
 * When the goal began, and whose it is; `undefined` for one that is not there
 * (the read says so).
 */
async function goalOf(
  trackId: string
): Promise<{ began: Date; ownerId: string } | undefined> {
  const [row] = await db
    .select({
      createdAt: projectTracks.createdAt,
      userId: projectTracks.userId,
    })
    .from(projectTracks)
    .where(eq(projectTracks.id, trackId))
    .limit(1);
  return row ? { began: row.createdAt, ownerId: row.userId } : undefined;
}

/**
 * The zone a check's calendar is cut in: the goal OWNER's (`users.timezone`),
 * as every goal sweep reads it; a check that names no goal, its run's
 * person's. Never the server's, never the viewer's device.
 */
async function measureTimeZone(
  goal: { ownerId: string } | undefined,
  runUserId: string
): Promise<string> {
  return personTimeZone(db, goal?.ownerId ?? runUserId);
}

/** The labels the kind declares for the fields an aggregate reads. */
async function aggregateLabels(p: Params): Promise<MeasureLabels> {
  const field = str(p.field);
  const dateField = str(p.dateField);
  const { declaredLabels } = await import("../../utils/entity-list-filters.js");
  const labels = await declaredLabels(
    str(p.profileSlug)!,
    [field, dateField].filter((s): s is string => !!s)
  );
  return {
    ...(field && labels[field] ? { field: labels[field] } : {}),
    ...(dateField && labels[dateField] ? { dateField: labels[dateField] } : {}),
  };
}

/** What a pod read refuses BY NAME. tRPC wraps a plain failure in another code. */
const REFUSED: ReadonlySet<TRPCError["code"]> = new Set([
  "BAD_REQUEST",
  "FORBIDDEN",
  "NOT_FOUND",
  "PRECONDITION_FAILED",
]);

/**
 * Did the check get an ANSWER it cannot be measured (a status that is gone,
 * records out of reach), or did the read FAIL (the database was away)? Only
 * the first says anything about the check.
 */
export function isNotMeasurable(err: unknown): err is Error {
  return (
    err instanceof NotMeasurable ||
    (err instanceof TRPCError && REFUSED.has(err.code))
  );
}

/** How `lifecycle.throughput` is read for a measure. */
interface ThroughputRead {
  /** The zone its buckets are cut in: the goal owner's. */
  timeZone: string;
  /** Read one more bucket and leave the running one out. */
  dropCurrent: boolean;
}

/** The answer of one measure op, read as `userId` in `workspaceId`. */
async function readOp(
  op: MeasureOp,
  p: Params,
  lens: { userId: string; workspaceId: string | null },
  { boardDays, notBefore }: MeasureOptions = {},
  /** The measure's own filters (`MEASURE_FILTER_OPS`), already parsed. */
  filters?: ViewFilter[],
  throughput?: ThroughputRead
): Promise<unknown> {
  const callerCtx = {
    db,
    authenticated: true,
    userId: lens.userId,
    workspaceId: null,
    agentUserId: null,
    isHubProtocol: false,
    // A criterion is graded right after its run's own writes: the needs-you
    // count must read them, never an answer kept from before.
    freshAttention: true,
  } as unknown as Context;
  const ws = str(p.trackId) ? undefined : (lens.workspaceId ?? undefined);
  switch (op) {
    case "entities.list": {
      const { entitiesRouter } = await import("../../routers/entities.js");
      const entities = entitiesRouter.createCaller(callerCtx);
      // `total` counts every match; one row is enough to get it.
      return entities.list(
        defined({
          profileSlug: str(p.profileSlug),
          facetSlug: str(p.facetSlug),
          includeDescendants: bool(p.includeDescendants),
          filters,
          limit: 1,
          offset: 0,
          workspaceId: ws,
        })
      );
    }
    case "entities.aggregate": {
      const input = defined({
        profileSlug: str(p.profileSlug)!,
        field: str(p.field)!,
        // The procedure validates it (`ENTITY_AGGREGATE_FNS`).
        fn: str(p.fn) as EntityAggregateFn,
        statuses: cellBridgeListKeys(p.statuses ?? "") ?? undefined,
        dateField: str(p.dateField),
        windowDays: int(p.windowDays, 1, TIME_READ_CAPS.dated.narrowedDays),
        trackId: str(p.trackId),
        filters,
        workspaceId: ws,
      });
      if (notBefore) {
        // What the procedure does not take: the same read, called itself.
        const { aggregateEntities } =
          await import("../../routers/entities/read.js");
        return aggregateEntities(
          input,
          { userId: lens.userId, workspaceId: null },
          { notBefore }
        );
      }
      const { entitiesRouter } = await import("../../routers/entities.js");
      return entitiesRouter.createCaller(callerCtx).aggregate(input);
    }
    case "lifecycle.board": {
      const days = int(p.windowDays, 1, TIME_READ_CAPS.dated.narrowedDays);
      const input = defined({
        profileSlug: str(p.profileSlug)!,
        trackId: str(p.trackId),
        window: days ? { days } : undefined,
        // Counts only: no cards.
        firstN: 0,
        column: str(p.column),
        limit: str(p.column) ? 1 : undefined,
        workedBy: bool(p.workedBy),
        workspaceId: ws,
      });
      if (boardDays || notBefore || filters) {
        // What the procedure does not take: the same read, called itself.
        const { boardInput, readBoard } = await import("../lifecycle/board.js");
        const parsed = boardInput.parse(input);
        return readBoard(
          boardDays ? { ...parsed, window: { days: boardDays } } : parsed,
          { userId: lens.userId, workspaceId: null },
          undefined,
          notBefore,
          filters
        );
      }
      const { lifecycleRouter } = await import("../../routers/lifecycle.js");
      const lifecycle = lifecycleRouter.createCaller(callerCtx);
      return lifecycle.board(input);
    }
    case "lifecycle.throughput": {
      const count = int(p.count, 1, 366) ?? 12;
      const { readThroughput, throughputInput } =
        await import("../lifecycle/throughput.js");
      // The door's own parse (bucket day | week | month, the count's cap),
      // then the read with the owner's zone and the measure's filters.
      const input = throughputInput.safeParse(
        defined({
          profileSlug: str(p.profileSlug)!,
          trackId: str(p.trackId),
          period: { bucket: str(p.bucket) ?? "week", count },
          workspaceId: ws,
        })
      );
      // Refused by name, as the procedure refuses it: never a failed read.
      if (!input.success)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: input.error.issues
            .map((i) => `${i.path.join(".")} ${i.message}`)
            .join("; "),
        });
      const parsed = input.data;
      const drop = throughput?.dropCurrent === true;
      const answer = await readThroughput(
        drop
          ? { ...parsed, period: { ...parsed.period, count: count + 1 } }
          : parsed,
        { userId: lens.userId, workspaceId: null },
        { timeZone: throughput?.timeZone, filters }
      );
      return drop
        ? { ...answer, buckets: answer.buckets.slice(0, -1) }
        : answer;
    }
    case "attention.count": {
      const { signalsRouter } = await import("../../routers/signals.js");
      const signals = signalsRouter.createCaller(callerCtx);
      return signals.count(
        defined({
          profileSlug: str(p.profileSlug),
          trackId: str(p.trackId),
          workspaceId: ws,
        })
      );
    }
  }
}

export interface MeasureOptions {
  /**
   * `lifecycle.board`: the done/lost window in days, in place of the check's.
   * The pod's own re-count sets it (`tracks/goal-measured.ts`), never a wire
   * input.
   */
  boardDays?: number;
  /**
   * `lifecycle.board`: a done/lost column counts nothing that entered it
   * before this moment, whatever the window. `entities.aggregate`: nothing
   * dated before it is read. The pod's own first count sets it
   * (`tracks/goal-first-count.ts`), never a wire input.
   */
  notBefore?: Date;
  /**
   * An empty project passes "none is left", as it did before 26 December
   * 2026. Only for counting again a check that reads as met
   * (`tracks/goal-measured.ts`): the rule alone takes no "met" back.
   */
  emptyPasses?: boolean;
}

/**
 * The verb: parse the measure, read the op, compare. Returns
 * `{ passed, detail: { value, threshold, comparator, op } }`.
 */
export async function runMeasureCheck(
  raw: Record<string, unknown>,
  ctx: Pick<BuiltinVerbContext, "userId" | "workspaceId">,
  opts: MeasureOptions = {}
): Promise<{ passed: boolean; detail: MeasureDetail }> {
  const parsed = measureCheckParams.safeParse(raw);
  if (!parsed.success) {
    // Stored by an older version, or edited by hand: no later try reads it.
    throw new NotMeasurable(
      `The check's own settings cannot be read: ${parsed.error.issues
        .map((i) => `${i.path.join(".") || "check"} ${i.message}`)
        .join("; ")}.`
    );
  }
  const spec = parsed.data;
  const comparator = spec.comparator ?? "gte";
  const params = pickBridgeParams(spec.op, spec.params ?? {});
  const filters =
    spec.filters && spec.filters.length > 0 ? spec.filters : undefined;
  const trackId = str(params.trackId);
  // Read only where it is used: a number's start, or the owner's calendar.
  const goal =
    trackId &&
    (spec.op === "entities.aggregate" ||
      spec.op === "lifecycle.throughput" ||
      spec.period)
      ? await goalOf(trackId)
      : undefined;
  // A goal's number reads only what is dated since the goal began, on every
  // count (a run's, the pod's first, the hourly one): an average met on the
  // goal's own records never falls on records from before it.
  let notBefore =
    opts.notBefore ??
    (spec.op === "entities.aggregate" ? goal?.began : undefined);
  let boardDays = opts.boardDays;
  // A calendar period ("this month") starts at its first instant in the
  // owner's zone: what came before it is not read, whatever else says so.
  const periodStart =
    spec.period || spec.op === "lifecycle.throughput"
      ? await measureTimeZone(goal, ctx.userId).then((tz) => ({
          tz,
          start: spec.period
            ? periodStartIn(new Date(), spec.period, tz)
            : undefined,
        }))
      : undefined;
  if (periodStart?.start) {
    notBefore = new Date(
      Math.max(periodStart.start.getTime(), notBefore?.getTime() ?? 0)
    );
    // The period bounds a board's done/lost columns, never its default 30
    // days: the widest window, cut by `notBefore`.
    boardDays ??= TIME_READ_CAPS.dated.narrowedDays;
  }
  const reduce: MeasureReduce = spec.reduce ?? "sum";
  const answer = await readOp(
    spec.op,
    params,
    {
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    },
    { ...opts, notBefore, boardDays },
    filters,
    spec.op === "lifecycle.throughput"
      ? {
          timeZone: periodStart!.tz,
          dropCurrent: spec.reduce !== undefined && spec.countCurrent !== true,
        }
      : undefined
  );
  // A grade's words name a field by the kind's label, never its slug.
  const labels =
    spec.op === "entities.aggregate"
      ? await aggregateLabels(params)
      : undefined;
  const measured = measureValue(spec.op, answer, params, labels, reduce);
  if ("reason" in measured) throw new NotMeasurable(measured.reason);
  if (
    trackId &&
    // What waits on the person is theirs alone: nothing of it is hidden.
    spec.op !== "attention.count" &&
    // A hidden record only ADDS to a count; to a sum, a mean or a latest it
    // may add, take away or be the answer: one is enough to refuse it.
    (spec.op === "entities.aggregate" ||
      moreCouldChange(measured.value, comparator, spec.threshold))
  ) {
    const { goalCountOf, goalsHoldingUnread } =
      await import("../tracks/goal-count-reader.js");
    const profileSlug = str(params.profileSlug)!;
    const unread = await goalsHoldingUnread(
      [goalCountOf({ capability: MEASURE_CHECK_VERB, params: spec })!],
      ctx.userId
    );
    if (unread.size > 0) {
      throw new NotAllSeen(
        `Not all of it can be seen: this project holds "${profileSlug}" records that the owner of this run may not read.`
      );
    }
  }
  if (trackId && spec.op === "lifecycle.board") {
    const { whyNotCountedYet } = await import("../tracks/goal-not-filed.js");
    const why = await whyNotCountedYet({
      goalId: trackId,
      profileSlug: str(params.profileSlug)!,
      readerUserId: ctx.userId,
      column: str(params.column),
      columns: (answer as { columns?: BoardColumn[] }).columns ?? [],
      value: measured.value,
      passes: (value) => compareMeasure(value, comparator, spec.threshold),
      moreCouldChange: moreCouldChange(
        measured.value,
        comparator,
        spec.threshold
      ),
      filters,
    });
    if (why) throw new NotAllFiled(why);
  }
  if (trackId && spec.op === "entities.aggregate") {
    const { whyNumberNotCountedYet } =
      await import("../tracks/goal-not-filed.js");
    const why = await whyNumberNotCountedYet({
      goalId: trackId,
      profileSlug: str(params.profileSlug)!,
      readerUserId: ctx.userId,
      statuses: cellBridgeListKeys(params.statuses ?? "") ?? null,
      filters,
      // A missing record may move an average, a least, a most or a latest
      // either way; it can only add to a total or a count, which an "at
      // least" that holds keeps.
      turns:
        (params.fn !== "sum" && params.fn !== "count") ||
        !["gte", "gt"].includes(comparator) ||
        moreCouldChange(measured.value, comparator, spec.threshold),
    });
    if (why) throw new NotAllFiled(why);
  }
  // "None is open" of a project that holds none at all says nothing of work
  // done: the records may stand in the project above (finding fe896431).
  // Nor does a sum of nothing: "at most 500 spent" of no expense at all.
  if (
    trackId &&
    !opts.emptyPasses &&
    ((spec.op === "lifecycle.board" &&
      (answer as { total?: unknown }).total === 0) ||
      (spec.op === "entities.aggregate" &&
        (answer as { counted?: unknown }).counted === 0)) &&
    compareMeasure(measured.value, comparator, spec.threshold)
  ) {
    // Narrowed (its own period, statuses or filters), it read none of what
    // the project may well hold: never say the project holds none.
    const narrowed =
      filters !== undefined ||
      (spec.op === "entities.aggregate" &&
        (params.windowDays !== undefined ||
          params.statuses !== undefined ||
          spec.period !== undefined));
    throw new NotMeasurable(
      (narrowed ? nothingMatchesYet : nothingToCountYet)(
        str(params.profileSlug)!
      )
    );
  }
  return {
    passed: compareMeasure(measured.value, comparator, spec.threshold),
    detail: {
      value: measured.value,
      threshold: spec.threshold,
      comparator,
      op: spec.op,
      ...(spec.period && periodStart?.start
        ? {
            period: spec.period,
            periodStart: todayInTimeZone(periodStart.tz, periodStart.start),
          }
        : {}),
      ...(reduce === "min" ? { reduce } : {}),
      ...(spec.op === "entities.aggregate"
        ? {
            fn: str(params.fn) as EntityAggregateFn,
            field: str(params.field),
            ...(labels?.field ? { fieldLabel: labels.field } : {}),
          }
        : {}),
      ...(trackId ? { scope: "project" as const } : {}),
    },
  };
}
