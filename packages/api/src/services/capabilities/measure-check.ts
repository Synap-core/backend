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
import type { CalendarPeriod } from "@synap-core/types/time";
import { humanizeToken, nounInSentence } from "@synap-core/types/vocabulary";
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
 *   lifecycle.throughput — the things that reached done, summed over the period,
 *                          or with `reduce: "min"` its lowest bucket ("every
 *                          week reached N");
 *   attention.count      — `needsYou`: what waits on the person;
 *   entities.aggregate   — `value`: the sum, mean, least, most or latest of a
 *                          number field (`field`, `fn`) of the kind's records,
 *                          or with `fn: "count"` how many match (no field).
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
  "lifecycle.throughput",
] as const satisfies readonly MeasureOp[];

/**
 * A calendar period a check counts over: "this month", "this year". It
 * starts at the first instant of the period in the goal OWNER's zone
 * (`periodStartIn`, `users.timezone`), weeks on Monday, years on 1 January;
 * a new period starts at 0. Not a number of days: `windowDays` is the rolling
 * window, and a check names one or the other.
 */
export const MEASURE_PERIODS = [
  "week",
  "month",
  "quarter",
  "year",
] as const satisfies readonly CalendarPeriod[];
export type MeasurePeriod = (typeof MEASURE_PERIODS)[number];

/** The ops a `period` narrows: those that read from a moment on (`notBefore`). */
export const MEASURE_PERIOD_OPS = [
  "entities.aggregate",
  "lifecycle.board",
] as const satisfies readonly MeasureOp[];

/**
 * What `lifecycle.throughput`'s buckets make: `sum` (the default) adds them;
 * `min` is the lowest, so "at least N" means EVERY bucket reached N ("three
 * times a week, four weeks in a row"). With a `reduce`, the bucket still
 * running is left out unless `countCurrent` says otherwise: a week that has
 * not ended has not missed its count yet.
 */
export const MEASURE_REDUCES = ["sum", "min"] as const;
export type MeasureReduce = (typeof MEASURE_REDUCES)[number];

/** The ops whose read needs a kind (`profileSlug`), as every host asks it. */
const NEEDS_PROFILE: ReadonlySet<MeasureOp> = new Set<MeasureOp>([
  "lifecycle.board",
  "lifecycle.throughput",
  "attention.count",
  "entities.aggregate",
]);

/**
 * A goal template's check names the param its window reads: `windowDays:
 * { param: "days" }`. Only a goal TEMPLATE's criteria take it
 * ({@link templateMeasureSpecSchema}): the start writes a number in its
 * place. A session's or a goal's own criteria, and the verb, refuse it.
 */
const windowParam = z.strictObject({ param: z.string().trim().min(1).max(80) });

/**
 * The param a filter's value reads: `{ field, operator, value: { param:
 * "practice" } }`. Like `windowDays`, only a goal template takes it; the
 * goal's start writes the answer in its place. `null` for anything else.
 */
export function filterValueParam(filter: unknown): string | null {
  if (!filter || typeof filter !== "object" || Array.isArray(filter))
    return null;
  const parsed = windowParam.safeParse((filter as { value?: unknown }).value);
  return parsed.success ? parsed.data.param : null;
}

/**
 * The param a check's own `period` or `reduce` reads (`{ param: "per" }`):
 * a goal template's choice, filled at the goal's start like `windowDays`.
 * `null` for a value or anything else.
 */
export function measureKeyParam(value: unknown): string | null {
  const parsed = windowParam.safeParse(value);
  return parsed.success ? parsed.data.param : null;
}

/** The measure's own keys that may name a goal template's param. */
export const MEASURE_PARAM_KEYS = ["period", "reduce"] as const;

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
  /**
   * Count over this calendar period, in the goal owner's zone
   * (`MEASURE_PERIOD_OPS`); never with `params.windowDays`.
   */
  period: z.enum(MEASURE_PERIODS).optional(),
  /** `lifecycle.throughput`: what its buckets make (`MEASURE_REDUCES`). */
  reduce: z.enum(MEASURE_REDUCES).optional(),
  /** With a `reduce`: count the bucket still running too. */
  countCurrent: z.boolean().optional(),
  /** The bar the measured number is compared with. */
  threshold: z.number(),
  /** How it is compared; default `gte` (at least). */
  comparator: z.enum(MEASURE_COMPARATORS).optional(),
};

type MeasureSpecShape = {
  op: MeasureOp;
  params?: Record<string, unknown> | undefined;
  filters?: readonly unknown[] | undefined;
  period?: unknown;
  reduce?: unknown;
  countCurrent?: boolean | undefined;
};

/** Why a value that names a param is refused outside a goal template. */
export const NAMES_A_PARAM =
  "names a goal template's param, which only a goal template's check may: write the value itself";

/**
 * Where a measure's arguments name a goal template's param: `windowDays:
 * { param }`, a filter's `value: { param }`, `period` and `reduce`. Paths
 * from the arguments.
 */
export function measureParamPaths(
  spec: unknown
): Array<Array<string | number>> {
  const m = spec as
    | ({
        params?: { windowDays?: unknown };
        filters?: unknown;
      } & Partial<Record<(typeof MEASURE_PARAM_KEYS)[number], unknown>>)
    | null
    | undefined;
  const out: Array<Array<string | number>> = [];
  if (windowParam.safeParse(m?.params?.windowDays).success)
    out.push(["params", "windowDays"]);
  for (const key of MEASURE_PARAM_KEYS)
    if (measureKeyParam(m?.[key]) !== null) out.push([key]);
  if (Array.isArray(m?.filters))
    m.filters.forEach((f, i) => {
      if (filterValueParam(f) !== null) out.push(["filters", i, "value"]);
    });
  return out;
}

function refineMeasure(
  m: MeasureSpecShape,
  ctx: z.RefinementCtx,
  /** A goal template's check: `windowDays` and a filter's value may name a param. */
  template = false
): void {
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
  if (!template)
    for (const path of measureParamPaths(m))
      ctx.addIssue({ code: "custom", path, message: NAMES_A_PARAM });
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
  if (m.period !== undefined) {
    if (!(MEASURE_PERIOD_OPS as readonly string[]).includes(m.op))
      ctx.addIssue({
        code: "custom",
        path: ["period"],
        message: `"${m.op}" takes no period; ${MEASURE_PERIOD_OPS.join(", ")} do${m.op === "lifecycle.throughput" ? " (its buckets are its periods: params.bucket)" : ""}`,
      });
    if (m.params?.windowDays !== undefined)
      ctx.addIssue({
        code: "custom",
        path: ["period"],
        message:
          "A check counts over a calendar period or over its last windowDays, not both: keep one",
      });
  }
  if (
    (m.reduce !== undefined || m.countCurrent !== undefined) &&
    m.op !== "lifecycle.throughput"
  )
    ctx.addIssue({
      code: "custom",
      path: [m.reduce !== undefined ? "reduce" : "countCurrent"],
      message: `"${m.op}" has no buckets: only lifecycle.throughput takes reduce and countCurrent`,
    });
  else if (m.countCurrent !== undefined && m.reduce === undefined)
    ctx.addIssue({
      code: "custom",
      path: ["countCurrent"],
      message:
        "countCurrent goes with a reduce: without one, every bucket is added, the running one too",
    });
  if (NEEDS_PROFILE.has(m.op) && typeof m.params?.profileSlug !== "string") {
    ctx.addIssue({
      code: "custom",
      path: ["params", "profileSlug"],
      message: `"${m.op}" measures one kind: give params.profileSlug`,
    });
  }
  if (m.op === "entities.aggregate") {
    // Without them it would read SOME number: refuse it at the write door.
    // A count reads no number.
    if (typeof m.params?.field !== "string" && m.params?.fn !== "count") {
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

const writtenShape = z.strictObject({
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
  period: z.union([z.enum(MEASURE_PERIODS), windowParam]).optional(),
  reduce: z.union([z.enum(MEASURE_REDUCES), windowParam]).optional(),
});

/**
 * The arguments as a criterion stores them (`check.params`): strict, so a
 * misspelled `comparator` is refused at the write door rather than read as
 * the default. A session's and a goal's own: no value names a param.
 */
export const measureSpecSchema = writtenShape.superRefine((m, ctx) =>
  refineMeasure(m, ctx)
);

/** The same, for a goal TEMPLATE's check: a param may stand for a value. */
export const templateMeasureSpecSchema = writtenShape.superRefine((m, ctx) =>
  refineMeasure(m, ctx, true)
);

/**
 * The verb's own parse: the same fields, other keys stripped (the evaluator
 * also passes `sessionId`, `criterionKey` and `outcome` to every check verb).
 */
export const measureCheckParams = z
  .object(measureShape)
  .superRefine((m, ctx) => refineMeasure(m, ctx));

export type MeasureSpec = z.infer<typeof measureSpecSchema>;

/** What a measure reports beside `passed`: recorded as the grade's evidence. */
export interface MeasureDetail {
  value: number;
  threshold: number;
  comparator: MeasureComparator;
  op: MeasureOp;
  /** The calendar period it counted over, and the day it began in the owner's zone. */
  period?: MeasurePeriod;
  periodStart?: string;
  /** `lifecycle.throughput` with `reduce: "min"`: the lowest of its buckets. */
  reduce?: "min";
  /** `entities.aggregate`: what it made of the field's numbers, and which field. */
  fn?: EntityAggregateFn;
  field?: string;
  /** The field's label as the kind declares it ({@link measureWords}). */
  fieldLabel?: string;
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
  params: Readonly<Record<string, unknown>>,
  /** The labels of the fields it names; a slug in words where none is given. */
  labels: MeasureLabels = {},
  /** `lifecycle.throughput`: what its buckets make; default `sum`. */
  reduce: MeasureReduce = "sum"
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
      const dones = buckets.map((b) => (isRecord(b) ? num(b.done) : null));
      if (dones.some((d) => d === null)) break;
      const counts = dones as number[];
      if (reduce === "min") {
        // No ended bucket yet: no streak can be told, never a 0.
        if (counts.length === 0)
          return { reason: "No period has ended yet: nothing to count." };
        value = Math.min(...counts);
      } else value = counts.reduce((a, b) => a + b, 0);
      break;
    }
    case "attention.count":
      value = num(answer.needsYou);
      break;
    case "entities.aggregate": {
      const counted = num(answer.counted);
      const skipped = num(answer.skipped);
      if (counted === null || skipped === null) break;
      const words = measureWords(params, labels);
      const field = words.field;
      // A record with no number is not a 0: the number cannot be told.
      if (skipped > 0) {
        // A count with no field skips only the records with no date.
        const missing =
          params.fn === "count" && typeof params.field !== "string"
            ? `no date in "${words.dateField ?? "date"}"`
            : `no number in "${field}"${words.dateField ? ` (or no date in "${words.dateField}")` : ""}`;
        return {
          reason: `${skipped} of the records it reads ${skipped === 1 ? "has" : "have"} ${missing}, so the ${words.fn} cannot be told.`,
        };
      }
      if (counted === 0) {
        // Nothing adds up to 0; nothing has no mean, least, most or latest.
        if (params.fn === "sum" || params.fn === "count") {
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

/** What `entities.aggregate` makes of a field's numbers, as a noun. */
const AGGREGATE_NOUNS: Record<EntityAggregateFn, string> = {
  sum: "total",
  avg: "average",
  min: "lowest value",
  max: "highest value",
  latest: "latest value",
  count: "number",
};

/** The labels of the fields an aggregate names, as the kind declares them. */
export interface MeasureLabels {
  field?: string;
  dateField?: string;
}

/**
 * An aggregate's fields and fn in words: the kind's label of each field (a
 * slug in words when it declares none), and a noun for the fn. Never a slug
 * or a token in a grade's sentence.
 */
export function measureWords(
  params: Readonly<Record<string, unknown>>,
  labels: MeasureLabels = {}
): { field: string; dateField: string | null; fn: string } {
  const word = (slug: unknown, label: string | undefined) =>
    nounInSentence(label ?? humanizeToken(String(slug ?? "")));
  const fn = params.fn as EntityAggregateFn;
  return {
    field: word(params.field, labels.field),
    dateField:
      typeof params.dateField === "string"
        ? word(params.dateField, labels.dateField)
        : null,
    fn: AGGREGATE_NOUNS[fn] ?? "number",
  };
}

/**
 * The grade's one line: "entities.list counted 12; the bar is at least 10.",
 * or for a number field "The total of amount is 12000; …".
 */
export function describeMeasure(d: MeasureDetail): string {
  const bar = `the bar is ${COMPARATOR_WORDS[d.comparator]} ${d.threshold}.`;
  const over = d.period ? ` this ${d.period}` : "";
  if (d.op === "entities.aggregate" && d.fn === "count" && !d.field)
    return `It counted ${d.value} records${over}; ${bar}`;
  if (d.op === "entities.aggregate" && d.fn) {
    const words = measureWords(
      { field: d.field, fn: d.fn },
      { field: d.fieldLabel }
    );
    return `The ${words.fn} of ${words.field}${over} is ${d.value}; ${bar}`;
  }
  if (d.reduce === "min")
    return `${d.op} counted ${d.value} in its lowest period; ${bar}`;
  return `${d.op} counted ${d.value}${over}; ${bar}`;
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
