/**
 * `measure.check` — a criterion's KPI MEASURED by the pod, never typed by hand
 * (pathways plan P8, option a). A capability criterion names the verb and its
 * arguments on `check.params`:
 *
 *   check: { kind: "capability", capability: "measure.check",
 *            params: { op: "entities.list", params: { profileSlug: "meeting" },
 *                      threshold: 10, comparator: "gte" } }
 *
 * The verb runs ONE existing read op of the cell bridge
 * (`CELL_BRIDGE_READ_OPS`, `@synap-core/types/cell-bridge`: the table every
 * page host reads through), never a second query engine: the op's params are
 * that table's own list, and the read is the same tRPC procedure the hosts
 * call (`measure-check-read.ts`). It reads as the person the run is for (in
 * an evaluation, the session OWNER), under their floor: in the run's space, or
 * for a check that names a goal (`trackId`) across every space of its project.
 *
 * This file is the PURE half (the argument schema, the number each op
 * yields, the comparison, the sentence), so the criteria write door can
 * refuse a misspelled measure without loading a router.
 */

import { z } from "zod";
import {
  VIEW_FILTER_VALUE_SHAPE,
  ViewFilterSchema,
  isViewFilterStatusField,
} from "@synap-core/types";
import {
  CELL_BRIDGE_READ_OPS,
  ENTITY_AGGREGATE_FNS,
  cellBridgeListKeys,
  type CellBridgeReadOp,
  type EntityAggregateFn,
} from "@synap-core/types/cell-bridge";
import {
  ENTITY_LIST_MAX_FILTERS,
  EntityListFiltersSchema,
} from "../../utils/entity-list-filters-schema.js";

export const MEASURE_CHECK_VERB = "measure.check";

/**
 * The read ops a measure may run: the ones whose answer holds a count. Each
 * yields ONE number ({@link measureValue}):
 *   entities.list        — `total`: the things of that kind you can see;
 *   lifecycle.board      — with `column`, that status's count; else `live`;
 *   lifecycle.throughput — the things that reached done, summed over the period;
 *   attention.count      — `needsYou`: what waits on the person;
 *   entities.aggregate   — `value`: the sum, mean, least, most or latest of a
 *                          number field (`field`, `fn`) of the kind's records.
 */
export const MEASURE_OPS = [
  "entities.list",
  "entities.aggregate",
  "lifecycle.board",
  "lifecycle.throughput",
  "attention.count",
] as const satisfies readonly CellBridgeReadOp[];
export type MeasureOp = (typeof MEASURE_OPS)[number];

export const MEASURE_COMPARATORS = ["gte", "lte", "eq", "gt", "lt"] as const;
export type MeasureComparator = (typeof MEASURE_COMPARATORS)[number];

/**
 * The ops a measure may NARROW with `filters`: the entity list's own filter
 * grammar (`EntityListFiltersSchema`), compiled by its one door
 * (`entityListFiltersWhere`): the same field checks, a secret field refused,
 * ANDed under the read floor so a filter only narrows. "Keep a practice up"
 * counts the logs of THIS practice; "revenue from client X" sums that
 * client's invoices. `filters` is the measure's own, never a frame param: a
 * page reads these ops without it (`CELL_BRIDGE_READ_OPS` is unchanged).
 */
export const MEASURE_FILTER_OPS = [
  "entities.list",
  "entities.aggregate",
  "lifecycle.board",
] as const satisfies readonly MeasureOp[];

/** The ops whose read needs a kind (`profileSlug`), as every host asks it. */
const NEEDS_PROFILE: ReadonlySet<MeasureOp> = new Set<MeasureOp>([
  "lifecycle.board",
  "lifecycle.throughput",
  "attention.count",
  "entities.aggregate",
]);

/**
 * A goal template's check names the param its window reads: `windowDays:
 * { param: "days" }`. Only the WRITE schema takes it (a template's criteria);
 * the start writes a number in its place, and the verb's own parse refuses it.
 */
const windowParam = z.strictObject({ param: z.string().trim().min(1).max(80) });

/**
 * The param a filter's value reads: `{ field, operator, value: { param:
 * "practice" } }`. Like `windowDays`, only the WRITE schema takes it; the
 * goal's start writes the answer in its place. `null` for anything else.
 */
export function filterValueParam(filter: unknown): string | null {
  if (!filter || typeof filter !== "object" || Array.isArray(filter))
    return null;
  const parsed = windowParam.safeParse((filter as { value?: unknown }).value);
  return parsed.success ? parsed.data.param : null;
}

/**
 * The filters as a criterion STORES them: the list door's grammar and cap,
 * where a one-value operator's value may name a goal param instead.
 */
const writtenFilters = z
  .array(z.unknown())
  .max(ENTITY_LIST_MAX_FILTERS, `At most ${ENTITY_LIST_MAX_FILTERS} filters`)
  .superRefine((list, ctx) => {
    list.forEach((raw, i) => {
      const param = filterValueParam(raw);
      // A param stands for one text, number or yes/no: checked with one.
      const probe =
        param === null ? raw : { ...(raw as object), value: "answer" };
      const parsed = ViewFilterSchema.safeParse(probe);
      if (!parsed.success) {
        for (const issue of parsed.error.issues)
          ctx.addIssue({
            code: "custom",
            path: [i, ...issue.path.map(String)],
            message: issue.message,
          });
        return;
      }
      if (
        param !== null &&
        VIEW_FILTER_VALUE_SHAPE[parsed.data.operator] !== "single"
      )
        ctx.addIssue({
          code: "custom",
          path: [i, "value"],
          message: `"${parsed.data.operator}" takes a list or no value: only a one-value operator may name a param`,
        });
    });
  });

const measureShape = {
  /** The read op (`MEASURE_OPS`). */
  op: z.enum(MEASURE_OPS),
  /** The op's own params (`CELL_BRIDGE_READ_OPS[op]`), never the space. */
  params: z
    .record(
      z.string(),
      z.union([z.string().min(1).max(200), z.number(), z.boolean()])
    )
    .optional(),
  /**
   * Only the records that match these (`MEASURE_FILTER_OPS`): the entity
   * list's filters, ANDed under the reader's floor.
   */
  filters: EntityListFiltersSchema.optional(),
  /** The bar the measured number is compared with. */
  threshold: z.number(),
  /** How it is compared; default `gte` (at least). */
  comparator: z.enum(MEASURE_COMPARATORS).optional(),
};

type MeasureSpecShape = {
  op: MeasureOp;
  params?: Record<string, unknown> | undefined;
  filters?: readonly unknown[] | undefined;
};

function refineMeasure(m: MeasureSpecShape, ctx: z.RefinementCtx): void {
  const allowed = CELL_BRIDGE_READ_OPS[m.op] as readonly string[];
  for (const [name, value] of Object.entries(m.params ?? {})) {
    if (typeof value === "object" && name !== "windowDays") {
      ctx.addIssue({
        code: "custom",
        path: ["params", name],
        message: `"${name}" takes a text, a number or a yes/no; only windowDays may name a param`,
      });
    }
    // A misspelled param would measure something else, silently: refuse it.
    if (!allowed.includes(name)) {
      ctx.addIssue({
        code: "custom",
        path: ["params", name],
        message: `"${m.op}" takes ${allowed.join(", ") || "no params"}; "${name}" is not one of them`,
      });
    }
  }
  if (m.filters !== undefined && m.filters.length > 0) {
    if (!(MEASURE_FILTER_OPS as readonly string[]).includes(m.op)) {
      ctx.addIssue({
        code: "custom",
        path: ["filters"],
        message: `"${m.op}" takes no filters; ${MEASURE_FILTER_OPS.join(", ")} do`,
      });
    } else if (m.op === "lifecycle.board") {
      m.filters.forEach((f, i) => {
        const field = (f as { field?: unknown } | null)?.field;
        if (typeof field === "string" && isViewFilterStatusField(field))
          ctx.addIssue({
            code: "custom",
            path: ["filters", i, "field"],
            message: `A board's columns are its statuses: name one with params.column, not a "${field}" filter`,
          });
      });
    }
  }
  if (NEEDS_PROFILE.has(m.op) && typeof m.params?.profileSlug !== "string") {
    ctx.addIssue({
      code: "custom",
      path: ["params", "profileSlug"],
      message: `"${m.op}" measures one kind: give params.profileSlug`,
    });
  }
  if (m.op === "entities.aggregate") {
    // Without them it would read SOME number: refuse it at the write door.
    if (typeof m.params?.field !== "string") {
      ctx.addIssue({
        code: "custom",
        path: ["params", "field"],
        message: `"${m.op}" reads one number field: give params.field`,
      });
    }
    const statuses = m.params?.statuses;
    if (statuses !== undefined && !cellBridgeListKeys(statuses)) {
      ctx.addIssue({
        code: "custom",
        path: ["params", "statuses"],
        message: `"${m.op}" statuses is a list of lifecycle keys, comma-separated`,
      });
    }
    const fn = m.params?.fn;
    if (!(ENTITY_AGGREGATE_FNS as readonly unknown[]).includes(fn)) {
      ctx.addIssue({
        code: "custom",
        path: ["params", "fn"],
        message: `"${m.op}" makes one number of them: give params.fn, one of ${ENTITY_AGGREGATE_FNS.join(", ")}`,
      });
    }
  }
}

/**
 * The arguments as a criterion stores them (`check.params`): strict, so a
 * misspelled `comparator` is refused at the write door rather than read as
 * the default.
 */
export const measureSpecSchema = z
  .strictObject({
    ...measureShape,
    params: z
      .record(
        z.string(),
        z.union([
          z.string().min(1).max(200),
          z.number(),
          z.boolean(),
          windowParam,
        ])
      )
      .optional(),
    filters: writtenFilters.optional(),
  })
  .superRefine(refineMeasure);

/**
 * The verb's own parse: the same fields, other keys stripped (the evaluator
 * also passes `sessionId`, `criterionKey` and `outcome` to every check verb).
 */
export const measureCheckParams = z
  .object(measureShape)
  .superRefine(refineMeasure);

export type MeasureSpec = z.infer<typeof measureSpecSchema>;

/** What a measure reports beside `passed`: recorded as the grade's evidence. */
export interface MeasureDetail {
  value: number;
  threshold: number;
  comparator: MeasureComparator;
  op: MeasureOp;
  /** `entities.aggregate`: what it made of the field's numbers, and which field. */
  fn?: EntityAggregateFn;
  field?: string;
  /**
   * `project` = a goal's count, over its project across spaces. Absent on a
   * check that names no goal, and on a goal's grade made before the count left
   * the run's space (`isOneSpaceGoalCount`, `tracks/goal-recount.ts`).
   */
  scope?: "project";
}

/**
 * Could the things the reader may not see turn this result around? They only
 * ADD to the count: "at least" that holds, and "at most" that fails, stand.
 */
export function moreCouldChange(
  value: number,
  comparator: MeasureComparator,
  threshold: number
): boolean {
  const passed = compareMeasure(value, comparator, threshold);
  switch (comparator) {
    case "gte":
    case "gt":
      return !passed;
    case "lte":
    case "lt":
      return passed;
    case "eq":
      return value <= threshold;
  }
}

export function compareMeasure(
  value: number,
  comparator: MeasureComparator,
  threshold: number
): boolean {
  switch (comparator) {
    case "gte":
      return value >= threshold;
    case "lte":
      return value <= threshold;
    case "eq":
      return value === threshold;
    case "gt":
      return value > threshold;
    case "lt":
      return value < threshold;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/**
 * The ONE number an op's answer yields, or why it yields none. Pure: the
 * answer is what the procedure returned.
 */
export function measureValue(
  op: MeasureOp,
  answer: unknown,
  params: Readonly<Record<string, unknown>>
): { value: number } | { reason: string } {
  if (!isRecord(answer)) return { reason: `"${op}" answered nothing` };
  let value: number | null = null;
  switch (op) {
    case "entities.list":
      value = num(answer.total);
      break;
    case "lifecycle.board": {
      const column = params.column;
      if (typeof column === "string") {
        const columns = Array.isArray(answer.columns) ? answer.columns : [];
        const hit = columns.find((c) => isRecord(c) && c.key === column) as
          Record<string, unknown> | undefined;
        if (!hit) return { reason: `the board has no column "${column}"` };
        value = num(hit.count);
      } else {
        value = num(answer.live);
      }
      break;
    }
    case "lifecycle.throughput": {
      const buckets = Array.isArray(answer.buckets) ? answer.buckets : null;
      if (!buckets) break;
      value = 0;
      for (const b of buckets) {
        const done = isRecord(b) ? num(b.done) : null;
        if (done === null) {
          value = null;
          break;
        }
        value += done;
      }
      break;
    }
    case "attention.count":
      value = num(answer.needsYou);
      break;
    case "entities.aggregate": {
      const counted = num(answer.counted);
      const skipped = num(answer.skipped);
      if (counted === null || skipped === null) break;
      const field = String(params.field);
      // A record with no number is not a 0: the number cannot be told.
      if (skipped > 0) {
        return {
          reason: `${skipped} of the records it reads ${skipped === 1 ? "has" : "have"} no number in "${field}"${typeof params.dateField === "string" ? ` (or no date in "${params.dateField}")` : ""}, so the ${String(params.fn)} cannot be told.`,
        };
      }
      if (counted === 0) {
        // Nothing adds up to 0; nothing has no mean, least, most or latest.
        if (params.fn === "sum") {
          value = 0;
          break;
        }
        return {
          reason: `No reading yet: no record holds a number in "${field}".`,
        };
      }
      value = num(answer.value);
      break;
    }
  }
  return value === null
    ? { reason: `"${op}" answered without a count` }
    : { value };
}

const COMPARATOR_WORDS: Record<MeasureComparator, string> = {
  gte: "at least",
  lte: "at most",
  eq: "exactly",
  gt: "more than",
  lt: "less than",
};

const AGGREGATE_WORDS: Record<EntityAggregateFn, string> = {
  sum: "summed",
  avg: "averaged",
  min: "read the least",
  max: "read the most",
  latest: "read the latest",
};

/**
 * The grade's one line: "entities.list counted 12; the bar is at least 10.",
 * or for a number field "entities.aggregate summed amount: 12000; …".
 */
export function describeMeasure(d: MeasureDetail): string {
  const did =
    d.op === "entities.aggregate" && d.fn
      ? `${AGGREGATE_WORDS[d.fn]} ${d.field ?? "field"}:`
      : "counted";
  return `${d.op} ${did} ${d.value}; the bar is ${COMPARATOR_WORDS[d.comparator]} ${d.threshold}.`;
}

/** A check that was right and is not any more, in the goal's words. */
export function describeTurned(
  now: MeasureDetail | { reason: string }
): string {
  return "reason" in now
    ? `not measured any more. ${now.reason}`
    : `now ${now.value}; the bar is ${COMPARATOR_WORDS[now.comparator]} ${now.threshold}.`;
}

/**
 * A goal's check counted again, in a person's words: the day, both numbers and
 * the bar; or why it could not be counted. `day` is the person's calendar day.
 */
export function describeRecount(
  before: number | null,
  now: MeasureDetail | { reason: string },
  day: string
): string {
  const was = before === null ? "" : ` Before, in one space only: ${before}.`;
  return "reason" in now
    ? `Measured again on ${day} across the whole project: not measured. ${now.reason}${was}`
    : `Measured again on ${day} across the whole project: counted ${now.value}; the bar is ${COMPARATOR_WORDS[now.comparator]} ${now.threshold}.${was}`;
}

/** Both numbers of a check a person accepted on a count that was wrong. */
export function describeKept(
  before: number,
  now: MeasureDetail,
  day: string
): string {
  return `Counted again on ${day}: ${now.value}, not ${before}.`;
}

/** A `detail` a measure returned (the evaluator reads a verb's result). */
export function isMeasureDetail(v: unknown): v is MeasureDetail {
  return (
    isRecord(v) &&
    num(v.value) !== null &&
    num(v.threshold) !== null &&
    (MEASURE_COMPARATORS as readonly unknown[]).includes(v.comparator) &&
    (MEASURE_OPS as readonly unknown[]).includes(v.op)
  );
}
